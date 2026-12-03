[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

if ($env:OS -ne "Windows_NT") {
    throw "The Microsoft Store MSIX package can only be built on Windows."
}

$AppRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$RepoRoot = (Resolve-Path (Join-Path $AppRoot "..")).Path
$TauriRoot = Join-Path $AppRoot "src-tauri"
$TargetDirectory = Join-Path $TauriRoot "target"
$OutputRoot = Join-Path $RepoRoot "artifacts\windows"
$Config = Get-Content (Join-Path $TauriRoot "tauri.conf.json") -Raw | ConvertFrom-Json
$VersionMatch = [regex]::Match([string]$Config.version, '^(\d+)\.(\d+)\.(\d+)$')
if (-not $VersionMatch.Success) {
    throw "The Tauri version must be a three-part semantic version, such as 1.2.3."
}

$Version = [string]$Config.version
$PackageVersion = "$($VersionMatch.Groups[1].Value).$($VersionMatch.Groups[2].Value).$($VersionMatch.Groups[3].Value).0"
$BaseName = "PlainMint_${Version}_windows"
$RustHostLines = & rustc.exe -vV
if ($LASTEXITCODE -ne 0) {
    throw "Unable to determine the Rust host target. Install the stable Rust toolchain first."
}
$RustHost = ($RustHostLines | Where-Object { $_ -match '^host:\s*' } | Select-Object -First 1) -replace '^host:\s*', ''
$RustTarget = if ($env:CARGO_BUILD_TARGET) { $env:CARGO_BUILD_TARGET } else { $RustHost }
$PackageArchitecture = switch -Regex ($RustTarget) {
    '^x86_64-pc-windows-' { "x64"; break }
    '^aarch64-pc-windows-' { "arm64"; break }
    default { throw "MSIX builds support x64 and ARM64 Windows targets; found '$RustTarget'." }
}
$TargetRoot = if ($env:CARGO_BUILD_TARGET) {
    Join-Path $TargetDirectory "$RustTarget\release"
} else {
    Join-Path $TargetDirectory "release"
}
$BuildRoot = Join-Path $TargetRoot "msix"
$StageRoot = Join-Path $BuildRoot "staging"
$ValidationRoot = Join-Path $BuildRoot "validation"
$ManifestTemplate = Join-Path $TauriRoot "msix\AppxManifest.xml"
$IconSource = Join-Path $TauriRoot "icons\128x128@2x.png"
$PackagePath = Join-Path $OutputRoot "${BaseName}_${PackageArchitecture}_store.msix"

function Invoke-NativeCommand {
    param(
        [Parameter(Mandatory = $true)][string]$Command,
        [Parameter(ValueFromRemainingArguments = $true)][string[]]$Arguments
    )
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed with exit code ${LASTEXITCODE}: $Command $($Arguments -join ' ')"
    }
}

