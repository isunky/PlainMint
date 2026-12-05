<div align="center">
  <img src="app/public/plainmint-icon-source.png" width="92" alt="PlainMint">

  <h1>PlainMint</h1>
  <p>
    <strong>打开就写，轻松整理，安心保存。</strong><br>
    <em>Open, write, organize, and keep every word safe.</em>
  </p>

  <p>
    <a href="https://github.com/isunky/PlainMint/releases"><img src="https://img.shields.io/badge/download-Windows%20%7C%20macOS-18b7aa?style=flat-square" alt="Download"></a>
    <a href="https://github.com/isunky/PlainMint/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/isunky/PlainMint/ci.yml?style=flat-square&label=build" alt="Build"></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/isunky/PlainMint?style=flat-square&color=657076" alt="License"></a>
  </p>

  <p>
    <a href="https://github.com/isunky/PlainMint/releases"><strong>下载 / Download</strong></a>
    ·
    <a href="#zh-cn">简体中文</a>
    ·
    <a href="#english">English</a>
  </p>
</div>

<p align="center">
  <img src="app/qa/editor-1586x992.png" width="100%" alt="PlainMint editor">
</p>

<a id="zh-cn"></a>

## 简体中文

PlainMint 是一款面向 Windows 与 macOS 的轻量纯文本编辑器。无需 PlainMint 账户，默认在本机编辑，也可以选择用 OneDrive 接续草稿。

### 核心功能

- **文档再多也清楚** — 用多标签和左右分屏同时处理文件，还能并排比较差异、一次查找所有已打开文档
- **整理文本不用折腾** — 快速排序、去重、删除空行和行尾空格，配合多光标与矩形列编辑，批量修改更省事
- **从模板快速开始** — 十种实用模板覆盖会议纪要、客户沟通、需求、项目、日报周报与交接；创建前可搜索预览，并自动填入日期时间
- **阅读和编辑更舒服** — 语法高亮、自动换行、行号、明暗主题与多种强调色，让不同内容都清晰好读
- **关闭窗口也不慌** — 未命名草稿会被保留，会话恢复、自动备份和外部修改提醒默默守护正在编辑的内容
- **从打开到输出都顺手** — 支持最近文件、拖放打开、查找替换和系统打印，常用操作简单直接
- **更新不来打扰** — 只在你主动检查时获取新版本，是否下载和安装由你决定
- **融入 Windows 文件打开流程** — NSIS 安装时可选择常见文本格式，将 PlainMint 注册到“打开方式”；需要时可手动更改默认应用

### 下载

前往 [GitHub Releases](https://github.com/isunky/PlainMint/releases)，下载 Windows 安装程序或 macOS DMG，打开就可以开始记录。

> 当前安装包尚未进行商业代码签名，首次运行时系统可能显示安全提示。

**OneDrive 接续：** 在每台电脑的「设置 → 文件」选择同一个私人 OneDrive 文件夹，启用「同步草稿和打开的文件」并应用。草稿不会覆盖正式文件；上传由 OneDrive 客户端负责。建议将其下的 `PlainMint Workspace` 设为「始终保留在此设备上」。

---

<a id="english"></a>

## English

PlainMint is a lightweight plain-text editor for Windows and macOS. It works locally by default, requires no PlainMint account, and can optionally carry drafts across devices via OneDrive.

### Highlights

- **Stay clear across many documents** — Work with tabs and split view, compare files side by side, and search every open document at once
- **Clean up text without the busywork** — Sort lines, remove duplicates, blank lines, and trailing spaces, then make batch edits with multiple cursors and column selection
- **Start quickly with templates** — Ten practical templates cover meeting minutes, customer communication, requirements, projects, reports, and handovers, with search, previews, and automatic date/time fields
- **Make every file easier to read** — Syntax highlighting, word wrap, line numbers, light and dark modes, and several accent colors keep content comfortable and clear
- **Close without losing your train of thought** — Untitled drafts are preserved, while session recovery, automatic backups, and external-change alerts quietly protect your work
- **Keep everyday actions close** — Recent files, drag and drop, find and replace, and system printing are ready when you need them
- **Check for updates on your terms** — PlainMint looks for a new version only when you ask, leaving download and installation in your control
- **Fit into Windows file opening** — The NSIS installer can register PlainMint in Open with for selected text formats. Defaults can be changed manually in Windows

### Download

Get the Windows installer or macOS DMG from [GitHub Releases](https://github.com/isunky/PlainMint/releases), then open PlainMint and start writing.

> Current builds are unsigned, so your system may show a security warning on first launch.

**Continue with OneDrive:** In Settings → Files, choose the same private OneDrive folder on each device, enable **Sync drafts and open files**, and apply. Drafts do not overwrite original files; the OneDrive client handles uploads. For offline access, mark the `PlainMint Workspace` subfolder as **Always keep on this device**.

---

<details>
<summary><strong>开发与构建 / Development & Build</strong></summary>

<br>

**环境要求 / Requirements：** Node.js 22.22.2+（22.x）、24.15+（24.x）或 26+、Rust stable 与 [Tauri 2 前置依赖 / prerequisites](https://v2.tauri.app/start/prerequisites/)。

```bash
git clone https://github.com/isunky/PlainMint.git
cd PlainMint/app
npm install
npm run tauri:dev
```

```bash
npm run check          # 类型检查与测试 / Type checks and tests
npm run tauri:build    # 构建安装包 / Build desktop installers
```

Windows 可在仓库根目录双击 `build-windows.cmd`，生成 NSIS EXE 安装程序与免安装绿色 ZIP；产物统一位于 `artifacts/windows`。

On Windows, double-click `build-windows.cmd` in the repository root to produce an NSIS EXE installer plus a portable ZIP in `artifacts/windows`.

在 `app` 目录运行 `npm run build:msix`，可生成用于 Partner Center 提交的 MSIX（需要 Windows SDK/MakeAppx）。商店版 MSIX 不带个人证书签名，由 Microsoft Store 发布时签名；商店版更新由 Microsoft Store 管理。

Run `npm run build:msix` from `app` to create an MSIX for Partner Center (Windows SDK/MakeAppx required). The Store package is unsigned and is signed by Microsoft Store when published; Store builds receive updates through Microsoft Store.

只需构建商店包时，在 GitHub **Actions → Microsoft Store → Run workflow** 选择分支或标签，构建完成后从 **Artifacts** 下载 `plainmint-windows-x64-store-msix`，解压后将 `.msix` 上传至 Partner Center。

For a standalone Store build, select a branch or tag under **Actions → Microsoft Store → Run workflow**. Download `plainmint-windows-x64-store-msix` from **Artifacts**, then extract and upload the `.msix` to Partner Center.

### 发布 / Release

在 GitHub Actions 中手动运行 **Release**，并选择 `patch`、`minor` 或 `major`。工作流会自动推算下一版本号，随后构建并发布 Windows NSIS/绿色版、商店提交用 MSIX 与 macOS 安装包。

Run **Release** manually in GitHub Actions and choose `patch`, `minor`, or `major`. The workflow calculates the next version and publishes the Windows NSIS/portable packages, a Store-submission MSIX, and macOS installers.

</details>

## License

[GNU General Public License v3.0](LICENSE)