function Reset-BuildDirectory {
    param([Parameter(Mandatory = $true)][string]$Path)
    $ResolvedBuildRoot = [System.IO.Path]::GetFullPath($BuildRoot)
    $ResolvedPath = [System.IO.Path]::GetFullPath($Path)
    if (-not $ResolvedPath.StartsWith("$ResolvedBuildRoot\", [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to clean a build directory outside '$ResolvedBuildRoot'."
    }
    if (Test-Path -LiteralPath $ResolvedPath) {
        Remove-Item -LiteralPath $ResolvedPath -Recurse -Force
    }
    New-Item -ItemType Directory -Path $ResolvedPath -Force | Out-Null
}

function New-SquarePng {
    param(
        [Parameter(Mandatory = $true)][System.Drawing.Image]$Source,
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][int]$Size
    )
    $Bitmap = [System.Drawing.Bitmap]::new($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $Graphics = [System.Drawing.Graphics]::FromImage($Bitmap)
    try {
        $Graphics.Clear([System.Drawing.Color]::Transparent)
        $Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $Graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $Graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $Graphics.DrawImage($Source, 0, 0, $Size, $Size)
        $Bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $Graphics.Dispose()
        $Bitmap.Dispose()
    }
}

function Get-Sha256Hex {
    param([Parameter(Mandatory = $true)][string]$Path)
    $Algorithm = [System.Security.Cryptography.SHA256]::Create()
    $Stream = [System.IO.File]::OpenRead($Path)
    try {
        $HashBytes = $Algorithm.ComputeHash($Stream)
        return [System.BitConverter]::ToString($HashBytes).Replace("-", "").ToLowerInvariant()
    } finally {
        $Stream.Dispose()
        $Algorithm.Dispose()
    }
}

foreach ($Command in @("node.exe", "npm.cmd", "cargo.exe", "rustc.exe")) {
    if (-not (Get-Command $Command -ErrorAction SilentlyContinue)) {
        throw "Missing required command: $Command. Install Node.js and the stable Rust toolchain first."
    }
}

$SdkArchitecture = if ($RustHost -match '^aarch64-') { "arm64" } else { "x64" }
$WindowsKitsRoot = Join-Path ${env:ProgramFiles(x86)} "Windows Kits\10\bin"
$SdkDirectories = if (Test-Path -LiteralPath $WindowsKitsRoot) {
    Get-ChildItem -LiteralPath $WindowsKitsRoot -Directory |
        Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
        Sort-Object { [version]$_.Name } -Descending
} else { @() }
$MakeAppx = $null
foreach ($SdkDirectory in $SdkDirectories) {
    foreach ($ToolArchitecture in @($SdkArchitecture, "x64")) {
        $Candidate = Join-Path $SdkDirectory.FullName "$ToolArchitecture\MakeAppx.exe"
        if (Test-Path -LiteralPath $Candidate) {
            $MakeAppx = $Candidate
            break
        }
    }
    if ($MakeAppx) { break }
}
if (-not $MakeAppx) {
    $SdkCommand = Get-Command MakeAppx.exe -ErrorAction SilentlyContinue
    if ($SdkCommand) { $MakeAppx = $SdkCommand.Source }
}
if (-not $MakeAppx) {
    throw "MakeAppx.exe was not found. Install the Windows 10/11 SDK and retry."
}

Push-Location $AppRoot
$PreviousStoreChannel = $env:VITE_APP_CHANNEL
try {
    Write-Host "[1/4] Checking synchronized version metadata..." -ForegroundColor Cyan
    Invoke-NativeCommand -Command "npm.cmd" -Arguments @("run", "version:check")

    Write-Host "[2/4] Building the Microsoft Store edition..." -ForegroundColor Cyan
    $env:VITE_APP_CHANNEL = "microsoft-store"
    Invoke-NativeCommand -Command "npm.cmd" -Arguments @("run", "tauri", "--", "build", "--no-bundle")

    $Application = Join-Path $TargetRoot "plainmint.exe"
    if (-not (Test-Path -LiteralPath $Application)) {
        throw "The Tauri release build did not produce '$Application'."
    }
    if (-not (Test-Path -LiteralPath $ManifestTemplate)) {
        throw "The MSIX manifest template is missing: $ManifestTemplate"
    }
    if (-not (Test-Path -LiteralPath $IconSource)) {
        throw "The PlainMint app icon is missing: $IconSource"
    }

    Write-Host "[3/4] Staging and validating the Store package identity..." -ForegroundColor Cyan
    New-Item -ItemType Directory -Path $BuildRoot -Force | Out-Null
    Reset-BuildDirectory -Path $StageRoot
    Reset-BuildDirectory -Path $ValidationRoot
    $AssetsRoot = Join-Path $StageRoot "Assets"
    New-Item -ItemType Directory -Path $AssetsRoot | Out-Null
    Copy-Item -LiteralPath $Application -Destination (Join-Path $StageRoot "PlainMint.exe")
    Copy-Item -LiteralPath (Join-Path $RepoRoot "LICENSE") -Destination (Join-Path $StageRoot "LICENSE.txt")

    Add-Type -AssemblyName System.Drawing
    $SourceIcon = [System.Drawing.Image]::FromFile($IconSource)
    try {
        New-SquarePng -Source $SourceIcon -Path (Join-Path $AssetsRoot "StoreLogo.png") -Size 50
        New-SquarePng -Source $SourceIcon -Path (Join-Path $AssetsRoot "Square44x44Logo.png") -Size 44
        New-SquarePng -Source $SourceIcon -Path (Join-Path $AssetsRoot "Square150x150Logo.png") -Size 150
    } finally {
        $SourceIcon.Dispose()
    }

    $ManifestText = Get-Content -LiteralPath $ManifestTemplate -Raw
    $ManifestText = $ManifestText.Replace("__PACKAGE_VERSION__", $PackageVersion).Replace("__PACKAGE_ARCHITECTURE__", $PackageArchitecture)
    $StagedManifest = Join-Path $StageRoot "AppxManifest.xml"
    [System.IO.File]::WriteAllText($StagedManifest, $ManifestText, [System.Text.UTF8Encoding]::new($false))
    [xml]$ParsedManifest = $ManifestText
    $Identity = $ParsedManifest.SelectSingleNode("/*[local-name()='Package']/*[local-name()='Identity']")
    if ($Identity.GetAttribute("Name") -ne "Sunky.PlainMint" -or
        $Identity.GetAttribute("Publisher") -ne "CN=974DA2D2-9F3E-4E4C-BD31-E93F54CCB210" -or
        $Identity.GetAttribute("Version") -ne $PackageVersion -or
        $Identity.GetAttribute("ProcessorArchitecture") -ne $PackageArchitecture) {
        throw "The generated package identity does not match the Microsoft Store product identity."
    }

    Write-Host "[4/4] Creating and unpack-validating the unsigned MSIX..." -ForegroundColor Cyan
    New-Item -ItemType Directory -Path $OutputRoot -Force | Out-Null
    Invoke-NativeCommand -Command $MakeAppx -Arguments @("pack", "/v", "/o", "/h", "SHA256", "/d", $StageRoot, "/p", $PackagePath)
    Invoke-NativeCommand -Command $MakeAppx -Arguments @("unpack", "/v", "/p", $PackagePath, "/d", $ValidationRoot)
    [xml]$UnpackedManifest = Get-Content -LiteralPath (Join-Path $ValidationRoot "AppxManifest.xml") -Raw
    $UnpackedIdentity = $UnpackedManifest.SelectSingleNode("/*[local-name()='Package']/*[local-name()='Identity']")
    if ($UnpackedIdentity.GetAttribute("Name") -ne "Sunky.PlainMint" -or
        $UnpackedIdentity.GetAttribute("Publisher") -ne "CN=974DA2D2-9F3E-4E4C-BD31-E93F54CCB210" -or
        $UnpackedIdentity.GetAttribute("Version") -ne $PackageVersion) {
        throw "The packaged MSIX does not contain the expected Store identity."
    }

    $PackageArtifacts = @(Get-ChildItem -LiteralPath $OutputRoot -File | Where-Object {
        $_.Name -like "${BaseName}_*_store.msix" -or
        $_.Name -like "${BaseName}_*_setup.exe" -or
        $_.Name -like "${BaseName}_*_portable.zip"
    } | Sort-Object Name)
    $Checksums = foreach ($Artifact in $PackageArtifacts) {
        $Hash = Get-Sha256Hex -Path $Artifact.FullName
        "$Hash  $($Artifact.Name)"
    }
    $Checksums | Set-Content -LiteralPath (Join-Path $OutputRoot "SHA256SUMS.txt") -Encoding ASCII

    Write-Host "PlainMint $Version Microsoft Store package is ready:" -ForegroundColor Green
    Write-Host "  $PackagePath" -ForegroundColor Green
    Write-Host "The MSIX is unsigned for Partner Center; Microsoft signs Store packages during publication." -ForegroundColor DarkCyan
} finally {
    Pop-Location
    if ($null -eq $PreviousStoreChannel) {
        Remove-Item Env:VITE_APP_CHANNEL -ErrorAction SilentlyContinue
    } else {
        $env:VITE_APP_CHANNEL = $PreviousStoreChannel
    }
}
