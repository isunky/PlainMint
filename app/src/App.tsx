import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowLeft,
  ArrowRight,
  ArrowsLeftRight,
  ArrowsClockwise,
  CaretDown,
  CaretUp,
  ClockCounterClockwise,
  Cloud,
  Columns,
  Copy,
  DotsThree,
  FilePlus,
  FileText,
  Files,
  FloppyDisk,
  FolderOpen,
  GearSix,
  MagnifyingGlass,
  Lock,
  Minus,
  Plus,
  Printer,
  Square,
  TextAlignLeft,
  Toolbox,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import i18n, { resolveLocale } from "./i18n";
import { isAutoSaveEligible, isAutoSaveRevisionSuppressed } from "./autoSavePolicy";
import { needsExitSaveConfirmation, needsSaveConfirmation } from "./closePolicy";
import { displayDocumentName } from "./documentName";
import {
  builtInDocumentTemplates,
  createDocumentTemplate,
  templateDescription,
  templateDisplayName,
  templateSuggestedFileName,
  type DocumentTemplate,
  type DocumentTemplateCatalog,
  type DocumentTemplateChanges,
  type DocumentTemplatePreset,
} from "./documentTemplates";
import { buildEditorFontFamily } from "./fontSettings";
import { createWorkspaceSession, decideStartupRecovery } from "./recoveryPolicy";
import { relativeCloudPath, scopeKey } from "./cloudWorkspace";
import { useCloudWorkspace, type CloudDraftStatus, type CloudWorkspaceStatus } from "./useCloudWorkspace";
import { resolveInitialSaveFolder } from "./saveFolderPolicy";
import { findSearchMatches } from "./searchMatcher";
import { OPEN_DOCUMENT_RESULT_LIMIT, searchOpenedDocuments, type OpenedDocumentSearchResult } from "./openedDocumentSearch";
import { effectiveLanguage, isSyntaxHighlightableStats, languageLabelKey, languageOptionIds } from "./languageMetadata";
import { getTextStats } from "./textStats";
import type { ComparisonSide } from "./components/ConflictCompareView";
import { SettingsModal } from "./components/SettingsModal";
import {
  findNextInPane,
  findPreviousInPane,
  focusEditor,
  goToLineInPane,
  loadTextEditor,
  cleanupTextInPane,
  replaceAllSearchMatchesInPane,
  replaceCurrentSearchMatchInPane,
} from "./editorRuntime";

import {
  beginAppSession,
  applyDocumentTemplateChanges,
  appErrorCode,
  checkForUpdates,
  chooseAndOpenDocuments,
  chooseDirectory,
  closeWindow,
  copyText,
  deleteRecovery,
  inspectFileMetadata,
  encodedByteLength,
  getAppVersion,
  getContextMenuStatus,
  takePendingOpenPaths,
  listenForWindowClose,
  listenForFileDrop,
  listenForFileWatchChanges,
  listenForPendingOpenFiles,
  listRecoveries,
  loadRecentFiles,
  loadRecentlyClosedTabs,
  loadDocumentTemplates,
  loadSession,
  loadSettings,
  minimizeWindow,
  persistSession,
  persistRecentFiles,
  persistRecentlyClosedTabs,
  persistSettings,
  pruneRecoveries,
  openDocumentPath,
  openDocumentTemplatesDirectory,
  revealFileInDirectory,
  restoreRecoveries,
  saveDocument,
  setContextMenuEnabled,
  startDraggingWindow,
  syncFileWatches,
  showSourceCode,
  showAuthorProject,
  toggleMaximizeWindow,
  validateDirectory,
  writeRecovery,
  writeSafetyRecovery,
} from "./services/runtime";

const TextEditor = lazy(async () => {
  const { TextEditor: Component } = await loadTextEditor();
  return { default: Component };
});

const ConflictCompareView = lazy(async () => {
  const { ConflictCompareView: Component } = await import("./components/ConflictCompareView");
  return { default: Component };
});
import type { UpdateCheckResult, UpdateInstallProgress } from "./services/runtime";
import { useAppStore } from "./store";
import type { ContextMenuStatus, DirectoryValidationResult, DocumentRecord, EditorRevealTarget, Encoding, FileFingerprint, LanguageMode, LineEnding, OpenedDocument, PaneId, RecoveryEntry, RecentlyClosedTab, UserSettings, WorkspaceSession } from "./types";
import type { TextCleanupAction } from "./textCleanup";

type ModalState =
  | { type: "none" }
  | { type: "settings"; snapshot: UserSettings; templateId?: string }
  | { type: "recovery" }
  | { type: "startup-recovery"; session: WorkspaceSession }
  | { type: "templates"; pane: PaneId }
  | { type: "exit"; documents: DocumentRecord[] }
  | { type: "bulk-close"; targets: TabCloseTarget[]; documents: DocumentRecord[] }
  | { type: "close-tab"; pane: PaneId; tabId: string; document: DocumentRecord }
  | { type: "compare"; left: ComparisonDocument; right: ComparisonDocument }
  | {
    type: "conflict";
    documentId: string;
    revision: number;
    disk: OpenedDocument;
    phase: "compare" | "confirm-overwrite";
    busy?: "save-copy" | "reload" | "overwrite";
    message?: "disk-changed" | "backup-failed" | "same-path" | "action-failed";
  };

type TabCloseTarget = { pane: PaneId; tabId: string };
type ComparisonDocument = Pick<DocumentRecord, "filePath" | "fileName" | "untitledNumber" | "content" | "encoding" | "lineEnding" | "languageMode" | "detectedLanguage">;

type TabDragView = {
  tabId: string;
  sourcePane: PaneId;
  x: number;
  y: number;
  dragging: boolean;
  targetPane?: PaneId;
  targetIndex?: number;
  beforeTabId?: string;
  rightEdge?: boolean;
};

type TabContextMenuState = {
  pane: PaneId;
  tabId?: string;
  x: number;
  y: number;
};

const INITIAL_SESSION_PERSIST_DELAY_MS = 5_000;
const SESSION_PERSIST_DELAY_MS = 500;
const SESSION_MAX_WAIT_MS = 5_000;
const STARTUP_MAINTENANCE_DELAY_MS = 10_000;
const EDITOR_STARTUP_PREVIEW_LIMIT = 64_000;

type DirectoryField = "defaultSaveFolder" | "cloudSyncFolder";
type DirectoryCheck = {
  status: "idle" | "checking" | "valid" | "invalid";
  result?: DirectoryValidationResult;
};

type AvailableUpdate = Extract<UpdateCheckResult, { available: true }>;
type UpdateDialogState = {
  update: AvailableUpdate;
  status: "ready" | "preparing" | "downloading" | "installing" | "error";
  progress: number;
  error?: "checkpoint" | "install";
};

const emptyDirectoryChecks: Record<DirectoryField, DirectoryCheck> = {
  defaultSaveFolder: { status: "idle" },
  cloudSyncFolder: { status: "idle" },
};

interface SaveIntent {
  forceSaveAs?: boolean;
  automatic?: boolean;
  bypassFailure?: boolean;
  notifySuccess?: boolean;
}

function localizedDocumentName(document: Pick<DocumentRecord, "fileName" | "filePath" | "untitledNumber">, t: TFunction) {
  return displayDocumentName(document, (number) => t("untitledNumbered", { number }));
}

function comparisonSnapshot(document: DocumentRecord): ComparisonDocument {
  return {
    filePath: document.filePath,
    fileName: document.fileName,
    untitledNumber: document.untitledNumber,
    content: document.content,
    encoding: document.encoding,
    lineEnding: document.lineEnding,
    languageMode: document.languageMode,
    detectedLanguage: document.detectedLanguage,
  };
}

function comparisonSide(document: ComparisonDocument, label: string, unsavedLabel: string): ComparisonSide {
  const encoding = document.encoding === "utf-8-bom" ? "UTF-8 BOM"
    : document.encoding === "utf-16le" ? "UTF-16 LE"
      : document.encoding === "utf-16be" ? "UTF-16 BE"
        : "UTF-8";
  return {
    label,
    detail: `${document.filePath ?? label ?? unsavedLabel} · ${encoding} · ${document.lineEnding.toUpperCase()}`,
  };
}

const accentMap = {
  tiffany: "#18B7AA",
  graphite: "#4B5563",
  amber: "#E59A20",
  coral: "#E96F61",
  iris: "#8B6FD6",
};

function sameFingerprint(left?: FileFingerprint | null, right?: FileFingerprint | null) {
  return Boolean(left && right && left.hash === right.hash);
}

function normalizedWindowsPath(path: string) {
  return path.replace(/\\/g, "/").replace(/\/$/, "").toLocaleLowerCase();
}

function recoverySnapshot(document: DocumentRecord) {
  return {
    documentId: document.id,
    fileName: document.fileName,
    originalPath: document.filePath,
    content: document.content,
    encoding: document.encoding,
    lineEnding: document.lineEnding,
  };
}

function IconButton({
  label,
  children,
  active,
  disabled,
  onClick,
  className = "",
}: {
  label: string;
  children: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={"icon-button " + (active ? "active " : "") + className}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function AppLogo() {
  return (
    <img
      className="app-logo"
      src="/plainmint-icon-source.png"
      alt=""
    />
  );
}

function isTitlebarControl(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest("button, input, select, textarea, a"));
}


function TitleBar({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const draggingRef = useRef(false);
  const handleMouseDown = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== 0 || isTitlebarControl(event.target)) return;
    dragStartRef.current = { x: event.clientX, y: event.clientY };
    draggingRef.current = false;
  };
  const handleMouseMove = (event: ReactMouseEvent<HTMLElement>) => {
    const start = dragStartRef.current;
    if (!start || draggingRef.current || Math.hypot(event.clientX - start.x, event.clientY - start.y) < 3) return;
    draggingRef.current = true;
    void startDraggingWindow();
  };
  const clearDragStart = () => {
    dragStartRef.current = null;
    draggingRef.current = false;
  };
  const handleDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (isTitlebarControl(event.target)) return;
    clearDragStart();
    void toggleMaximizeWindow();
  };
  return (
    <header className="titlebar" onMouseDown={handleMouseDown} onMouseMove={handleMouseMove} onMouseUp={clearDragStart} onMouseLeave={clearDragStart} onDoubleClick={handleDoubleClick}>
      <div className="brand">
        <AppLogo />
        <span>{t("appName")}</span>
      </div>
      <div className="window-controls">
        <IconButton label={t("minimize")} onClick={() => void minimizeWindow()}><Minus size={18} /></IconButton>
        <IconButton label={t("maximize")} onClick={() => void toggleMaximizeWindow()}><Square size={15} /></IconButton>
        <IconButton label={t("close")} className="window-close" onClick={onClose}><X size={19} /></IconButton>
      </div>
    </header>
  );
}

function Welcome({
  recentFiles,
  recentFileMissing,
  onNew,
  onTemplates,
  onOpen,
  onOpenRecent,
  onRemoveRecent,
  onClearRecent,
  onRecovery,
  onRestoreSession,
}: {
  recentFiles: string[];
  recentFileMissing: Record<string, boolean>;
  onNew: () => void;
  onTemplates: () => void;
  onOpen: () => void;
  onOpenRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onClearRecent: () => void;
  onRecovery: () => void;
  onRestoreSession: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="welcome" aria-labelledby="welcome-title">
      <div className="welcome-start">
        <div className="welcome-hero">
          <AppLogo />
          <div>
            <h1 id="welcome-title">{t("welcomeTitle")}</h1>
            <p>{t("welcomeBody")}</p>
          </div>
        </div>
        <div className="welcome-actions">
          <button type="button" className="welcome-action welcome-main-action primary" onClick={onNew}><FilePlus size={23} /><span><strong>{t("createFile")}</strong><small>Ctrl / ⌘ + N</small></span></button>
          <button type="button" className="welcome-action welcome-main-action" onClick={onOpen}><FolderOpen size={23} /><span><strong>{t("openFile")}</strong><small>Ctrl / ⌘ + O</small></span></button>
          <div className="welcome-support-actions">
            <button type="button" className="welcome-action welcome-support-action" onClick={onTemplates}><Files size={22} /><span><strong>{t("templates")}</strong><small>{t("builtInTemplates")}</small></span></button>
            <button type="button" className="welcome-action welcome-support-action" onClick={onRestoreSession}><ArrowCounterClockwise size={22} /><span><strong>{t("restoreSession")}</strong><small>{t("sessionRecovery")}</small></span></button>
            <button type="button" className="welcome-action welcome-support-action" onClick={onRecovery}><FloppyDisk size={22} /><span><strong>{t("openRecovery")}</strong><small>{t("backupRecovery")}</small></span></button>
          </div>
        </div>
      </div>
      <div className="recent-panel">
        <div className="recent-panel-header">
          <h2>{t("recentFiles")}</h2>
          {recentFiles.length > 0 && <button type="button" className="recent-clear" onClick={onClearRecent}>{t("clearRecentFiles")}</button>}
        </div>
        {recentFiles.length === 0 ? <p>{t("recentEmpty")}</p> : (
          <div className="recent-list">
            {recentFiles.slice(0, 8).map((path) => (
              <div className={`recent-item ${recentFileMissing[path] ? "recent-item-missing" : ""}`} key={path}>
                <button
                  type="button"
                  className="recent-open"
                  disabled={recentFileMissing[path]}
                  aria-label={recentFileMissing[path] ? t("recentFileUnavailableName", { name: path.split(/[\\/]/).at(-1) }) : undefined}
                  title={recentFileMissing[path] ? t("recentFileUnavailableName", { name: path.split(/[\\/]/).at(-1) }) : path}
                  onClick={() => onOpenRecent(path)}
                >
                  <FileText size={19} />
                  <span><strong>{path.split(/[\\/]/).at(-1)}</strong><small>{recentFileMissing[path] ? `${t("recentFileMissing")} · ${path}` : path}</small></span>
                </button>
                <IconButton label={t("removeRecentFile", { name: path.split(/[\\/]/).at(-1) })} className="recent-remove" onClick={() => onRemoveRecent(path)}><X size={17} /></IconButton>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function ToolbarSplitAction({
  icon: Icon,
  label,
  shortcut,
  disabled = false,
  onClick,
  menuLabel,
  menuAriaLabel,
  menu,
  menuClassName = "",
  withDivider = false,
}: {
  icon: Icon;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: () => void;
  menuLabel: string;
  menuAriaLabel: string;
  menu: (dismiss: () => void) => ReactNode;
  menuClassName?: string;
  withDivider?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const dismiss = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) dismiss();
    };
    window.setTimeout(() => {
      menuRef.current?.querySelector<HTMLButtonElement>("button[role='menuitem']:not(:disabled)")?.focus();
    }, 0);
    window.addEventListener("pointerdown", dismissOutside);
    return () => window.removeEventListener("pointerdown", dismissOutside);
  }, [dismiss, open]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("button[role='menuitem']:not(:disabled)") ?? [])];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
      return;
    }
    if (!( ["ArrowDown", "ArrowUp", "Home", "End"] as string[]).includes(event.key) || items.length === 0) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
        : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  const title = shortcut ? `${label} (${shortcut})` : label;
  return (
    <div className={`toolbar-action-wrap toolbar-split-action ${withDivider ? "with-divider" : ""}`} ref={menuRef}>
      <button type="button" className="toolbar-split-main" aria-label={label} disabled={disabled} onClick={onClick} title={title}>
        <Icon size={20} weight="regular" />
        <span>{label}</span>
      </button>
      <button
        ref={triggerRef}
        type="button"
        className="toolbar-split-trigger"
        aria-label={menuLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        title={menuLabel}
      >
        {open ? <CaretUp size={15} weight="bold" /> : <CaretDown size={15} weight="bold" />}
      </button>
      {open && <div className={`toolbar-popup-menu toolbar-split-menu ${menuClassName}`} role="menu" aria-label={menuAriaLabel} tabIndex={-1} onKeyDown={onKeyDown}>{menu(dismiss)}</div>}
    </div>
  );
}

function RecentFilesToolbarMenu({
  recentFiles,
  recentFileMissing,
  onOpen,
  onRemove,
  onClear,
  withDivider = false,
}: {
  recentFiles: string[];
  recentFileMissing: Record<string, boolean>;
  onOpen: (path: string) => void;
  onRemove: (path: string) => void;
  onClear: () => void;
  withDivider?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const dismiss = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const run = (action: () => void) => () => {
    dismiss();
    action();
  };

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) dismiss();
    };
    window.setTimeout(() => {
      const menu = menuRef.current?.querySelector<HTMLDivElement>("[role='menu']");
      const firstItem = menu?.querySelector<HTMLButtonElement>("button[role='menuitem']:not(:disabled)");
      (firstItem ?? menu)?.focus();
    }, 0);
    window.addEventListener("pointerdown", dismissOutside);
    return () => window.removeEventListener("pointerdown", dismissOutside);
  }, [dismiss, open]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("button[role='menuitem']:not(:disabled)") ?? [])];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
      return;
    }

    if (!(["ArrowDown", "ArrowUp", "Home", "End"] as string[]).includes(event.key) || items.length === 0) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
        : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <div className={"toolbar-action-wrap recent-files-trigger " + (withDivider ? "with-divider" : "")} ref={menuRef}>
      <button
        ref={triggerRef}
        type="button"
        className="toolbar-action toolbar-icon-action"
        aria-label={t("recentFiles")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        title={t("recentFiles")}
      >
        <ClockCounterClockwise size={20} weight="regular" />
        <span className="toolbar-action-label">{t("recentFiles")}</span>
      </button>
      {open && (
        <div className="recent-files-menu" role="menu" aria-label={t("recentFiles")} tabIndex={-1} onKeyDown={onKeyDown}>
          {recentFiles.length === 0 ? <p className="recent-files-menu-empty">{t("recentEmpty")}</p> : (
            <>
              <div className="recent-files-menu-list">
                {recentFiles.map((path) => {
                  const fileName = path.split(/[\\/]/).at(-1) ?? path;
                  const missing = recentFileMissing[path] === true;
                  return (
                    <div className="recent-files-menu-item" key={path}>
                      <button
                        type="button"
                        role="menuitem"
                        className={`recent-files-menu-open ${missing ? "recent-files-menu-open-missing" : ""}`}
                        disabled={missing}
                        aria-label={missing ? t("recentFileUnavailableName", { name: fileName }) : undefined}
                        title={missing ? t("recentFileUnavailableName", { name: fileName }) : path}
                        onClick={run(() => onOpen(path))}
                      >
                        <FileText size={18} />
                        <span><strong>{fileName}</strong><small>{missing ? `${t("recentFileMissing")} · ${path}` : path}</small></span>
                      </button>
                      <button type="button" role="menuitem" className="icon-button recent-files-menu-remove" aria-label={t("removeRecentFile", { name: fileName })} title={t("removeRecentFile", { name: fileName })} onClick={run(() => onRemove(path))}><X size={16} /></button>
                    </div>
                  );
                })}
              </div>
              <div className="menu-separator" role="separator" />
              <button type="button" role="menuitem" className="recent-files-menu-clear" onClick={run(onClear)}>{t("clearRecentFiles")}</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function RecentFilesSplitToolbarMenu({
  recentFiles,
  recentFileMissing,
  onOpenFile,
  onOpenRecent,
  onRemove,
  onClear,
  withDivider = false,
}: {
  recentFiles: string[];
  recentFileMissing: Record<string, boolean>;
  onOpenFile: () => void;
  onOpenRecent: (path: string) => void;
  onRemove: (path: string) => void;
  onClear: () => void;
  withDivider?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <ToolbarSplitAction
      icon={FolderOpen}
      label={t("open")}
      shortcut="Ctrl / ⌘ + O"
      onClick={onOpenFile}
      menuLabel={t("openOptions")}
      menuAriaLabel={t("recentFiles")}
      menuClassName="recent-files-menu"
      withDivider={withDivider}
      menu={(dismiss) => recentFiles.length === 0 ? <p className="recent-files-menu-empty">{t("recentEmpty")}</p> : (
        <>
          <div className="recent-files-menu-list">
            {recentFiles.map((path) => {
              const fileName = path.split(/[\\/]/).at(-1) ?? path;
              const missing = recentFileMissing[path] === true;
              return (
                <div className="recent-files-menu-item" key={path}>
                  <button
                    type="button"
                    role="menuitem"
                    className={`recent-files-menu-open ${missing ? "recent-files-menu-open-missing" : ""}`}
                    disabled={missing}
                    aria-label={missing ? t("recentFileUnavailableName", { name: fileName }) : undefined}
                    title={missing ? t("recentFileUnavailableName", { name: fileName }) : path}
                    onClick={() => { dismiss(); onOpenRecent(path); }}
                  >
                    <FileText size={18} />
                    <span><strong>{fileName}</strong><small>{missing ? `${t("recentFileMissing")} · ${path}` : path}</small></span>
                  </button>
                  <button type="button" role="menuitem" className="icon-button recent-files-menu-remove" aria-label={t("removeRecentFile", { name: fileName })} title={t("removeRecentFile", { name: fileName })} onClick={() => { dismiss(); onRemove(path); }}><X size={16} /></button>
                </div>
              );
            })}
          </div>
          <div className="menu-separator" role="separator" />
          <button type="button" role="menuitem" className="recent-files-menu-clear" onClick={() => { dismiss(); onClear(); }}>{t("clearRecentFiles")}</button>
        </>
      )}
    />
  );
}

function TextToolsToolbarMenu({
  disabled,
  onCleanup,
  withDivider = false,
}: {
  disabled: boolean;
  onCleanup: (action: TextCleanupAction) => void;
  withDivider?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const dismiss = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) dismiss();
    };
    window.setTimeout(() => menuRef.current?.querySelector<HTMLButtonElement>("button[role='menuitem']:not(:disabled)")?.focus(), 0);
    window.addEventListener("pointerdown", dismissOutside);
    return () => window.removeEventListener("pointerdown", dismissOutside);
  }, [dismiss, open]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("button[role='menuitem']:not(:disabled)") ?? [])];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || items.length === 0) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <div className={"toolbar-action-wrap toolbar-tools-trigger " + (withDivider ? "with-divider" : "")} ref={menuRef}>
      <button
        ref={triggerRef}
        type="button"
        className="toolbar-action toolbar-icon-action"
        aria-label={t("tools")}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        title={t("tools")}
      >
        <Toolbox size={20} weight="regular" />
        <span className="toolbar-action-label">{t("tools")}</span>
      </button>
      {open && (
        <div className="toolbar-popup-menu toolbar-tools-menu" role="menu" aria-label={t("tools")} tabIndex={-1} onKeyDown={onKeyDown}>
          {(["sortAscending", "sortDescending", "deduplicate", "removeBlankLines", "trimTrailingWhitespace"] as TextCleanupAction[]).map((action) => (
            <button key={action} type="button" role="menuitem" className="toolbar-menu-item" onClick={() => { dismiss(); onCleanup(action); }}>
              {t(`textCleanup_${action}`)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface ToolbarProps {
  canUndo: boolean;
  canRedo: boolean;
  split: boolean;
  wrap: boolean;
  canCompare: boolean;
  hasActiveDocument: boolean;
  canUseTools: boolean;
  recentFiles: string[];
  recentFileMissing: Record<string, boolean>;
  onNew: () => void;
  onTemplates: () => void;
  onOpen: () => void;
  onOpenRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onClearRecent: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onPrint: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onFind: () => void;
  onReplace: () => void;
  onCleanup: (action: TextCleanupAction) => void;
  onCompare: () => void;
  onWrap: () => void;
  onSplit: () => void;
  onSettings: () => void;
}

type ToolbarActionKey = "new" | "open" | "save" | "print" | "undo" | "redo" | "find" | "replace" | "compare" | "wrap" | "split" | "tools";
type ToolbarActionGroup = "file" | "edit" | "view";
type ToolbarAction = {
  key: ToolbarActionKey;
  group: ToolbarActionGroup;
  label: string;
  icon?: Icon;
  action?: () => void;
  showLabel: boolean;
  shortcut?: string;
  disabled?: boolean;
  pressed?: boolean;
  kind?: "new" | "open" | "save" | "tools";
};

const toolbarCollapsePriority: ToolbarActionKey[] = [
  "print", "replace", "tools", "compare", "split", "wrap", "redo", "undo", "find",
];

function Toolbar(props: ToolbarProps) {
  const { t } = useTranslation();
  const actions: ToolbarAction[] = [
    { key: "new", group: "file", label: t("new"), icon: FilePlus, action: props.onNew, showLabel: true, shortcut: "Ctrl / ⌘ + N", kind: "new" },
    { key: "open", group: "file", label: t("open"), icon: FolderOpen, action: props.onOpen, showLabel: true, shortcut: "Ctrl / ⌘ + O", kind: "open" },
    { key: "save", group: "file", label: t("save"), icon: FloppyDisk, action: props.onSave, showLabel: true, shortcut: "Ctrl / ⌘ + S", disabled: !props.hasActiveDocument, kind: "save" },
    { key: "print", group: "file", label: t("print"), icon: Printer, action: props.onPrint, showLabel: false, shortcut: "Ctrl / ⌘ + P", disabled: !props.hasActiveDocument },
    { key: "undo", group: "edit", label: t("undo"), icon: ArrowCounterClockwise, action: props.onUndo, showLabel: false, shortcut: "Ctrl / ⌘ + Z", disabled: !props.canUndo },
    { key: "redo", group: "edit", label: t("redo"), icon: ArrowClockwise, action: props.onRedo, showLabel: false, shortcut: "Ctrl / ⌘ + Y", disabled: !props.canRedo },
    { key: "find", group: "edit", label: t("find"), icon: MagnifyingGlass, action: props.onFind, showLabel: false, shortcut: "Ctrl / ⌘ + F", disabled: !props.hasActiveDocument },
    { key: "replace", group: "edit", label: t("replace"), icon: ArrowsClockwise, action: props.onReplace, showLabel: false, shortcut: "Ctrl / ⌘ + H", disabled: !props.hasActiveDocument },
    { key: "compare", group: "view", label: t("compare"), icon: ArrowsLeftRight, action: props.onCompare, showLabel: false, shortcut: "Ctrl / ⌘ + Shift + D", disabled: !props.canCompare },
    { key: "wrap", group: "view", label: t("wrap"), icon: TextAlignLeft, action: props.onWrap, showLabel: false, pressed: props.wrap },
    { key: "split", group: "view", label: t("split"), icon: Columns, action: props.onSplit, showLabel: false, shortcut: "Ctrl / ⌘ + \\", pressed: props.split },
    { key: "tools", group: "view", label: t("tools"), showLabel: false, kind: "tools", disabled: !props.canUseTools },
  ];
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [overflowKeys, setOverflowKeys] = useState<ToolbarActionKey[]>([]);

  const calculateOverflow = useCallback(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || toolbar.clientWidth === 0) {
      setOverflowKeys((current) => current.length ? [] : current);
      return;
    }
    const settingsWidth = toolbar.querySelector<HTMLElement>("[data-toolbar-settings]")?.getBoundingClientRect().width ?? 38;
    const availableWidth = toolbar.clientWidth - settingsWidth - 20;
    const actionWidth = (action: ToolbarAction) => action.kind === "new" || action.kind === "open" || action.kind === "save" ? 98 : action.showLabel ? 72 : 38;
    const totalWidth = (visible: ToolbarAction[], hasOverflow: boolean) => visible.reduce((width, action, index) => (
      width + actionWidth(action) + (index > 0 && action.group !== visible[index - 1]?.group ? 14 : 0)
    ), hasOverflow ? 38 : 0);
    const visible = [...actions];
    const hidden: ToolbarActionKey[] = [];
    for (const key of toolbarCollapsePriority) {
      if (totalWidth(visible, hidden.length > 0) <= availableWidth) break;
      const index = visible.findIndex((action) => action.key === key);
      if (index >= 0) {
        visible.splice(index, 1);
        hidden.push(key);
      }
    }
    setOverflowKeys((current) => current.length === hidden.length && current.every((key, index) => key === hidden[index]) ? current : hidden);
  }, [actions]);

  useLayoutEffect(() => {
    calculateOverflow();
    const toolbar = toolbarRef.current;
    if (!toolbar || typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", calculateOverflow);
      return () => window.removeEventListener("resize", calculateOverflow);
    }
    const observer = new ResizeObserver(calculateOverflow);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [calculateOverflow]);

  const visibleActions = actions.filter((action) => !overflowKeys.includes(action.key));
  const overflowActions = actions.filter((action) => overflowKeys.includes(action.key));
  return (
    <div className="toolbar" role="toolbar" aria-label={t("toolbar")} ref={toolbarRef}>
      <div className="toolbar-actions">
        {visibleActions.map((action, index) => {
          const withDivider = index > 0 && action.group !== visibleActions[index - 1]?.group;
          if (action.kind === "new") {
            return (
              <ToolbarSplitAction
                key={action.key}
                icon={FilePlus}
                label={action.label}
                shortcut={action.shortcut}
                disabled={Boolean(action.disabled)}
                onClick={action.action!}
                menuLabel={t("newOptions")}
                menuAriaLabel={t("newOptions")}
                withDivider={withDivider}
                menu={(dismiss) => <button type="button" role="menuitem" className="toolbar-menu-item" onClick={() => { dismiss(); props.onTemplates(); }}>{t("newFromTemplate")}</button>}
              />
            );
          }
          if (action.kind === "open") {
            return <RecentFilesSplitToolbarMenu key={action.key} recentFiles={props.recentFiles} recentFileMissing={props.recentFileMissing} onOpenFile={props.onOpen} onOpenRecent={props.onOpenRecent} onRemove={props.onRemoveRecent} onClear={props.onClearRecent} withDivider={withDivider} />;
          }
          if (action.kind === "save") {
            return (
              <ToolbarSplitAction
                key={action.key}
                icon={FloppyDisk}
                label={action.label}
                shortcut={action.shortcut}
                disabled={Boolean(action.disabled)}
                onClick={action.action!}
                menuLabel={t("saveOptions")}
                menuAriaLabel={t("saveOptions")}
                withDivider={withDivider}
                menu={(dismiss) => <button type="button" role="menuitem" className="toolbar-menu-item" onClick={() => { dismiss(); props.onSaveAs(); }}>{t("saveAs")}</button>}
              />
            );
          }
          if (action.kind === "tools") {
            return <TextToolsToolbarMenu key={action.key} disabled={Boolean(action.disabled)} onCleanup={props.onCleanup} withDivider={withDivider} />;
          }
          const Icon = action.icon!;
          const title = action.shortcut ? `${action.label} (${action.shortcut})` : action.label;
          return (
            <div className={"toolbar-action-wrap " + (withDivider ? "with-divider" : "")} key={action.key}>
              <button
                type="button"
                className={`toolbar-action ${action.showLabel ? "toolbar-labeled-action" : "toolbar-icon-action"} ${action.pressed ? "active" : ""}`}
                aria-label={action.label}
                aria-pressed={action.pressed}
                disabled={action.disabled}
                onClick={action.action}
                title={title}
              >
                <Icon size={20} weight="regular" />
                <span className="toolbar-action-label">{action.label}</span>
              </button>
            </div>
          );
        })}
        <ToolbarOverflowMenu actions={overflowActions} onCleanup={props.onCleanup} />
      </div>
      <div className="toolbar-action-wrap toolbar-settings" data-toolbar-settings>
        <button type="button" className="toolbar-action toolbar-icon-action" aria-label={t("settings")} onClick={props.onSettings} title={t("settings")}>
          <GearSix size={20} />
          <span className="toolbar-action-label">{t("settings")}</span>
        </button>
      </div>
    </div>
  );
}

function ToolbarOverflowMenu({
  actions,
  onCleanup,
}: {
  actions: ToolbarAction[];
  onCleanup: (action: TextCleanupAction) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<"root" | "tools">("root");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const dismiss = useCallback((restoreFocus = false) => {
    setOpen(false);
    setPanel("root");
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) dismiss();
    };
    window.setTimeout(() => menuRef.current?.querySelector<HTMLButtonElement>("[role^='menuitem']:not(:disabled)")?.focus(), 0);
    window.addEventListener("pointerdown", dismissOutside);
    return () => window.removeEventListener("pointerdown", dismissOutside);
  }, [dismiss, open, panel]);

  if (actions.length === 0) return null;

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role^='menuitem']:not(:disabled)") ?? [])];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || items.length === 0) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  const run = (action: () => void) => () => {
    dismiss();
    action();
  };

  const renderRoot = () => actions.map((action) => {
    if (action.kind === "tools") {
      return (
        <button key={action.key} type="button" role="menuitem" className="toolbar-menu-item toolbar-menu-submenu" disabled={action.disabled} onClick={() => setPanel("tools")}>
          <span>{action.label}</span><span aria-hidden="true">›</span>
        </button>
      );
    }
    return (
      <button key={action.key} type="button" role={action.pressed === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={action.pressed} className="toolbar-menu-item" disabled={action.disabled} onClick={run(action.action!)}>
        <span>{action.label}</span>{action.shortcut && <kbd>{action.shortcut}</kbd>}
      </button>
    );
  });

  const renderTools = () => (
    <>
      <button type="button" role="menuitem" className="toolbar-menu-item toolbar-menu-back" onClick={() => setPanel("root")}>‹ {t("moreActions")}</button>
      {(["sortAscending", "sortDescending", "deduplicate", "removeBlankLines", "trimTrailingWhitespace"] as TextCleanupAction[]).map((action) => (
        <button key={action} type="button" role="menuitem" className="toolbar-menu-item" onClick={run(() => onCleanup(action))}>{t(`textCleanup_${action}`)}</button>
      ))}
    </>
  );

  const label = panel === "tools" ? t("tools") : t("moreActions");
  return (
    <div className="toolbar-action-wrap toolbar-overflow-trigger" ref={menuRef}>
      <button ref={triggerRef} type="button" className="toolbar-action toolbar-icon-action" aria-label={t("moreActions")} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((current) => !current)} title={t("moreActions")}>
        <DotsThree size={20} weight="bold" />
      </button>
      {open && <div className="toolbar-popup-menu toolbar-overflow-menu" role="menu" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown}>
        {panel === "root" ? renderRoot() : renderTools()}
      </div>}
    </div>
  );
}

function TabBar({
  pane,
  onClose,
  onActivate,
  onPointerDown,
  onContextMenu,
  drag,
  draftStatus,
}: {
  pane: PaneId;
  onClose: (pane: PaneId, tabId: string) => void;
  onActivate: (pane: PaneId, tabId: string) => void;
  onPointerDown: (pane: PaneId, tabId: string, event: React.PointerEvent<HTMLElement>) => void;
  onContextMenu: (menu: TabContextMenuState) => void;
  drag: TabDragView | null;
  draftStatus: (document: DocumentRecord) => CloudDraftStatus | undefined;
}) {
  const { t } = useTranslation();
  const tabs = useAppStore((state) => state.tabs[pane]);
  const activeTab = useAppStore((state) => state.activeTab[pane]);
  const documents = useAppStore((state) => state.documents);
  const createDocument = useAppStore((state) => state.createDocument);
  return (
    <div className="tabbar" role="tablist" aria-label={pane === "left" ? t("leftPane") : t("rightPane")}>
      <div
        className={"tabs-scroll " + (drag?.dragging && drag.targetPane === pane ? "drag-target" : "")}
        data-tabbar-pane={pane}
        onDoubleClick={(event) => {
          if ((event.target as HTMLElement).closest(".tab, .new-tab")) return;
          createDocument(pane);
        }}
        onContextMenu={(event) => {
          if ((event.target as HTMLElement).closest(".tab")) return;
          event.preventDefault();
          onContextMenu({ pane, x: event.clientX, y: event.clientY });
        }}
      >
        {tabs.map((tab) => {
          const document = documents[tab.documentId];
          if (!document) return null;
          const statusLabel = document.missing
            ? t("tabFileMissing")
            : document.externalModified
              ? t("tabExternalModified")
              : document.readOnly
                ? t("tabReadOnly")
                : undefined;
          const StatusIcon = document.missing
            ? WarningCircle
            : document.externalModified
              ? ArrowsClockwise
              : document.readOnly
                ? Lock
                : FileText;
          const draft = draftStatus(document);
          const draftLabel = draft ? t(draft === "written" ? "cloudTabWritten" : "cloudTabPending") : undefined;
          return (
            <div
              role="tab"
              tabIndex={activeTab === tab.id ? 0 : -1}
              aria-selected={activeTab === tab.id}
              aria-label={[localizedDocumentName(document, t), document.dirty ? t("tabUnsaved") : "", draftLabel, statusLabel].filter(Boolean).join(", ")}
              className={"tab " + (activeTab === tab.id ? "active " : "") + (drag?.dragging && drag.tabId === tab.id ? "dragging " : "") + (drag?.dragging && drag.targetPane === pane && drag.beforeTabId === tab.id ? "drop-before" : "")}
              key={tab.id}
              data-tab-id={tab.id}
              data-tab-pane={pane}
              onClick={() => onActivate(pane, tab.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onActivate(pane, tab.id);
                }
              }}
              onPointerDown={(event) => onPointerDown(pane, tab.id, event)}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                onClose(pane, tab.id);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                onContextMenu({ pane, tabId: tab.id, x: event.clientX, y: event.clientY });
              }}
            >
              <span className="tab-status-icon" title={statusLabel}><StatusIcon size={18} /></span>
              <span className="tab-name">{localizedDocumentName(document, t)}</span>
              {document.dirty && <span className={draft ? `dirty-dot cloud-draft-${draft}` : "dirty-dot"} title={draftLabel ?? t("tabUnsaved")} aria-hidden="true" />}
              <button type="button" className="tab-close" aria-label={t("closeTab", { name: localizedDocumentName(document, t) })} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onClose(pane, tab.id); }}>
                <X size={16} />
              </button>
            </div>
          );
        })}
        {drag?.dragging && drag.targetPane === pane && !drag.beforeTabId && <span className="tab-drop-end" aria-hidden="true" />}
        <IconButton label={t("new")} className="new-tab" onClick={() => createDocument(pane)}><Plus size={20} /></IconButton>
      </div>
    </div>
  );
}

function SearchBar({
  pane,
  matches,
  searchValid,
  matchIndex,
  onMatchIndex,
  openedResult,
  documents,
  onSelectOpenedMatch,
}: {
  pane: PaneId;
  matches: Array<{ from: number; to: number }>;
  searchValid: boolean;
  matchIndex: number;
  onMatchIndex: (index: number) => void;
  openedResult: OpenedDocumentSearchResult & { searching: boolean };
  documents: Record<string, DocumentRecord>;
  onSelectOpenedMatch: (documentId: string, match: { from: number; to: number }) => void;
}) {
  const { t } = useTranslation();
  const search = useAppStore((state) => state.search);
  const setSearch = useAppStore((state) => state.setSearch);
  const openedScope = search.scope === "opened" && !search.replaceOpen;
  const hasMatches = searchValid && matches.length > 0;
  const invalidQuery = Boolean(search.query && !(openedScope ? openedResult.valid : searchValid));
  const noMatches = Boolean(search.query && !invalidQuery && !(openedScope && openedResult.searching)
    && (openedScope ? openedResult.total === 0 : !hasMatches));
  const go = (direction: -1 | 1) => {
    if (!hasMatches) return;
    const next = (matchIndex + direction + matches.length) % matches.length;
    onMatchIndex(next);
    direction > 0 ? findNextInPane(pane) : findPreviousInPane(pane);
  };
  const close = () => {
    setSearch({ open: false, scope: "document" });
    window.requestAnimationFrame(() => focusEditor(pane));
  };
  return (
    <div className={`searchbar ${search.replaceOpen ? "replace-mode" : "find-mode"} ${openedScope ? "opened-documents-mode" : ""}`} role="search" aria-label={t("find")} onKeyDown={(event) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    }}>
      <div className="searchbar-primary">
        <div className={"search-input-wrap " + (invalidQuery ? "invalid-query" : noMatches ? "no-match" : "")}>
          <MagnifyingGlass size={18} />
          <input
            autoFocus
            className="search-query-input"
            aria-label={t("find")}
            aria-invalid={invalidQuery || undefined}
            spellCheck={false}
            value={search.query}
            placeholder={t("find")}
            onChange={(event) => { setSearch({ query: event.target.value }); onMatchIndex(0); }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !openedScope) go(event.shiftKey ? -1 : 1);
              if (event.key === "ArrowDown" && openedScope) {
                const firstResult = document.querySelector<HTMLButtonElement>(".opened-search-result");
                if (firstResult) { event.preventDefault(); firstResult.focus(); }
              }
            }}
          />
        </div>
        {!openedScope && <div className="search-navigation">
          <IconButton label={t("previousMatch")} onClick={() => go(-1)} disabled={!hasMatches}><CaretUp size={17} /></IconButton>
          <IconButton label={t("nextMatch")} onClick={() => go(1)} disabled={!hasMatches}><CaretDown size={17} /></IconButton>
        </div>}
        <select className="search-scope" aria-label={t("searchScope")} value={openedScope ? "opened" : "document"} disabled={search.replaceOpen} onChange={(event) => setSearch({ scope: event.target.value as "document" | "opened", replaceOpen: false })}>
          <option value="document">{t("searchCurrentDocument")}</option>
          <option value="opened">{t("searchOpenedDocuments")}</option>
        </select>
        <span className={"match-count " + (invalidQuery ? "invalid-query" : noMatches ? "no-match" : "")} aria-live="polite">{!search.query ? t("searchPrompt") : openedScope
          ? openedResult.searching ? t("searchingOpenedDocuments") : !openedResult.valid ? t("invalidRegularExpression") : openedResult.total ? t("openedSearchSummary", { matches: openedResult.total, documents: openedResult.documentCount }) : t("noMatches")
          : search.query && !searchValid ? t("invalidRegularExpression") : hasMatches ? t("matchCount", { current: Math.min(matchIndex + 1, matches.length), total: matches.length }) : t("noMatches")}</span>
        <div className="search-options">
          <label className="check-control" title={t("caseSensitive")}><input type="checkbox" aria-label={t("caseSensitive")} checked={search.caseSensitive} onChange={(event) => setSearch({ caseSensitive: event.target.checked })} /><span className="check-control-label">{t("caseSensitive")}</span><span className="check-control-compact" aria-hidden="true">Aa</span></label>
          <label className="check-control" title={t("wholeWord")}><input type="checkbox" aria-label={t("wholeWord")} checked={search.wholeWord} onChange={(event) => setSearch({ wholeWord: event.target.checked })} /><span className="check-control-label">{t("wholeWord")}</span><span className="check-control-compact" aria-hidden="true">W</span></label>
          <label className="check-control" title={t("regularExpression")}><input type="checkbox" aria-label={t("regularExpression")} checked={search.regexp} onChange={(event) => setSearch({ regexp: event.target.checked })} /><span className="check-control-label">{t("regularExpression")}</span><span className="check-control-compact" aria-hidden="true">.*</span></label>
        </div>
      </div>
      {search.replaceOpen && (
        <div className="searchbar-replace">
          <input className="replace-input" aria-label={t("replaceWith")} value={search.replacement} placeholder={t("replaceWith")} onChange={(event) => setSearch({ replacement: event.target.value })} />
          <button type="button" className="button-secondary search-action" disabled={!hasMatches} onClick={() => {
            const match = matches[Math.min(matchIndex, matches.length - 1)];
            if (replaceCurrentSearchMatchInPane(pane, match)) onMatchIndex(0);
          }}>{t("replace")}</button>
          <button type="button" className="button-primary search-action" disabled={!hasMatches} onClick={() => { if (replaceAllSearchMatchesInPane(pane)) onMatchIndex(0); }}>{t("replaceAll")}</button>
        </div>
      )}
      {openedScope && search.query && !openedResult.searching && openedResult.valid && (
        <div className="opened-search-results" aria-label={t("searchOpenedDocuments")}>
          {openedResult.truncated && <p className="opened-search-truncated" role="status">{t("openedSearchTruncated", { shown: OPEN_DOCUMENT_RESULT_LIMIT, total: openedResult.total })}</p>}
          {openedResult.groups.map((group) => {
            const resultDocument = documents[group.documentId];
            if (!resultDocument) return null;
            return <section className="opened-search-group" key={group.documentId}>
              <header><strong>{localizedDocumentName(resultDocument, t)}</strong><span>{t("openedSearchGroupCount", { count: group.matchCount })}</span></header>
              {resultDocument.filePath && openedResult.groups.filter((other) => documents[other.documentId]?.fileName === resultDocument.fileName).length > 1 && <span className="opened-search-path">{resultDocument.filePath}</span>}
              {group.matches.map((match) => <button
                type="button"
                className="opened-search-result"
                key={`${match.from}-${match.to}`}
                onClick={() => onSelectOpenedMatch(group.documentId, match)}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                  event.preventDefault();
                  const items = [...window.document.querySelectorAll<HTMLButtonElement>(".opened-search-result")];
                  const index = items.indexOf(event.currentTarget);
                  items[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
                }}
              ><span className="opened-search-line">{t("searchResultLine", { line: match.line })}</span><span className="opened-search-preview">{match.preview || " "}</span></button>)}
            </section>;
          })}
        </div>
      )}
      <IconButton label={t("closeSearch")} className="search-close" onClick={close}><X size={18} /></IconButton>
    </div>
  );
}

function CloudStatusIndicator({ status }: { status?: CloudWorkspaceStatus }) {
  const { t } = useTranslation();
  if (!status) return null;
  const label = t(status.key);
  const detail = status.detail ?? (status.key === "cloudSyncWritten" ? t("cloudWrittenHint") : undefined);
  return (
    <span className={`status-cloud ${status.key}`} role="status" title={detail ? `OneDrive · ${label} — ${detail}` : `OneDrive · ${label}`}>
      <Cloud size={14} aria-hidden="true" />
      <span className="status-cloud-text">OneDrive · {label}</span>
    </span>
  );
}

function StatusBar({ pane, document, cloudStatus }: { pane: PaneId; document?: DocumentRecord; cloudStatus?: CloudWorkspaceStatus }) {
  const { t } = useTranslation();
  const cursor = useAppStore((state) => state.cursor[pane]);
  const updateDocumentFormat = useAppStore((state) => state.updateDocumentFormat);
  const setDocumentLanguageMode = useAppStore((state) => state.setDocumentLanguageMode);
  if (!document) return <div className="statusbar" aria-label={t("statusbar")}><CloudStatusIndicator status={cloudStatus} /></div>;
  const textStats = document.textStats ?? getTextStats(document.content);
  const characters = textStats.characters;
  const lines = textStats.lines;
  const resolvedLanguage = effectiveLanguage(document);
  const syntaxHighlightable = isSyntaxHighlightableStats(textStats);
  const languageTitle = syntaxHighlightable
    ? t(languageLabelKey(resolvedLanguage))
    : t("syntaxHighlightPaused");
  return (
    <div className="statusbar" aria-label={t("statusbar")}>
      <div className="statusbar-group statusbar-position">
        <span className="status-cursor">{t("cursor", { line: cursor.line, column: cursor.column })}</span>
        <span className="status-selection">{t("selectedCharacters", { count: cursor.selected })}</span>
        <span className="status-characters">{t("characters", { count: characters })}</span>
      </div>
      <span className="status-spacer" />
      <CloudStatusIndicator status={cloudStatus} />
      <div className="statusbar-group statusbar-format">
        <span className="status-lines">{t("lines", { count: lines })}</span>
        <select className="status-format-select" aria-label={t("fileEncoding")} value={document.encoding} disabled={document.readOnly} onChange={(event) => updateDocumentFormat(document.id, { encoding: event.target.value as Encoding })}>
          <option value="utf-8">UTF-8</option>
          <option value="utf-8-bom">UTF-8 BOM</option>
          <option value="utf-16le">UTF-16 LE</option>
          <option value="utf-16be">UTF-16 BE</option>
        </select>
        <select className="status-format-select" aria-label={t("fileLineEnding")} value={document.lineEnding} disabled={document.readOnly} onChange={(event) => updateDocumentFormat(document.id, { lineEnding: event.target.value as LineEnding })}>
          <option value="lf">LF</option>
          <option value="crlf">CRLF</option>
          <option value="cr">CR</option>
        </select>
        <select
          className="status-format-select status-language-select"
          aria-label={t("syntaxLanguage")}
          title={languageTitle}
          value={document.languageMode}
          onChange={(event) => setDocumentLanguageMode(document.id, event.target.value as LanguageMode)}
        >
          <option value="auto">{t("syntaxLanguageAuto", { language: t(languageLabelKey(resolvedLanguage)) })}</option>
          {languageOptionIds.map((language) => <option key={language} value={language}>{t(languageLabelKey(language))}</option>)}
        </select>
      </div>
    </div>
  );
}

function EditorStartupPreview({ document, settings, onRequestEditorRuntime }: {
  document: DocumentRecord;
  settings: UserSettings;
  onRequestEditorRuntime: () => void;
}) {
  return (
    <div
      className={[
        "editor-startup-preview",
        settings.showLineNumbers ? "with-gutter" : "",
        settings.wordWrapByDefault ? "wrap" : "",
      ].filter(Boolean).join(" ")}
      style={{
        fontSize: settings.fontSize,
        lineHeight: settings.lineHeight,
        tabSize: settings.tabSize,
      }}
      aria-busy="true"
      onPointerDown={onRequestEditorRuntime}
    >
      {settings.showLineNumbers && <div className="editor-startup-gutter" aria-hidden="true" />}
      <pre>{document.content.slice(0, EDITOR_STARTUP_PREVIEW_LIMIT)}</pre>
    </div>
  );
}

function EditorPane({ pane, onCloseTab, onActivateTab, onTabPointerDown, onTabContextMenu, drag, editorRuntimeReady, onRequestEditorRuntime, revealTarget, onRevealHandled, fileDropTarget, cloudStatus, draftStatus }: {
  pane: PaneId;
  onCloseTab: (pane: PaneId, tabId: string) => void;
  onActivateTab: (pane: PaneId, tabId: string) => void;
  onTabPointerDown: (pane: PaneId, tabId: string, event: React.PointerEvent<HTMLElement>) => void;
  onTabContextMenu: (menu: TabContextMenuState) => void;
  drag: TabDragView | null;
  editorRuntimeReady: boolean;
  onRequestEditorRuntime: (pane: PaneId) => void;
  revealTarget: EditorRevealTarget | null;
  onRevealHandled: (id: string) => void;
  fileDropTarget?: boolean;
  cloudStatus?: CloudWorkspaceStatus;
  draftStatus: (document: DocumentRecord) => CloudDraftStatus | undefined;
}) {
  const { t } = useTranslation();
  const tabs = useAppStore((state) => state.tabs[pane]);
  const activeTabId = useAppStore((state) => state.activeTab[pane]);
  const documents = useAppStore((state) => state.documents);
  const settings = useAppStore((state) => state.settings);
  const search = useAppStore((state) => state.search);
  const applyChanges = useAppStore((state) => state.applyChanges);
  const setCursor = useAppStore((state) => state.setCursor);
  const setActivePane = useAppStore((state) => state.setActivePane);
  const undoDocument = useAppStore((state) => state.undoDocument);
  const redoDocument = useAppStore((state) => state.redoDocument);
  const completeUntitledLanguageDetection = useAppStore((state) => state.completeUntitledLanguageDetection);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const document = activeTab ? documents[activeTab.documentId] : undefined;
  useEffect(() => {
    if (
      !document
      || document.filePath
      || document.languageMode !== "auto"
      || document.autoLanguageDetectionComplete
    ) return;
    const timer = window.setTimeout(() => completeUntitledLanguageDetection(document.id), 1_000);
    return () => window.clearTimeout(timer);
  }, [completeUntitledLanguageDetection, document?.autoLanguageDetectionComplete, document?.content, document?.filePath, document?.id, document?.languageMode]);
  return (
    <section className={"editor-pane " + (fileDropTarget ? "file-drop-target" : "")} data-pane-drop={pane} onPointerDown={() => setActivePane(pane)}>
      <TabBar pane={pane} onClose={onCloseTab} onActivate={onActivateTab} onPointerDown={onTabPointerDown} onContextMenu={onTabContextMenu} drag={drag} draftStatus={draftStatus} />
      {document ? <div className="editor-region">
        {editorRuntimeReady ? <Suspense fallback={<EditorStartupPreview document={document} settings={settings} onRequestEditorRuntime={() => onRequestEditorRuntime(pane)} />}>
          <TextEditor
            pane={pane}
            document={document}
            settings={settings}
            searchState={search}
            onChange={(changes, origin) => applyChanges(document.id, changes, origin)}
            onCursor={(line, column, selected) => setCursor(pane, { line, column, selected })}
            onFocus={() => setActivePane(pane)}
            onUndo={() => undoDocument(document.id)}
            onRedo={() => redoDocument(document.id)}
            revealTarget={revealTarget?.documentId === document.id ? revealTarget : undefined}
            onRevealHandled={onRevealHandled}
          />
        </Suspense> : <EditorStartupPreview document={document} settings={settings} onRequestEditorRuntime={() => onRequestEditorRuntime(pane)} />}
      </div> : <div className="editor-empty"><span>{t("emptyPaneHint")}</span></div>}
      <StatusBar pane={pane} document={document} cloudStatus={cloudStatus} />
    </section>
  );
}

function TemplateModal({ templates, loading, issues, onClose, onSelect, onManage }: {
  templates: DocumentTemplate[];
  loading: boolean;
  issues: number;
  onClose: () => void;
  onSelect: (preset: DocumentTemplatePreset) => void;
  onManage: (templateId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = resolveLocale(i18n.language === "zh-CN" ? "zh-CN" : "en");
  const [selectedId, setSelectedId] = useState(() => templates[0]?.id ?? "");
  const [query, setQuery] = useState("");
  const [snapshot] = useState(() => new Date());
  const visibleTemplates = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase(locale);
    if (!needle) return templates;
    return templates.filter((template) => [
      templateDisplayName(template, locale, t),
      templateDescription(template, locale, t),
      templateSuggestedFileName(template, locale),
    ].some((value) => value?.toLocaleLowerCase(locale).includes(needle)));
  }, [locale, query, t, templates]);
  const selectedTemplate = visibleTemplates.find((template) => template.id === selectedId) ?? visibleTemplates[0];
  const preview = useMemo(
    () => selectedTemplate ? createDocumentTemplate(selectedTemplate, locale, snapshot) : undefined,
    [locale, selectedTemplate, snapshot],
  );

  useEffect(() => {
    if (!visibleTemplates.some((template) => template.id === selectedId)) setSelectedId(visibleTemplates[0]?.id ?? "");
  }, [selectedId, visibleTemplates]);

  const useSelectedTemplate = () => {
    if (preview) onSelect(preview);
  };

  return (
    <div className="modal-backdrop">
      <section className="confirm-modal template-modal" role="dialog" aria-modal="true" aria-labelledby="template-modal-title">
        <header className="template-modal-header">
          <div>
            <h2 id="template-modal-title">{t("newFromTemplate")}</h2>
            <p>{t("templateDialogDescription")}</p>
          </div>
          <IconButton label={t("close")} onClick={onClose}><X size={19} /></IconButton>
        </header>
        {loading && templates.length === 0 ? <p className="template-loading">{t("loadingTemplates")}</p> : <div className="template-browser">
          <div className="template-list-wrap">
            <label className="template-search"><MagnifyingGlass size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("searchTemplates")} aria-label={t("searchTemplates")} /></label>
            <div className="template-list" role="listbox" aria-label={t("templateList")}>
            {visibleTemplates.map((template) => {
              const selected = template.id === selectedTemplate?.id;
              return (
                <button
                  key={template.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`template-card ${selected ? "is-selected" : ""}`}
                  onClick={() => setSelectedId(template.id)}
                  onDoubleClick={() => onSelect(createDocumentTemplate(template, locale, snapshot))}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      onSelect(createDocumentTemplate(template, locale, snapshot));
                    }
                  }}
                >
                  <span className="template-card-icon"><FileText size={20} /></span>
                  <span className="template-card-copy">
                    <strong>{templateDisplayName(template, locale, t)}</strong>
                    <span>{templateDescription(template, locale, t)}</span>
                  </span>
                </button>
              );
            })}
            {!visibleTemplates.length && <p className="template-empty">{t("noTemplatesFound")}</p>}
            </div>
          </div>
          {preview ? <section className="template-preview" aria-label={t("templatePreview")}>
            <header>
              <strong>{t("templatePreview")}</strong>
              <small>{preview.fileName}</small>
            </header>
            <pre className="template-preview-content" tabIndex={0}>{preview.content}</pre>
          </section> : null}
        </div>}
        <footer className="template-modal-footer">
          <p className="template-privacy-note">{t("templatePrivacyNote")}{issues > 0 ? ` ${t("templateIssues", { count: issues })}` : ""}</p>
          <div className="modal-actions">
            <button type="button" className="button-secondary" disabled={!selectedTemplate} onClick={() => selectedTemplate && onManage(selectedTemplate.id)}>{t("manageTemplates")}</button>
            <button type="button" className="button-secondary" onClick={onClose}>{t("cancel")}</button>
            <button type="button" className="button-primary" disabled={!preview} onClick={useSelectedTemplate}>{t("useTemplate")}</button>
          </div>
        </footer>
      </section>
    </div>
  );
}

function RecoveryModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const addOpenedDocument = useAppStore((state) => state.addOpenedDocument);
  const [entries, setEntries] = useState<RecoveryEntry[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    void listRecoveries()
      .then(setEntries)
      .catch(() => setMessage(t("recoveryLoadFailed")));
  }, [t]);

  const toggleSelected = (entry: RecoveryEntry) => {
    setSelected((current) => {
      const next = new Set(current);
      const wasSelected = next.has(entry.id);
      entries
        .filter((candidate) => candidate.documentId === entry.documentId)
        .forEach((candidate) => next.delete(candidate.id));
      if (!wasSelected) next.add(entry.id);
      return next;
    });
  };

  const selectLatestForEveryDocument = () => {
    const documentIds = new Set<string>();
    const next = new Set<string>();
    entries.forEach((entry) => {
      if (entry.status === "ready" && !documentIds.has(entry.documentId)) {
        documentIds.add(entry.documentId);
        next.add(entry.id);
      }
    });
    setSelected(next);
  };

  const recover = async (ids: string[]) => {
    if (!ids.length || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await restoreRecoveries(ids);
      result.documents.forEach((document) => addOpenedDocument(document));
      if (result.failures.length) {
        setMessage(t("recoveryPartial", { restored: result.documents.length, failed: result.failures.length }));
        setSelected(new Set(result.failures.map((failure) => failure.id)));
      } else if (result.documents.length) {
        onClose();
      }
    } catch {
      setMessage(t("recoveryLoadFailed"));
    } finally {
      setBusy(false);
    }
  };

  const recoverableCount = new Set(entries.filter((entry) => entry.status === "ready").map((entry) => entry.documentId)).size;
  return (
    <div className="modal-backdrop">
      <section className="recovery-modal" role="dialog" aria-modal="true" aria-label={t("recoveryTitle")}>
        <header><h2>{t("recoveryTitle")}</h2><IconButton label={t("close")} onClick={onClose}><X size={19} /></IconButton></header>
        <div className="recovery-toolbar">
          <button type="button" className="button-secondary" disabled={!recoverableCount || busy} onClick={selectLatestForEveryDocument}>{t("selectLatestBackups")}</button>
          <span>{t("selectedBackups", { count: selected.size })}</span>
          <button type="button" className="button-primary" disabled={!selected.size || busy} onClick={() => void recover([...selected])}>{t("recoverSelected")}</button>
        </div>
        {message && <p className="recovery-message" role="status">{message}</p>}
        <div className="recovery-list">
          {entries.length === 0 && <p className="empty-copy">{t("recoveryEmpty")}</p>}
          {entries.map((entry) => (
            <article key={entry.id} className={entry.status === "corrupted" ? "corrupted" : ""}>
              <input
                type="checkbox"
                checked={selected.has(entry.id)}
                disabled={entry.status === "corrupted" || busy}
                aria-label={t("selectBackup", { name: entry.fileName })}
                onChange={() => toggleSelected(entry)}
              />
              <FileText size={22} />
              <div>
                <strong>{entry.status === "corrupted" ? t("damagedBackup") : entry.fileName}</strong>
                <span>{entry.status === "corrupted" ? t("damagedBackupDescription") : `${new Date(entry.createdAt).toLocaleString()} · ${t(`recoveryReason_${entry.reason}`)} · ${Math.max(1, Math.round(entry.size / 1024))} KB`}</span>
              </div>
              {entry.status === "ready" && <button type="button" className="button-secondary" disabled={busy} onClick={() => void recover([entry.id])}>{t("recover")}</button>}
              <button type="button" className="icon-button" disabled={busy} aria-label={t("delete")} onClick={() => {
                if (!window.confirm(t("deleteBackupConfirm"))) return;
                void deleteRecovery(entry.id).then(() => {
                  setEntries((current) => current.filter((item) => item.id !== entry.id));
                  setSelected((current) => { const next = new Set(current); next.delete(entry.id); return next; });
                });
              }}><X size={17} /></button>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}

function StartupRecoveryModal({ session, onRestore, onStartFresh }: {
  session: WorkspaceSession;
  onRestore: () => void;
  onStartFresh: () => void;
}) {
  const { t } = useTranslation();
  const dirtyDocuments = session.documents.filter((document) => document.dirty);
  return (
    <div className="modal-backdrop">
      <section className="confirm-modal startup-recovery-modal" role="alertdialog" aria-modal="true">
        <h2>{t("unexpectedExitTitle")}</h2>
        <p>{t("unexpectedExitBody", { count: session.documents.length, dirty: dirtyDocuments.length })}</p>
        {dirtyDocuments.length > 0 && (
          <div className="unsaved-file-list">
            {dirtyDocuments.slice(0, 6).map((document) => <span key={document.id}><FileText size={16} />{localizedDocumentName(document, t)}</span>)}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="button-secondary" onClick={onStartFresh}>{t("startFresh")}</button>
          <button type="button" className="button-primary" autoFocus onClick={onRestore}>{t("restoreWorkspace")}</button>
        </div>
      </section>
    </div>
  );
}

function CloseTabModal({ modal, onCancel, onDiscard, onSave }: {
  modal: Extract<ModalState, { type: "close-tab" }>;
  onCancel: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="modal-backdrop">
      <section className="confirm-modal" role="alertdialog" aria-modal="true">
        <h2>{t("unsavedTitle")}</h2>
        <p>{t("unsavedBody", { name: localizedDocumentName(modal.document, t) })}</p>
        <div className="modal-actions">
          <button type="button" className="button-secondary" onClick={onCancel}>{t("cancel")}</button>
          <button type="button" className="button-danger" onClick={onDiscard}>{t("discardAndClose")}</button>
          <button type="button" className="button-primary" onClick={onSave}>{t("saveAndClose")}</button>
        </div>
      </section>
    </div>
  );
}

function ExitModal({ documents, onCancel, onDiscard, onSave }: {
  documents: DocumentRecord[];
  onCancel: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="modal-backdrop">
      <section className="confirm-modal" role="alertdialog" aria-modal="true">
        <h2>{t("unsavedTitle")}</h2>
        <p>{t("unsavedExitBody", { count: documents.length })}</p>
        <div className="unsaved-file-list">{documents.map((document) => <span key={document.id}><FileText size={16} />{localizedDocumentName(document, t)}</span>)}</div>
        <div className="modal-actions">
          <button type="button" className="button-secondary" onClick={onCancel}>{t("cancel")}</button>
          <button type="button" className="button-danger" onClick={onDiscard}>{t("discardAndExit")}</button>
          <button type="button" className="button-primary" onClick={onSave}>{t("saveAndExit")}</button>
        </div>
      </section>
    </div>
  );
}

function BulkCloseModal({ documents, onCancel, onDiscard, onSave }: {
  documents: DocumentRecord[];
  onCancel: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="modal-backdrop">
      <section className="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="bulk-close-title">
        <h2 id="bulk-close-title">{t("bulkCloseTitle")}</h2>
        <p>{t("bulkCloseBody", { count: documents.length })}</p>
        <div className="unsaved-file-list">{documents.map((document) => <span key={document.id}><FileText size={16} />{localizedDocumentName(document, t)}</span>)}</div>
        <div className="modal-actions">
          <button type="button" className="button-secondary" onClick={onCancel}>{t("cancel")}</button>
          <button type="button" className="button-danger" onClick={onDiscard}>{t("discardAllAndClose")}</button>
          <button type="button" className="button-primary" onClick={onSave}>{t("saveAllAndClose")}</button>
        </div>
      </section>
    </div>
  );
}

function UpdateModal({ state, onClose, onInstall }: {
  state: UpdateDialogState;
  onClose: () => void;
  onInstall: () => void;
}) {
  const { t } = useTranslation();
  const busy = state.status === "preparing" || state.status === "downloading" || state.status === "installing";
  const statusText = state.status === "preparing"
    ? t("updatePreparing")
    : state.status === "downloading"
      ? t("updateDownloading", { progress: state.progress })
    : state.status === "installing"
      ? t("updateInstalling")
      : state.status === "error"
        ? t(state.error === "checkpoint" ? "updateCheckpointFailed" : "updateInstallFailed")
        : undefined;
  return (
    <div className="modal-backdrop update-modal-backdrop">
      <section className="confirm-modal update-modal" role="dialog" aria-modal="true" aria-labelledby="update-title">
        <div className="update-modal-heading">
          <span className="update-modal-icon"><ArrowsClockwise size={26} weight="bold" /></span>
          <div>
            <h2 id="update-title">{t("updateAvailableTitle", { version: state.update.version })}</h2>
            <p>{t("updateAvailableBody")}</p>
          </div>
        </div>
        <div className="update-release-notes">
          <strong>{t("updateNotes")}</strong>
          <p>{state.update.body?.trim() || t("updateNotesEmpty")}</p>
        </div>
        {busy && (
          <div className={`update-progress ${state.status === "preparing" ? "is-indeterminate" : ""}`} aria-live="polite">
            <div><span style={{ width: `${state.status === "preparing" ? 35 : state.status === "installing" ? 100 : state.progress}%` }} /></div>
            <p>{statusText}</p>
          </div>
        )}
        {state.status === "error" && <p className="update-error" role="alert">{statusText}</p>}
        <div className="modal-actions">
          <button type="button" className="button-secondary" disabled={busy} onClick={onClose}>{t("updateLater")}</button>
          <button type="button" className="button-primary" disabled={busy} onClick={onInstall}>
            {state.status === "error" ? t("tryAgain") : t("updateDownload")}
          </button>
        </div>
      </section>
    </div>
  );
}

function ConflictModal({
  modal,
  document,
  onLater,
  onSaveCopy,
  onReload,
  onRequestOverwrite,
  onCancelOverwrite,
  onConfirmOverwrite,
}: {
  modal: Extract<ModalState, { type: "conflict" }>;
  document: DocumentRecord;
  onLater: () => void;
  onSaveCopy: () => void;
  onReload: () => void;
  onRequestOverwrite: () => void;
  onCancelOverwrite: () => void;
  onConfirmOverwrite: () => void;
}) {
  const { t } = useTranslation();
  const busy = Boolean(modal.busy);
  if (modal.phase === "confirm-overwrite") {
    return (
      <div className="modal-backdrop">
        <section className="confirm-modal conflict-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="conflict-overwrite-title">
          <h2 id="conflict-overwrite-title">{t("conflictOverwriteTitle")}</h2>
          <p>{t("conflictOverwriteBody", { name: localizedDocumentName(document, t) })}</p>
          <div className="modal-actions">
            <button type="button" className="button-secondary" disabled={busy} onClick={onCancelOverwrite}>{t("cancel")}</button>
            <button type="button" className="button-danger" disabled={busy} onClick={onConfirmOverwrite}>{t("conflictOverwrite")}</button>
          </div>
        </section>
      </div>
    );
  }

  const message = modal.message ? t(`conflictMessage_${modal.message}`) : undefined;
  return (
    <div className="modal-backdrop">
      <section className="conflict-modal" role="dialog" aria-modal="true" aria-labelledby="conflict-title">
        <header>
          <div>
            <h2 id="conflict-title">{t("conflictTitle")}</h2>
            <p>{t("conflictBody", { name: localizedDocumentName(document, t) })}</p>
          </div>
        </header>
        {message && <p className="conflict-message" role="status">{message}</p>}
        <Suspense fallback={<div className="compare-loading" aria-busy="true">{t("loadingComparison")}</div>}>
          <ConflictCompareView
            localContent={document.content}
            diskContent={modal.disk.content}
            localLanguage={effectiveLanguage(document)}
            diskLanguage={effectiveLanguage(document)}
            localLabel={{ label: t("conflictLocalVersion") }}
            diskLabel={{ label: t("conflictDiskVersion") }}
            largeFileMessage={t("conflictLargeFile")}
            noDifferencesLabel={t("compareNoDifferences")}
            differencePositionLabel={(current, total) => t("compareDifferencePosition", { current, total })}
            previousDifferenceLabel={t("comparePreviousDifference")}
            nextDifferenceLabel={t("compareNextDifference")}
          />
        </Suspense>
        <div className="modal-actions conflict-actions">
          <button type="button" className="button-secondary" disabled={busy} onClick={onLater}>{t("conflictLater")}</button>
          <button type="button" className="button-secondary" disabled={busy} onClick={onSaveCopy}>{t("conflictSaveCopy")}</button>
          <button type="button" className="button-danger" disabled={busy} onClick={onReload}>{t("conflictReload")}</button>
          <button type="button" className="button-danger" disabled={busy || !modal.disk.fingerprint} onClick={onRequestOverwrite}>{t("conflictOverwrite")}</button>
        </div>
      </section>
    </div>
  );
}

function CompareModal({ modal, onClose }: { modal: Extract<ModalState, { type: "compare" }>; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="modal-backdrop">
      <section className="conflict-modal file-compare-modal" role="dialog" aria-modal="true" aria-labelledby="compare-title">
        <header>
          <div>
            <h2 id="compare-title">{t("compareTitle")}</h2>
            <p>{t("compareBody")}</p>
          </div>
        </header>
        <Suspense fallback={<div className="compare-loading" aria-busy="true">{t("loadingComparison")}</div>}>
          <ConflictCompareView
            localContent={modal.left.content}
            diskContent={modal.right.content}
            localLanguage={effectiveLanguage(modal.left)}
            diskLanguage={effectiveLanguage(modal.right)}
            localLabel={comparisonSide(modal.left, localizedDocumentName(modal.left, t), t("compareUnsavedDocument"))}
            diskLabel={comparisonSide(modal.right, localizedDocumentName(modal.right, t), t("compareUnsavedDocument"))}
            largeFileMessage={t("compareLargeFile")}
            noDifferencesLabel={t("compareNoDifferences")}
            differencePositionLabel={(current, total) => t("compareDifferencePosition", { current, total })}
            previousDifferenceLabel={t("comparePreviousDifference")}
            nextDifferenceLabel={t("compareNextDifference")}
          />
        </Suspense>
        <div className="modal-actions">
          <button type="button" className="button-primary" onClick={onClose}>{t("close")}</button>
        </div>
      </section>
    </div>
  );
}

function TabContextMenu({ menu, filePath, hasTabsToRight, hasOtherTabs, recent, showCloseSplit, onDismiss, onNew, onClose, onCloseOthers, onCloseRight, onMove, onCopyPath, onRevealInFolder, onCloseSplit, onReopen }: {
  menu: TabContextMenuState;
  filePath?: string;
  hasTabsToRight: boolean;
  hasOtherTabs: boolean;
  recent?: RecentlyClosedTab;
  showCloseSplit: boolean;
  onDismiss: () => void;
  onNew: () => void;
  onClose: () => void;
  onCloseOthers: () => void;
  onCloseRight: () => void;
  onMove: () => void;
  onCopyPath: () => void;
  onRevealInFolder: () => void;
  onCloseSplit: () => void;
  onReopen: () => void;
}) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const run = (action: () => void) => () => {
    onDismiss();
    action();
  };
  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onDismiss();
    };
    window.addEventListener("pointerdown", dismiss);
    return () => window.removeEventListener("pointerdown", dismiss);
  }, [onDismiss]);
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") { event.preventDefault(); onDismiss(); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || items.length === 0) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
        : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };
  const left = Math.max(8, Math.min(menu.x, window.innerWidth - 284));
  const top = Math.max(8, Math.min(menu.y, window.innerHeight - 410));
  return (
    <div ref={menuRef} className="tab-context-menu" role="menu" style={{ left, top }} onKeyDown={onKeyDown} onContextMenu={(event) => event.preventDefault()}>
      {!menu.tabId && <button type="button" role="menuitem" onClick={run(onNew)}><FilePlus size={17} /><span>{t("newTab")}</span></button>}
      {menu.tabId && <>
        <button type="button" role="menuitem" onClick={run(onClose)}><X size={17} /><span>{t("closeCurrentTab")}</span><kbd>Ctrl+W</kbd></button>
        <button type="button" role="menuitem" disabled={!hasOtherTabs} onClick={run(onCloseOthers)}><span className="menu-icon-text">×</span><span>{t("closeOtherTabs")}</span></button>
        <button type="button" role="menuitem" disabled={!hasTabsToRight} onClick={run(onCloseRight)}><ArrowRight size={17} /><span>{t("closeTabsToRight")}</span></button>
        <div className="menu-separator" role="separator" />
        <button type="button" role="menuitem" onClick={run(onMove)}>{menu.pane === "left" ? <ArrowRight size={17} /> : <ArrowLeft size={17} />}<span>{menu.pane === "left" ? t("moveTabRight") : t("moveTabLeft")}</span></button>
        <button type="button" role="menuitem" disabled={!filePath} onClick={run(onCopyPath)}><Copy size={17} /><span>{t("copyFilePath")}</span></button>
        <button type="button" role="menuitem" disabled={!filePath} onClick={run(onRevealInFolder)}><FolderOpen size={17} /><span>{t("revealInFolder")}</span></button>
      </>}
      {showCloseSplit && <button type="button" role="menuitem" onClick={run(onCloseSplit)}><Columns size={17} /><span>{t("closeSplitPane")}</span></button>}
      <div className="menu-separator" role="separator" />
      <button type="button" role="menuitem" disabled={!recent} onClick={run(onReopen)}><ArrowCounterClockwise size={17} /><span className="menu-label-stack"><span>{t("reopenClosedTab")}</span>{recent && <small>{recent.fileName}</small>}</span><kbd>Ctrl+Shift+T</kbd></button>
    </div>
  );
}

export function App() {
  const { t } = useTranslation();
  const documents = useAppStore((state) => state.documents);
  const tabs = useAppStore((state) => state.tabs);
  const activeTab = useAppStore((state) => state.activeTab);
  const activePane = useAppStore((state) => state.activePane);
  const split = useAppStore((state) => state.split);
  const splitRatio = useAppStore((state) => state.splitRatio);
  const recentlyClosedTabs = useAppStore((state) => state.recentlyClosedTabs);
  const search = useAppStore((state) => state.search);
  const settings = useAppStore((state) => state.settings);
  const histories = useAppStore((state) => state.histories);
  const createDocument = useAppStore((state) => state.createDocument);
  const addOpenedDocument = useAppStore((state) => state.addOpenedDocument);
  const closeTabs = useAppStore((state) => state.closeTabs);
  const moveTab = useAppStore((state) => state.moveTab);
  const setActiveTab = useAppStore((state) => state.setActiveTab);
  const toggleSplit = useAppStore((state) => state.toggleSplit);
  const setSplitRatio = useAppStore((state) => state.setSplitRatio);
  const loadRecentlyClosedTabsIntoStore = useAppStore((state) => state.loadRecentlyClosedTabs);
  const rememberClosedTab = useAppStore((state) => state.rememberClosedTab);
  const removeRecentlyClosedTab = useAppStore((state) => state.removeRecentlyClosedTab);
  const undoDocument = useAppStore((state) => state.undoDocument);
  const redoDocument = useAppStore((state) => state.redoDocument);
  const markSaved = useAppStore((state) => state.markSaved);
  const replaceDocumentFromDisk = useAppStore((state) => state.replaceDocumentFromDisk);
  const refreshDocumentDiskState = useAppStore((state) => state.refreshDocumentDiskState);
  const setSearch = useAppStore((state) => state.setSearch);
  const updateSettings = useAppStore((state) => state.updateSettings);
  const loadSettingsIntoStore = useAppStore((state) => state.loadSettings);
  const restoreSessionIntoStore = useAppStore((state) => state.restoreSession);
  const updateDocumentFlags = useAppStore((state) => state.updateDocumentFlags);
  const [modal, setModal] = useState<ModalState>(() => new URLSearchParams(window.location.search).get("state") === "settings" ? { type: "settings", snapshot: settings } : { type: "none" });
  const [toast, setToast] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [appVersion, setAppVersion] = useState("0.1.0");
  const [checkingForUpdates, setCheckingForUpdates] = useState(false);
  const [updateCheckStatus, setUpdateCheckStatus] = useState<"idle" | "latest" | "failed">("idle");
  const [updateDialog, setUpdateDialog] = useState<UpdateDialogState | null>(null);
  const [recentFiles, setRecentFiles] = useState<string[]>([]);
  const [recentFileMissing, setRecentFileMissing] = useState<Record<string, boolean>>({});
  const [hydrated, setHydrated] = useState(false);
  const [cloudRoot, setCloudRoot] = useState<string>();
  const { status: cloudStatus, flushRef: flushCloudWorkspace, draftStatus } = useCloudWorkspace(cloudRoot, hydrated);
  const visibleCloudStatus = cloudRoot && hydrated ? cloudStatus : undefined;
  const [directoryChecks, setDirectoryChecks] = useState<Record<DirectoryField, DirectoryCheck>>(emptyDirectoryChecks);
  const [settingsApplying, setSettingsApplying] = useState(false);
  const [templateCatalog, setTemplateCatalog] = useState<DocumentTemplateCatalog>(() => ({ templates: structuredClone(builtInDocumentTemplates), issues: [] }));
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [templatesError, setTemplatesError] = useState("");
  const [tabDrag, setTabDrag] = useState<TabDragView | null>(null);
  const [tabContextMenu, setTabContextMenu] = useState<TabContextMenuState | null>(null);
  const [resizingSplit, setResizingSplit] = useState(false);
  const [autoSaveFailures, setAutoSaveFailures] = useState<Record<string, number>>({});
  const [sessionSaveFailed, setSessionSaveFailed] = useState(false);
  const [windowClosing, setWindowClosing] = useState(false);
  const [fileWatchListenerReady, setFileWatchListenerReady] = useState(false);
  const [contextMenuStatus, setContextMenuStatus] = useState<ContextMenuStatus>({ supported: false, enabled: false });
  const [contextMenuBusy, setContextMenuBusy] = useState(false);
  const [editorRuntimeReady, setEditorRuntimeReady] = useState(false);
  const [openedSearchResult, setOpenedSearchResult] = useState<OpenedDocumentSearchResult & { searching: boolean }>({ valid: true, total: 0, documentCount: 0, truncated: false, groups: [], searching: false });
  const [revealTarget, setRevealTarget] = useState<EditorRevealTarget | null>(null);
  const [fileDropPane, setFileDropPane] = useState<PaneId | null>(null);
  const [printJob, setPrintJob] = useState<{ title: string; content: string } | null>(null);
  const backupTimers = useRef<Record<string, { revision: number; timer: number }>>({});
  const backedUpRevisions = useRef<Record<string, number>>({});
  const backupFailureNotified = useRef(false);
  const backupMounted = useRef(true);
  const idleSaveTimers = useRef<Record<string, { revision: number; timer: number }>>({});
  const saveInFlight = useRef(new Map<string, Promise<boolean>>());
  const diskCheckInFlight = useRef(new Set<string>());
  const pendingDiskChecks = useRef(new Set<string>());
  const diskCheckRunner = useRef<(documentId: string) => void>(() => undefined);
  const conflictReadInFlight = useRef(new Set<string>());
  const failedAutoSaveRevisions = useRef<Record<string, number>>({});
  const previousActiveDocuments = useRef<Record<PaneId, string | undefined>>({ left: undefined, right: undefined });
  const previousAutoSaveMode = useRef(settings.autoSaveMode);
  const directoryCheckTokens = useRef<Record<DirectoryField, number>>({ defaultSaveFolder: 0, cloudSyncFolder: 0 });
  const closingRef = useRef(false);
  const closeRequestInFlight = useRef(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{ tabId: string; sourcePane: PaneId; pointerId: number; x: number; y: number } | null>(null);
  const dragViewRef = useRef<TabDragView | null>(null);
  const suppressTabClickRef = useRef<{ tabId: string; until: number } | null>(null);
  const splitResizePointerRef = useRef<number | null>(null);
  const updateCheckInFlight = useRef(false);
  const pendingOpenRequestInFlight = useRef(false);
  const pendingOpenRequestAgain = useRef(false);
  const settingsMetadataRequested = useRef(false);

  const refreshTemplates = useCallback(async () => {
    setTemplatesLoading(true);
    try {
      const catalog = await loadDocumentTemplates(builtInDocumentTemplates);
      setTemplateCatalog(catalog);
      setTemplatesError("");
      return catalog;
    } catch {
      setTemplatesError(t("templatesLoadFailed"));
      return undefined;
    } finally {
      setTemplatesLoading(false);
    }
  }, [t]);

  useEffect(() => {
    document.getElementById("startup-titlebar")?.remove();
  }, []);

  useEffect(() => {
    if (modal.type === "templates" || modal.type === "settings") void refreshTemplates();
  }, [modal.type, refreshTemplates]);

  const requestEditorRuntime = useCallback((pane?: PaneId) => {
    void loadTextEditor().then(() => {
      setEditorRuntimeReady(true);
      if (pane) window.setTimeout(() => focusEditor(pane), 0);
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    requestEditorRuntime();
  }, [requestEditorRuntime]);

  const activeDocumentId = tabs[activePane].find((tab) => tab.id === activeTab[activePane])?.documentId;
  const activeDocument = activeDocumentId ? documents[activeDocumentId] : undefined;
  const conflictDocument = modal.type === "conflict" ? documents[modal.documentId] : undefined;
  const paneActiveDocumentIds: Record<PaneId, string | undefined> = {
    left: tabs.left.find((tab) => tab.id === activeTab.left)?.documentId,
    right: tabs.right.find((tab) => tab.id === activeTab.right)?.documentId,
  };
  const leftComparisonDocument = paneActiveDocumentIds.left ? documents[paneActiveDocumentIds.left] : undefined;
  const rightComparisonDocument = paneActiveDocumentIds.right ? documents[paneActiveDocumentIds.right] : undefined;
  const canCompareSplitPanes = split && Boolean(leftComparisonDocument && rightComparisonDocument);
  const searchResult = useMemo(
    () => !search.open || !search.query
      ? { valid: true, matches: [] }
      : findSearchMatches(activeDocument?.content ?? "", search),
    [activeDocument?.content, search.open, search.query, search.replacement, search.caseSensitive, search.wholeWord, search.regexp],
  );
  const matches = searchResult.matches;
  useEffect(() => {
    if (!search.open || search.scope !== "opened" || search.replaceOpen || !search.query) {
      setOpenedSearchResult({ valid: true, total: 0, documentCount: 0, truncated: false, groups: [], searching: false });
      return;
    }
    setOpenedSearchResult((current) => ({ ...current, searching: true }));
    const timer = window.setTimeout(() => {
      setOpenedSearchResult({ ...searchOpenedDocuments(documents, tabs, search), searching: false });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [documents, search, tabs]);

  const selectOpenedSearchMatch = useCallback((documentId: string, match: { from: number; to: number }) => {
    const targetPane = tabs[activePane].some((tab) => tab.documentId === documentId)
      ? activePane
      : (activePane === "left" ? "right" : "left");
    const targetTab = tabs[targetPane].find((tab) => tab.documentId === documentId);
    if (!targetTab) return;
    setRevealTarget({ id: `${documentId}-${match.from}-${match.to}-${Date.now()}`, documentId, from: match.from, to: match.to });
    setActiveTab(targetPane, targetTab.id);
    requestEditorRuntime(targetPane);
  }, [activePane, requestEditorRuntime, setActiveTab, tabs]);
  const history = activeDocument ? histories[activeDocument.id] : undefined;
  const watchedFilePaths = useMemo(() => {
    const unique = new Map<string, string>();
    Object.values(documents).forEach((document) => {
      if (document.filePath) unique.set(normalizedWindowsPath(document.filePath), document.filePath);
    });
    return [...unique.values()].sort((left, right) => normalizedWindowsPath(left).localeCompare(normalizedWindowsPath(right)));
  }, [documents]);
  const watchedFileSignature = watchedFilePaths.map(normalizedWindowsPath).join("\0");

  const flash = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 2200);
  }, []);

  const openSearch = useCallback((replaceOpen = false) => {
    setSearch({ open: true, replaceOpen, ...(replaceOpen ? { scope: "document" as const } : {}) });
    window.requestAnimationFrame(() => {
      const input = document.querySelector<HTMLInputElement>(".search-query-input");
      input?.focus();
      input?.select();
    });
  }, [setSearch]);

  const requestUpdateCheck = useCallback(async () => {
    if (updateCheckInFlight.current) return;
    updateCheckInFlight.current = true;
    setCheckingForUpdates(true);
    setUpdateCheckStatus("idle");
    try {
      const result = await checkForUpdates();
      if (result.available) {
        setUpdateDialog({ update: result, status: "ready", progress: 0 });
      } else {
        setUpdateCheckStatus(result.error ? "failed" : "latest");
      }
    } finally {
      updateCheckInFlight.current = false;
      setCheckingForUpdates(false);
    }
  }, [flash, t]);

  const installAvailableUpdate = useCallback(async () => {
    if (!updateDialog || updateDialog.status === "preparing" || updateDialog.status === "downloading" || updateDialog.status === "installing") return;
    const update = updateDialog.update;
    setUpdateDialog({ update, status: "preparing", progress: 0 });
    try {
      await persistSession(createWorkspaceSession(useAppStore.getState()));
      setSessionSaveFailed(false);
    } catch {
      setSessionSaveFailed(true);
      setUpdateDialog({ update, status: "error", progress: 0, error: "checkpoint" });
      return;
    }
    setUpdateDialog({ update, status: "downloading", progress: 0 });
    try {
      await update.install((progress: UpdateInstallProgress) => {
        if (progress.phase === "installing") {
          setUpdateDialog({ update, status: "installing", progress: 100 });
          return;
        }
        const percent = progress.total
          ? Math.min(99, Math.round((progress.downloaded / progress.total) * 100))
          : 0;
        setUpdateDialog({ update, status: "downloading", progress: percent });
      });
    } catch {
      setUpdateDialog({ update, status: "error", progress: 0, error: "install" });
    }
  }, [updateDialog]);

  const refreshRecentFileStatus = useCallback(async (paths: string[]) => {
    const results = await Promise.all(paths.map(async (path) => {
      try {
        const metadata = await inspectFileMetadata(path);
        return [path, metadata?.exists === false] as const;
      } catch {
        return [path, false] as const;
      }
    }));
    setRecentFileMissing((current) => {
      const next: Record<string, boolean> = {};
      const currentPaths = new Set(paths);
      Object.entries(current).forEach(([path, missing]) => {
        if (currentPaths.has(path)) next[path] = missing;
      });
      results.forEach(([path, missing]) => { next[path] = missing; });
      return next;
    });
  }, []);

  useEffect(() => {
    if (!printJob) return;
    const previousTitle = document.title;
    document.title = printJob.title;
    const finish = () => { document.title = previousTitle; setPrintJob(null); };
    const onAfterPrint = () => finish();
    window.addEventListener("afterprint", onAfterPrint, { once: true });
    const frame = window.requestAnimationFrame(() => {
      try { window.print(); } catch { finish(); flash(t("printFailed")); }
    });
    return () => { window.cancelAnimationFrame(frame); window.removeEventListener("afterprint", onAfterPrint); };
  }, [flash, printJob, t]);

  const rememberRecent = useCallback((paths: string[]) => {
    setRecentFiles((current) => {
      const next = [...paths, ...current].filter((path, index, all) => path && all.indexOf(path) === index).slice(0, settings.recentFileLimit);
      void persistRecentFiles(next);
      return next;
    });
    setRecentFileMissing((current) => {
      const next = { ...current };
      paths.forEach((path) => { next[path] = false; });
      return next;
    });
  }, [settings.recentFileLimit]);

  const removeRecent = useCallback((path: string) => {
    setRecentFiles((current) => {
      const next = current.filter((item) => item !== path);
      void persistRecentFiles(next);
      return next;
    });
    setRecentFileMissing((current) => {
      if (!(path in current)) return current;
      const next = { ...current };
      delete next[path];
      return next;
    });
  }, []);

  const changeContextMenu = useCallback(async (enabled: boolean) => {
    setContextMenuBusy(true);
    try {
      setContextMenuStatus(await setContextMenuEnabled(enabled));
    } catch {
      flash(t("contextMenuFailed"));
    } finally {
      setContextMenuBusy(false);
    }
  }, [flash, t]);

  const clearRecent = useCallback(() => {
    setRecentFiles((current) => {
      if (current.length === 0) return current;
      void persistRecentFiles([]);
      return [];
    });
    setRecentFileMissing({});
    flash(t("recentFilesCleared"));
  }, []);

  const closeTargetsNow = useCallback((targets: TabCloseTarget[]) => {
    const state = useAppStore.getState();
    targets.forEach(({ pane, tabId }) => {
      const tab = state.tabs[pane].find((candidate) => candidate.id === tabId);
      const document = tab ? state.documents[tab.documentId] : undefined;
      if (document?.filePath) {
        rememberClosedTab({ path: document.filePath, fileName: document.fileName, closedAt: Date.now() });
      }
    });
    closeTabs(targets);
  }, [closeTabs, rememberClosedTab]);

  const validateSettingsDirectory = useCallback(async (field: DirectoryField, path?: string) => {
    const token = ++directoryCheckTokens.current[field];
    if (!path) {
      setDirectoryChecks((current) => ({ ...current, [field]: { status: "idle" } }));
      return true;
    }
    setDirectoryChecks((current) => ({ ...current, [field]: { status: "checking" } }));
    let result: DirectoryValidationResult;
    try {
      result = await validateDirectory(path);
    } catch {
      result = {
        valid: false,
        exists: false,
        isDirectory: false,
        readable: false,
        writable: false,
        availableBytes: 0,
        errorCode: "unavailable",
      };
    }
    if (directoryCheckTokens.current[field] === token) {
      setDirectoryChecks((current) => ({
        ...current,
        [field]: { status: result.valid ? "valid" : "invalid", result },
      }));
    }
    return result.valid;
  }, []);

  const openConflictModal = useCallback(async (documentId: string) => {
    if (conflictReadInFlight.current.has(documentId)) return;
    const snapshot = useAppStore.getState().documents[documentId];
    if (!snapshot?.filePath) return;
    const { filePath } = snapshot;
    conflictReadInFlight.current.add(documentId);
    try {
      const disk = await openDocumentPath(filePath);
      const current = useAppStore.getState().documents[documentId];
      if (!current || current.filePath !== filePath) return;
      updateDocumentFlags(documentId, { externalModified: true, missing: false });
      setModal({ type: "conflict", documentId, revision: current.revision, disk, phase: "compare" });
    } catch {
      updateDocumentFlags(documentId, { missing: true });
      flash(t("openFailed"));
    } finally {
      conflictReadInFlight.current.delete(documentId);
    }
  }, [flash, t, updateDocumentFlags]);

  const saveDocumentById = useCallback(function saveById(documentId: string, intent: SaveIntent = {}): Promise<boolean> {
    const existing = saveInFlight.current.get(documentId);
    if (existing) {
      if (intent.automatic) return existing;
      return existing.then((saved) => {
        const current = useAppStore.getState().documents[documentId];
        if (!current) return false;
        return current.dirty || intent.forceSaveAs ? saveById(documentId, intent) : saved;
      });
    }
    const task = (async () => {
      const snapshot = useAppStore.getState().documents[documentId];
      if (!snapshot) return false;
      if (intent.automatic) {
        if (!isAutoSaveEligible(snapshot)) return false;
        if (!intent.bypassFailure && isAutoSaveRevisionSuppressed(snapshot, failedAutoSaveRevisions.current[documentId])) return false;
      }

      try {
        let defaultSaveFolder: string | undefined;
        if (!snapshot.filePath) {
          const resolution = await resolveInitialSaveFolder(
            useAppStore.getState().settings,
            encodedByteLength(snapshot),
            validateDirectory,
          );
          defaultSaveFolder = resolution.path;
          if (resolution.fallbackFrom) {
            flash(t(resolution.fallbackFrom === "cloud" ? "cloudFolderFallback" : "defaultFolderFallback"));
          }
        }
        const result = await saveDocument(snapshot, {
          forceSaveAs: intent.forceSaveAs,
          defaultSaveFolder,
        });
        if (!result) return false;
        markSaved(snapshot.id, result.path, snapshot.revision, result.fingerprint);
        if (intent.forceSaveAs) updateDocumentFlags(snapshot.id, { readOnly: false, missing: false });
        if (!intent.automatic || !snapshot.filePath) rememberRecent([result.path]);
        delete failedAutoSaveRevisions.current[snapshot.id];
        setAutoSaveFailures((current) => {
          if (!(snapshot.id in current)) return current;
          const next = { ...current };
          delete next[snapshot.id];
          return next;
        });
        const fullySaved = !useAppStore.getState().documents[documentId]?.dirty;
        if (fullySaved && (intent.notifySuccess ?? !intent.automatic)) flash(t("saved"));
        return fullySaved;
      } catch (error) {
        if (appErrorCode(error) === "external_conflict") {
          updateDocumentFlags(snapshot.id, { externalModified: true });
          if (!intent.automatic) void openConflictModal(snapshot.id);
          return false;
        }
        if (intent.automatic) {
          failedAutoSaveRevisions.current[snapshot.id] = snapshot.revision;
          setAutoSaveFailures((current) => ({ ...current, [snapshot.id]: snapshot.revision }));
        } else {
          const code = appErrorCode(error);
          flash(code ? t("saveFailedWithCode", { code }) : t("saveFailed"));
        }
        return false;
      }
    })();
    saveInFlight.current.set(documentId, task);
    void task.finally(() => {
      if (saveInFlight.current.get(documentId) === task) saveInFlight.current.delete(documentId);
    });
    return task;
  }, [flash, markSaved, openConflictModal, rememberRecent, t, updateDocumentFlags]);

  const openFiles = useCallback(async () => {
    try {
      const opened = await chooseAndOpenDocuments();
      opened.forEach((document) => addOpenedDocument(document, activePane));
      if (opened.length) {
        rememberRecent(opened.map((document) => document.path));
        flash(t("opened"));
      }
    } catch {
      flash(t("openFailed"));
    }
  }, [activePane, addOpenedDocument, flash, rememberRecent, t]);

  const openComparison = useCallback(() => {
    const state = useAppStore.getState();
    if (!state.split) return;
    const leftDocumentId = state.tabs.left.find((tab) => tab.id === state.activeTab.left)?.documentId;
    const rightDocumentId = state.tabs.right.find((tab) => tab.id === state.activeTab.right)?.documentId;
    const leftDocument = leftDocumentId ? state.documents[leftDocumentId] : undefined;
    const rightDocument = rightDocumentId ? state.documents[rightDocumentId] : undefined;
    if (!leftDocument || !rightDocument) return;
    setModal({ type: "compare", left: comparisonSnapshot(leftDocument), right: comparisonSnapshot(rightDocument) });
  }, []);

  const openRecent = useCallback(async (path: string) => {
    try {
      const metadata = await inspectFileMetadata(path);
      if (metadata && !metadata.exists) {
        setRecentFileMissing((current) => ({ ...current, [path]: true }));
        flash(t("recentFileMissing"));
        return;
      }
      if (metadata) setRecentFileMissing((current) => ({ ...current, [path]: false }));
    } catch {
      // Opening the file below provides the actionable error when metadata cannot be read.
    }
    try {
      const opened = await openDocumentPath(path);
      addOpenedDocument(opened, activePane);
      rememberRecent([opened.path]);
      flash(t("opened"));
    } catch {
      try {
        const metadata = await inspectFileMetadata(path);
        if (metadata && !metadata.exists) {
          setRecentFileMissing((current) => ({ ...current, [path]: true }));
          flash(t("recentFileMissing"));
          return;
        }
      } catch {
        // Keep the existing recent entry when the reason for the failure is unknown.
      }
      flash(t("openFailed"));
    }
  }, [activePane, addOpenedDocument, flash, rememberRecent, t]);

  const openDroppedFiles = useCallback(async (paths: string[], pane: PaneId) => {
    const results = await Promise.all(paths.map((path) => openDocumentPath(path).catch(() => null)));
    const opened = results.filter((document): document is OpenedDocument => Boolean(document));
    opened.forEach((document) => addOpenedDocument(document, pane));
    if (opened.length) rememberRecent(opened.map((document) => document.path));
    if (opened.length !== paths.length) flash(t("fileDropFailed"));
  }, [addOpenedDocument, flash, rememberRecent, t]);

  useEffect(() => {
    let disposed = false;
    let unlisten: () => void = () => undefined;
    void listenForFileDrop((event) => {
      if (event.type === "leave") { setFileDropPane(null); return; }
      const target = event.x === undefined || event.y === undefined
        ? useAppStore.getState().activePane
        : (document.elementFromPoint(event.x, event.y)?.closest<HTMLElement>("[data-pane-drop]")?.dataset.paneDrop as PaneId | undefined) ?? useAppStore.getState().activePane;
      setFileDropPane(target);
      if (event.type === "drop") {
        setFileDropPane(null);
        if (event.paths.length) void openDroppedFiles(event.paths, target);
      }
    }).then((dispose) => { if (disposed) dispose(); else unlisten = dispose; });
    return () => { disposed = true; unlisten(); };
  }, [openDroppedFiles]);

  const applyQuickSettings = useCallback((patch: Partial<UserSettings>) => {
    updateSettings(patch);
    const next = useAppStore.getState().settings;
    void persistSettings(next).catch(() => flash(t("settingsSaveFailed")));
  }, [flash, t, updateSettings]);

  const runTextCleanup = useCallback((action: TextCleanupAction) => {
    if (!activeDocument || activeDocument.readOnly) return;
    requestEditorRuntime(activePane);
    void loadTextEditor().then((module) => window.setTimeout(() => module.cleanupTextInPane(activePane, action, i18n.resolvedLanguage ?? i18n.language), 0));
  }, [activeDocument, activePane, requestEditorRuntime]);

  const beginPrint = useCallback(() => {
    if (!activeDocument) return;
    setPrintJob({ title: localizedDocumentName(activeDocument, t), content: activeDocument.content });
  }, [activeDocument, t]);

  const consumePendingOpenPaths = useCallback(async () => {
    if (!hydrated) return;
    if (pendingOpenRequestInFlight.current) {
      pendingOpenRequestAgain.current = true;
      return;
    }
    pendingOpenRequestInFlight.current = true;
    try {
      do {
        pendingOpenRequestAgain.current = false;
        const paths = await takePendingOpenPaths();
        const opened = (await Promise.all(paths.map((path) => openDocumentPath(path).catch(() => null))))
          .filter((document): document is OpenedDocument => Boolean(document));
        opened.forEach((document) => addOpenedDocument(document, useAppStore.getState().activePane));
        if (opened.length) {
          rememberRecent(opened.map((document) => document.path));
          flash(t("opened"));
        }
      } while (pendingOpenRequestAgain.current);
    } finally {
      pendingOpenRequestInFlight.current = false;
    }
  }, [addOpenedDocument, flash, hydrated, rememberRecent, t]);

  useEffect(() => {
    if (hydrated) void consumePendingOpenPaths();
  }, [consumePendingOpenPaths, hydrated]);

  useEffect(() => {
    let disposed = false;
    let unlisten: () => void = () => undefined;
    void listenForPendingOpenFiles(() => { void consumePendingOpenPaths(); })
      .then((dispose) => { if (disposed) dispose(); else unlisten = dispose; });
    return () => { disposed = true; unlisten(); };
  }, [consumePendingOpenPaths]);

  const reopenClosedTab = useCallback(async () => {
    const entry = useAppStore.getState().recentlyClosedTabs[0];
    if (!entry) return;
    try {
      const opened = await openDocumentPath(entry.path);
      addOpenedDocument(opened, useAppStore.getState().activePane);
      removeRecentlyClosedTab(entry.path);
      rememberRecent([opened.path]);
      flash(t("tabReopened"));
    } catch {
      flash(t("reopenClosedFailed"));
    }
  }, [addOpenedDocument, flash, rememberRecent, removeRecentlyClosedTab, t]);

  const saveActive = useCallback((forceSaveAs = false) => (
    activeDocument ? saveDocumentById(activeDocument.id, { forceSaveAs }) : Promise.resolve(false)
  ), [activeDocument, saveDocumentById]);

  const refreshConflictWithLatestDisk = useCallback(async (
    conflict: Extract<ModalState, { type: "conflict" }>,
    message: Extract<ModalState, { type: "conflict" }> ["message"] = "disk-changed",
  ) => {
    const document = useAppStore.getState().documents[conflict.documentId];
    if (!document?.filePath) return;
    try {
      const disk = await openDocumentPath(document.filePath);
      const current = useAppStore.getState().documents[conflict.documentId];
      if (!current || current.filePath !== document.filePath) return;
      setModal({ type: "conflict", documentId: current.id, revision: current.revision, disk, phase: "compare", message });
    } catch {
      updateDocumentFlags(conflict.documentId, { missing: true });
      setModal((current) => current.type === "conflict" && current.documentId === conflict.documentId
        ? { ...current, busy: undefined, message: "action-failed" }
        : current);
    }
  }, [updateDocumentFlags]);

  const handleConflictSaveCopy = useCallback(async () => {
    if (modal.type !== "conflict") return;
    const conflict = modal;
    const document = useAppStore.getState().documents[conflict.documentId];
    if (!document?.filePath || document.revision !== conflict.revision) return void refreshConflictWithLatestDisk(conflict);
    setModal({ ...conflict, busy: "save-copy" });
    try {
      const result = await saveDocument(document, { forceSaveAs: true, requireDifferentPath: document.filePath });
      if (!result) {
        setModal((current) => current.type === "conflict" && current.documentId === conflict.documentId
          ? { ...current, busy: undefined }
          : current);
        return;
      }
      markSaved(document.id, result.path, document.revision, result.fingerprint);
      updateDocumentFlags(document.id, { externalModified: false, missing: false, readOnly: false });
      rememberRecent([result.path]);
      flash(t("saved"));
      setModal({ type: "none" });
    } catch (error) {
      setModal((current) => current.type === "conflict" && current.documentId === conflict.documentId
        ? { ...current, busy: undefined, message: appErrorCode(error) === "same_file_path" ? "same-path" : "action-failed" }
        : current);
    }
  }, [flash, markSaved, modal, refreshConflictWithLatestDisk, rememberRecent, t, updateDocumentFlags]);

  const handleConflictReload = useCallback(async () => {
    if (modal.type !== "conflict") return;
    const conflict = modal;
    const document = useAppStore.getState().documents[conflict.documentId];
    if (!document?.filePath || document.revision !== conflict.revision) return void refreshConflictWithLatestDisk(conflict);
    setModal({ ...conflict, busy: "reload" });
    try {
      const latest = await openDocumentPath(document.filePath);
      if (!sameFingerprint(latest.fingerprint, conflict.disk.fingerprint)) return void refreshConflictWithLatestDisk(conflict);
      await writeSafetyRecovery(recoverySnapshot(document), useAppStore.getState().settings, "conflict-local");
      if (!replaceDocumentFromDisk(document.id, latest, document.revision)) return void refreshConflictWithLatestDisk(conflict);
      flash(t("fileReloaded"));
      setModal({ type: "none" });
    } catch {
      setModal((current) => current.type === "conflict" && current.documentId === conflict.documentId
        ? { ...current, busy: undefined, message: "backup-failed" }
        : current);
    }
  }, [flash, modal, refreshConflictWithLatestDisk, replaceDocumentFromDisk, t]);

  const handleConflictOverwrite = useCallback(async () => {
    if (modal.type !== "conflict") return;
    const conflict = modal;
    const document = useAppStore.getState().documents[conflict.documentId];
    if (!document?.filePath || document.revision !== conflict.revision) return void refreshConflictWithLatestDisk(conflict);
    setModal({ ...conflict, busy: "overwrite" });
    try {
      const latest = await openDocumentPath(document.filePath);
      if (!sameFingerprint(latest.fingerprint, conflict.disk.fingerprint)) return void refreshConflictWithLatestDisk(conflict);
      await writeSafetyRecovery({
        documentId: document.id,
        fileName: latest.name,
        originalPath: latest.path,
        content: latest.content,
        encoding: latest.encoding,
        lineEnding: latest.lineEnding,
      }, useAppStore.getState().settings, "conflict-disk");
      const result = await saveDocument(document, { acceptedExternalFingerprint: latest.fingerprint ?? undefined });
      if (!result) throw new Error("save-cancelled");
      markSaved(document.id, result.path, document.revision, result.fingerprint);
      updateDocumentFlags(document.id, { externalModified: false, missing: false });
      flash(t("saved"));
      setModal({ type: "none" });
    } catch (error) {
      if (appErrorCode(error) === "external_conflict") return void refreshConflictWithLatestDisk(conflict);
      setModal((current) => current.type === "conflict" && current.documentId === conflict.documentId
        ? { ...current, busy: undefined, message: "backup-failed" }
        : current);
    }
  }, [flash, markSaved, modal, refreshConflictWithLatestDisk, t, updateDocumentFlags]);

  const checkDocumentOnDisk = useCallback((documentId: string) => {
    const saveTask = saveInFlight.current.get(documentId);
    if (saveTask) {
      if (!pendingDiskChecks.current.has(documentId)) {
        pendingDiskChecks.current.add(documentId);
        void saveTask.finally(() => {
          if (pendingDiskChecks.current.delete(documentId)) diskCheckRunner.current(documentId);
        });
      }
      return;
    }
    if (diskCheckInFlight.current.has(documentId)) {
      pendingDiskChecks.current.add(documentId);
      return;
    }
    const snapshot = useAppStore.getState().documents[documentId];
    if (!snapshot?.filePath || !snapshot.fingerprint) return;
    const filePath = snapshot.filePath;
    diskCheckInFlight.current.add(documentId);
    void openDocumentPath(filePath).then((disk) => {
      const current = useAppStore.getState().documents[documentId];
      if (!current || current.filePath !== filePath || !disk.fingerprint) return;
      if (disk.fingerprint.hash === current.fingerprint?.hash) {
        refreshDocumentDiskState(documentId, filePath, disk.fingerprint, disk.readOnly);
        return;
      }
      if (current.dirty || current.revision !== snapshot.revision) {
        updateDocumentFlags(documentId, { externalModified: true, missing: false, readOnly: disk.readOnly });
        return;
      }
      if (replaceDocumentFromDisk(documentId, disk, snapshot.revision)) flash(t("fileReloaded"));
    }).catch(() => updateDocumentFlags(documentId, { missing: true })).finally(() => {
      diskCheckInFlight.current.delete(documentId);
      if (pendingDiskChecks.current.delete(documentId)) diskCheckRunner.current(documentId);
    });
  }, [flash, refreshDocumentDiskState, replaceDocumentFromDisk, t, updateDocumentFlags]);
  diskCheckRunner.current = checkDocumentOnDisk;

  const checkDocumentMetadata = useCallback((documentId: string) => {
    const snapshot = useAppStore.getState().documents[documentId];
    if (!snapshot?.filePath || !snapshot.fingerprint || snapshot.externalModified || saveInFlight.current.has(documentId)) return;
    const filePath = snapshot.filePath;
    void inspectFileMetadata(filePath).then((metadata) => {
      if (!metadata) return;
      const current = useAppStore.getState().documents[documentId];
      if (!current || current.filePath !== filePath || !current.fingerprint) return;
      if (!metadata.exists) {
        updateDocumentFlags(documentId, { missing: true });
        return;
      }
      if (metadata.modifiedAt !== current.fingerprint.modifiedAt || metadata.size !== current.fingerprint.size) {
        checkDocumentOnDisk(documentId);
        return;
      }
      if (current.readOnly !== metadata.readOnly || current.missing) {
        updateDocumentFlags(documentId, { readOnly: metadata.readOnly, missing: false });
      }
    }).catch(() => undefined);
  }, [checkDocumentOnDisk, updateDocumentFlags]);

  useEffect(() => {
    if (modal.type !== "settings") return;
    void validateSettingsDirectory("defaultSaveFolder", settings.defaultSaveFolder);
    void validateSettingsDirectory("cloudSyncFolder", settings.cloudSyncFolder);
  }, [modal.type, settings.defaultSaveFolder, settings.cloudSyncFolder, validateSettingsDirectory]);

  const applySettings = useCallback(async (templateChanges?: DocumentTemplateChanges) => {
    if (settingsApplying) return;
    setSettingsApplying(true);
    const nextSettings = useAppStore.getState().settings;
    try {
      const [defaultValid, cloudValid] = await Promise.all([
        validateSettingsDirectory("defaultSaveFolder", nextSettings.defaultSaveFolder),
        validateSettingsDirectory("cloudSyncFolder", nextSettings.cloudSyncFolder),
      ]);
      if (!defaultValid || !cloudValid) return;
      if (templateChanges && (templateChanges.upserts.length > 0 || templateChanges.deletes.length > 0)) {
        const catalog = await applyDocumentTemplateChanges(builtInDocumentTemplates, templateChanges);
        setTemplateCatalog(catalog);
      }
      const nextRoot = nextSettings.cloudWorkspaceEnabled ? nextSettings.cloudSyncFolder : undefined;
      if (cloudRoot && (!nextRoot || scopeKey(cloudRoot) !== scopeKey(nextRoot))) {
        const state = useAppStore.getState();
        const scopedDrafts = Object.values(state.documents).filter((document) =>
          !document.cloudDraft && !document.cloudDraftScope
          && (document.filePath ? document.dirty && relativeCloudPath(cloudRoot, document.filePath) : document.content));
        if (scopedDrafts.length) {
          const documents = { ...state.documents };
          for (const document of scopedDrafts) documents[document.id] = { ...document, cloudDraftScope: scopeKey(cloudRoot) };
          useAppStore.setState({ documents });
          await persistSession(createWorkspaceSession(useAppStore.getState()));
        }
      }
      await Promise.all([persistSettings(nextSettings), pruneRecoveries(nextSettings)]);
      setCloudRoot(nextRoot);
      setModal({ type: "none" });
      flash(t("settingsSaved"));
    } catch {
      flash(t("settingsSaveFailed"));
    } finally {
      setSettingsApplying(false);
    }
  }, [cloudRoot, flash, settingsApplying, t, validateSettingsDirectory]);

  const requestCloseTabs = useCallback(async (targets: TabCloseTarget[], bulk = false) => {
    const initial = useAppStore.getState();
    const pendingForTargets = () => targets.flatMap(({ pane, tabId }) => {
      const tab = initial.tabs[pane].find((candidate) => candidate.id === tabId);
      const task = tab && saveInFlight.current.get(tab.documentId);
      return task ? [task] : [];
    });
    let pending = pendingForTargets();
    while (pending.length) {
      await Promise.all(pending);
      pending = pendingForTargets();
    }
    const state = useAppStore.getState();
    const seenTabs = new Set<string>();
    const validTargets = targets.filter(({ pane, tabId }) => {
      if (seenTabs.has(tabId) || !state.tabs[pane].some((tab) => tab.id === tabId)) return false;
      seenTabs.add(tabId);
      return true;
    });
    if (validTargets.length === 0) return;
    const remainingDocumentIds = new Set([...state.tabs.left, ...state.tabs.right]
      .filter((tab) => !seenTabs.has(tab.id)).map((tab) => tab.documentId));
    const dirtyDocuments = validTargets.reduce<DocumentRecord[]>((result, { pane, tabId }) => {
      const tab = state.tabs[pane].find((candidate) => candidate.id === tabId);
      const document = tab ? state.documents[tab.documentId] : undefined;
      if (document && !remainingDocumentIds.has(document.id) && needsSaveConfirmation(document)
        && !result.some((candidate) => candidate.id === document.id)) result.push(document);
      return result;
    }, []);
    if (dirtyDocuments.length === 0) {
      closeTargetsNow(validTargets);
      return;
    }
    if (!bulk && validTargets.length === 1) {
      const target = validTargets[0];
      setModal({ type: "close-tab", ...target, document: dirtyDocuments[0] });
      return;
    }
    setModal({ type: "bulk-close", targets: validTargets, documents: dirtyDocuments });
  }, [closeTargetsNow]);

  const requestCloseTab = useCallback((pane: PaneId, tabId: string) => {
    requestCloseTabs([{ pane, tabId }]);
  }, [requestCloseTabs]);

  const saveAllAndCloseTabs = useCallback(async (targets: TabCloseTarget[], dirtyDocuments: DocumentRecord[]) => {
    for (const document of dirtyDocuments) {
      const saved = await saveDocumentById(document.id, { notifySuccess: false });
      if (!saved) return;
    }
    if (dirtyDocuments.some((document) => useAppStore.getState().documents[document.id]?.dirty)) return;
    closeTargetsNow(targets);
    setModal({ type: "none" });
  }, [closeTargetsNow, saveDocumentById]);

  useEffect(() => {
    const startupWindow = window;
    let cancelled = false;
    let recentFilesTimer: number | undefined;
    let maintenanceTimer: number | undefined;
    let maintenanceIdleCallback: number | undefined;

    void Promise.all([
      beginAppSession().catch(() => ({ previousExitWasUnclean: true })),
      loadSettings().catch(() => null),
      loadSession().catch(() => null),
    ]).then(([startupStatus, storedSettings, storedSession]) => {
      if (cancelled) return;
      if (storedSettings) loadSettingsIntoStore(storedSettings);
      const effectiveSettings = useAppStore.getState().settings;
      setCloudRoot(effectiveSettings.cloudWorkspaceEnabled ? effectiveSettings.cloudSyncFolder : undefined);
      const explicitPreviewState = new URLSearchParams(startupWindow.location.search).has("state");
      const decision = decideStartupRecovery(
        effectiveSettings.sessionRecoveryMode,
        startupStatus,
        storedSession,
        explicitPreviewState,
      );
      if (decision === "restore" && storedSession) restoreSessionIntoStore(storedSession);
      if (decision === "ask" && storedSession) setModal({ type: "startup-recovery", session: storedSession });
      if (decision !== "ask") setHydrated(true);
      recentFilesTimer = startupWindow.setTimeout(() => {
        if (cancelled) return;
        void loadRecentFiles().then((paths) => {
          if (cancelled) return;
          setRecentFiles(paths);
          void refreshRecentFileStatus(paths);
        }).catch(() => undefined);
        void loadRecentlyClosedTabs().then((records) => {
          if (!cancelled) loadRecentlyClosedTabsIntoStore(records);
        }).catch(() => undefined);
        maintenanceTimer = startupWindow.setTimeout(() => {
          if (cancelled) return;
          const prune = () => {
            if (!cancelled) void pruneRecoveries(effectiveSettings).catch(() => undefined);
          };
          if (startupWindow.requestIdleCallback) {
            maintenanceIdleCallback = startupWindow.requestIdleCallback(prune, { timeout: STARTUP_MAINTENANCE_DELAY_MS });
          } else {
            prune();
          }
        }, STARTUP_MAINTENANCE_DELAY_MS);
      }, 0);
    }).catch(() => {
      if (!cancelled) setHydrated(true);
    });

    return () => {
      cancelled = true;
      if (recentFilesTimer !== undefined) startupWindow.clearTimeout(recentFilesTimer);
      if (maintenanceTimer !== undefined) startupWindow.clearTimeout(maintenanceTimer);
      if (maintenanceIdleCallback !== undefined) startupWindow.cancelIdleCallback?.(maintenanceIdleCallback);
    };
  }, [loadRecentlyClosedTabsIntoStore, loadSettingsIntoStore, refreshRecentFileStatus, restoreSessionIntoStore]);

  useEffect(() => {
    if (modal.type !== "settings" || settingsMetadataRequested.current) return;
    settingsMetadataRequested.current = true;
    void getAppVersion().then(setAppVersion).catch(() => undefined);
    setContextMenuBusy(true);
    void getContextMenuStatus()
      .then(setContextMenuStatus)
      .catch(() => undefined)
      .finally(() => setContextMenuBusy(false));
  }, [modal.type]);

  useEffect(() => {
    const resolved = resolveLocale(settings.locale);
    void i18n.changeLanguage(resolved);
    document.documentElement.dataset.appearance = settings.appearanceMode;
    document.documentElement.dataset.accent = settings.accentTheme;
    document.documentElement.style.setProperty("--editor-font", buildEditorFontFamily(settings.latinFontFamily, settings.cjkFontFamily));
    document.documentElement.style.setProperty("--accent-primary", accentMap[settings.accentTheme]);
  }, [settings.locale, settings.appearanceMode, settings.accentTheme, settings.latinFontFamily, settings.cjkFontFamily]);

  useEffect(() => {
    const timers = backupTimers.current;
    Object.keys(timers).forEach((id) => {
      if (!hydrated || !settings.autoBackupEnabled || !documents[id]?.dirty) {
        window.clearTimeout(timers[id].timer);
        delete timers[id];
      }
    });
    Object.keys(backedUpRevisions.current).forEach((id) => {
      if (!documents[id]) delete backedUpRevisions.current[id];
    });
    if (!hydrated || !settings.autoBackupEnabled) return;
    const backup = async (id: string) => {
      delete timers[id];
      const state = useAppStore.getState();
      const snapshot = state.documents[id];
      if (!snapshot?.dirty || !state.settings.autoBackupEnabled || closingRef.current) return;
      try {
        await writeRecovery(snapshot, state.settings);
        if (!backupMounted.current) return;
        backedUpRevisions.current[id] = snapshot.revision;
        backupFailureNotified.current = false;
      } catch {
        if (!backupMounted.current) return;
        if (!backupFailureNotified.current) flash(t("backupSaveFailed"));
        backupFailureNotified.current = true;
        if (useAppStore.getState().documents[id]?.dirty && !timers[id]) {
          timers[id] = { revision: snapshot.revision, timer: window.setTimeout(() => void backup(id), SESSION_MAX_WAIT_MS) };
        }
      }
    };
    Object.values(documents).forEach((document) => {
      if (!document.dirty || backedUpRevisions.current[document.id] === document.revision) return;
      const existing = timers[document.id];
      if (existing?.revision === document.revision) return;
      if (existing) window.clearTimeout(existing.timer);
      timers[document.id] = {
        revision: document.revision,
        timer: window.setTimeout(() => void backup(document.id), settings.backupDebounceSeconds * 1000),
      };
    });
  }, [documents, flash, hydrated, settings.autoBackupEnabled, settings.backupDebounceSeconds, t]);

  useEffect(() => {
    backupMounted.current = true;
    return () => {
      backupMounted.current = false;
      Object.values(backupTimers.current).forEach(({ timer }) => window.clearTimeout(timer));
      backupTimers.current = {};
    };
  }, []);

  useEffect(() => {
    if (previousAutoSaveMode.current === settings.autoSaveMode) return;
    previousAutoSaveMode.current = settings.autoSaveMode;
    Object.values(idleSaveTimers.current).forEach(({ timer }) => window.clearTimeout(timer));
    idleSaveTimers.current = {};
    failedAutoSaveRevisions.current = {};
    setAutoSaveFailures({});
  }, [settings.autoSaveMode]);

  useEffect(() => {
    const timers = idleSaveTimers.current;
    const liveIds = new Set(Object.keys(documents));
    Object.keys(timers).forEach((documentId) => {
      if (!liveIds.has(documentId) || settings.autoSaveMode !== "idle") {
        window.clearTimeout(timers[documentId].timer);
        delete timers[documentId];
      }
    });
    if (!hydrated || settings.autoSaveMode !== "idle") return;
    Object.values(documents).forEach((document) => {
      const existing = timers[document.id];
      const eligible = isAutoSaveEligible(document)
        && !isAutoSaveRevisionSuppressed(document, failedAutoSaveRevisions.current[document.id]);
      if (!eligible) {
        if (existing) window.clearTimeout(existing.timer);
        delete timers[document.id];
        return;
      }
      if (existing?.revision === document.revision) return;
      if (existing) window.clearTimeout(existing.timer);
      timers[document.id] = {
        revision: document.revision,
        timer: window.setTimeout(() => {
          delete idleSaveTimers.current[document.id];
          void saveDocumentById(document.id, { automatic: true });
        }, 10_000),
      };
    });
  }, [documents, hydrated, saveDocumentById, settings.autoSaveMode]);

  useEffect(() => {
    if (!hydrated || settings.autoSaveMode !== "interval") return;
    const timer = window.setInterval(() => {
      Object.values(useAppStore.getState().documents).forEach((document) => {
        if (isAutoSaveEligible(document)) void saveDocumentById(document.id, { automatic: true });
      });
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [hydrated, saveDocumentById, settings.autoSaveMode]);

  useEffect(() => {
    if (!hydrated || settings.autoSaveMode !== "blur") return;
    const onBlur = () => {
      Object.values(useAppStore.getState().documents).forEach((document) => {
        if (isAutoSaveEligible(document)) void saveDocumentById(document.id, { automatic: true });
      });
    };
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [hydrated, saveDocumentById, settings.autoSaveMode]);

  useEffect(() => {
    const previous = previousActiveDocuments.current;
    if (hydrated && settings.autoSaveMode === "tab-switch") {
      (["left", "right"] as PaneId[]).forEach((pane) => {
        const previousId = previous[pane];
        const currentId = paneActiveDocumentIds[pane];
        if (previousId && previousId !== currentId && useAppStore.getState().documents[previousId]) {
          void saveDocumentById(previousId, { automatic: true });
        }
      });
    }
    previousActiveDocuments.current = paneActiveDocumentIds;
  }, [hydrated, paneActiveDocumentIds.left, paneActiveDocumentIds.right, saveDocumentById, settings.autoSaveMode]);

  useEffect(() => {
    const documentIds = new Set(Object.keys(documents));
    setAutoSaveFailures((current) => {
      const next = Object.fromEntries(Object.entries(current).filter(([documentId]) => documentIds.has(documentId)));
      return Object.keys(next).length === Object.keys(current).length ? current : next;
    });
    Object.keys(failedAutoSaveRevisions.current).forEach((documentId) => {
      if (!documentIds.has(documentId)) delete failedAutoSaveRevisions.current[documentId];
    });
  }, [documents]);

  useEffect(() => () => {
    Object.values(idleSaveTimers.current).forEach(({ timer }) => window.clearTimeout(timer));
  }, []);

  const checkpointWorkspace = useCallback(async () => {
    try {
      await persistSession(createWorkspaceSession(useAppStore.getState()));
      setSessionSaveFailed(false);
      return true;
    } catch {
      setSessionSaveFailed(true);
      return false;
    }
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    let timer: number | undefined;
    let deadline: number | undefined;
    let changed = false;
    let disposed = false;
    const clearTimers = () => {
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
      timer = deadline = undefined;
    };
    const flush = async () => {
      clearTimers();
      if (!changed || closingRef.current || disposed) return;
      changed = false;
      if (!await checkpointWorkspace() && !disposed) {
        changed = true;
        if (timer === undefined) timer = window.setTimeout(() => void flush(), SESSION_MAX_WAIT_MS);
      }
    };
    const schedule = (delay = SESSION_PERSIST_DELAY_MS) => {
      if (closingRef.current) return;
      changed = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void flush(), delay);
      deadline ??= window.setTimeout(() => void flush(), SESSION_MAX_WAIT_MS);
    };
    const unsubscribe = useAppStore.subscribe((current, previous) => {
      if (current.documents !== previous.documents || current.tabs !== previous.tabs
        || current.activeTab !== previous.activeTab || current.split !== previous.split
        || current.splitRatio !== previous.splitRatio) schedule();
    });
    const onBlur = () => void flush();
    const onVisibilityChange = () => { if (document.visibilityState === "hidden") void flush(); };
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    schedule(INITIAL_SESSION_PERSIST_DELAY_MS);
    return () => {
      disposed = true;
      unsubscribe();
      clearTimers();
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [checkpointWorkspace, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    const timer = window.setTimeout(() => void persistRecentlyClosedTabs(recentlyClosedTabs), 200);
    return () => window.clearTimeout(timer);
  }, [hydrated, recentlyClosedTabs]);

  const finishClose = useCallback(async (discardedDocumentIds: Iterable<string> = []) => {
    if (closingRef.current) return;
    closingRef.current = true;
    setWindowClosing(true);
    try {
      while (saveInFlight.current.size) await Promise.all(saveInFlight.current.values());
      const discarded = new Set(discardedDocumentIds);
      const dirty = Object.values(useAppStore.getState().documents)
        .filter((document) => !discarded.has(document.id) && needsExitSaveConfirmation(document));
      if (dirty.length) {
        closingRef.current = false;
        setWindowClosing(false);
        setModal({ type: "exit", documents: dirty });
        return;
      }
      await persistSession(createWorkspaceSession(useAppStore.getState(), discarded));
      // The local recovery checkpoint is authoritative if OneDrive is unavailable.
      if (cloudRoot) {
        let timeout: number | undefined;
        try {
          await Promise.race([
            flushCloudWorkspace.current(discarded).catch(() => undefined),
            new Promise<void>((resolve) => { timeout = window.setTimeout(resolve, 2_000); }),
          ]);
        } finally {
          window.clearTimeout(timeout);
        }
      }
    } catch {
      closingRef.current = false;
      setWindowClosing(false);
      flash(t("sessionSaveFailed"));
      return;
    }
    try {
      await closeWindow();
    } catch {
      closingRef.current = false;
      setWindowClosing(false);
    }
  }, [cloudRoot, flash, flushCloudWorkspace, t]);

  const requestCloseWindow = useCallback(async () => {
    if (closingRef.current || closeRequestInFlight.current || !hydrated) return;
    closeRequestInFlight.current = true;
    try {
      while (saveInFlight.current.size) await Promise.all(saveInFlight.current.values());
      const dirty = Object.values(useAppStore.getState().documents).filter(needsExitSaveConfirmation);
      if (dirty.length) setModal({ type: "exit", documents: dirty });
      else await finishClose();
    } finally {
      closeRequestInFlight.current = false;
    }
  }, [finishClose, hydrated]);

  const saveAllAndExit = useCallback(async (dirtyDocuments: DocumentRecord[]) => {
    for (const document of dirtyDocuments) {
      const saved = await saveDocumentById(document.id, { notifySuccess: false });
      if (!saved) return;
    }
    await finishClose();
  }, [finishClose, saveDocumentById]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: () => void = () => undefined;
    void listenForWindowClose(requestCloseWindow).then((dispose) => {
      if (cancelled) dispose();
      else unlisten = dispose;
    });
    return () => {
      cancelled = true;
      unlisten();
    };
  }, [requestCloseWindow]);

  useEffect(() => {
    if (!hydrated) return;
    let cancelled = false;
    let unlisten: () => void = () => undefined;
    void listenForFileWatchChanges((paths) => {
      const changed = new Set(paths.map(normalizedWindowsPath));
      Object.values(useAppStore.getState().documents).forEach((document) => {
        if (document.filePath && changed.has(normalizedWindowsPath(document.filePath))) {
          checkDocumentOnDisk(document.id);
        }
      });
    }).then((dispose) => {
      if (cancelled) dispose();
      else {
        unlisten = dispose;
        setFileWatchListenerReady(true);
      }
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten();
    };
  }, [checkDocumentOnDisk, hydrated]);

  useEffect(() => {
    if (!hydrated || !fileWatchListenerReady) return;
    void syncFileWatches(watchedFilePaths).catch(() => undefined);
  }, [fileWatchListenerReady, hydrated, watchedFileSignature]);

  useEffect(() => () => {
    void syncFileWatches([]).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const timer = window.setInterval(() => {
      Object.values(useAppStore.getState().documents).forEach((document) => checkDocumentMetadata(document.id));
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [checkDocumentMetadata, hydrated]);

  const updateTabDrag = useCallback((next: TabDragView | null) => {
    dragViewRef.current = next;
    setTabDrag(next);
  }, []);

  const beginTabDrag = useCallback((pane: PaneId, tabId: string, event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest(".tab-close")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartRef.current = { tabId, sourcePane: pane, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    updateTabDrag({ tabId, sourcePane: pane, x: event.clientX, y: event.clientY, dragging: false });
    setTabContextMenu(null);
  }, [updateTabDrag]);

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const start = dragStartRef.current;
      if (!start || start.pointerId !== event.pointerId) return;
      const distance = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      if (distance < 6 && !dragViewRef.current?.dragging) return;
      event.preventDefault();
      const state = useAppStore.getState();
      const workspace = workspaceRef.current?.getBoundingClientRect();
      let targetPane: PaneId | undefined;
      let rightEdge = false;
      if (!state.split && workspace && event.clientX >= workspace.right - Math.max(120, workspace.width * 0.18)) {
        targetPane = "right";
        rightEdge = true;
      } else {
        const element = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
        const paneElement = element?.closest<HTMLElement>("[data-pane-drop]");
        const candidate = paneElement?.dataset.paneDrop;
        if (candidate === "left" || candidate === "right") targetPane = candidate;
      }
      let targetIndex: number | undefined;
      let beforeTabId: string | undefined;
      if (targetPane) {
        const candidates = state.tabs[targetPane].filter((tab) => tab.id !== start.tabId);
        const tabbar = document.querySelector<HTMLElement>(`[data-tabbar-pane="${targetPane}"]`);
        const overTabbar = tabbar?.getBoundingClientRect();
        const withinTabbar = Boolean(overTabbar && event.clientY >= overTabbar.top && event.clientY <= overTabbar.bottom);
        if (withinTabbar) {
          const before = candidates.find((tab) => {
            const element = document.querySelector<HTMLElement>(`[data-tab-id="${tab.id}"]`);
            if (!element) return false;
            const rect = element.getBoundingClientRect();
            return event.clientX < rect.left + rect.width / 2;
          });
          beforeTabId = before?.id;
          targetIndex = before ? candidates.findIndex((tab) => tab.id === before.id) : candidates.length;
        } else {
          targetIndex = candidates.length;
        }
      }
      updateTabDrag({
        tabId: start.tabId,
        sourcePane: start.sourcePane,
        x: event.clientX,
        y: event.clientY,
        dragging: true,
        targetPane,
        targetIndex,
        beforeTabId,
        rightEdge,
      });
    };
    const finish = (event: PointerEvent) => {
      const start = dragStartRef.current;
      if (!start || start.pointerId !== event.pointerId) return;
      const view = dragViewRef.current;
      if (view?.dragging) {
        suppressTabClickRef.current = { tabId: start.tabId, until: Date.now() + 300 };
        if (view.targetPane && view.targetIndex !== undefined) moveTab(start.tabId, view.targetPane, view.targetIndex);
      }
      dragStartRef.current = null;
      updateTabDrag(null);
    };
    const cancel = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (typeof PointerEvent !== "undefined" && event instanceof PointerEvent && dragStartRef.current?.pointerId !== event.pointerId) return;
      dragStartRef.current = null;
      updateTabDrag(null);
    };
    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", cancel);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", cancel);
    };
  }, [moveTab, updateTabDrag]);

  const activateTab = useCallback((pane: PaneId, tabId: string) => {
    const suppressed = suppressTabClickRef.current;
    if (suppressed?.tabId === tabId && suppressed.until > Date.now()) return;
    setActiveTab(pane, tabId);
  }, [setActiveTab]);

  const ratioFromPointer = useCallback((clientX: number) => {
    const rect = workspaceRef.current?.getBoundingClientRect();
    if (!rect) return splitRatio;
    const usable = Math.max(1, rect.width - 12);
    const minimum = Math.min(0.5, 320 / usable);
    return Math.min(1 - minimum, Math.max(minimum, (clientX - rect.left) / usable));
  }, [splitRatio]);

  const onSplitPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    splitResizePointerRef.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    setResizingSplit(true);
  }, []);

  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (splitResizePointerRef.current !== event.pointerId) return;
      event.preventDefault();
      setSplitRatio(ratioFromPointer(event.clientX));
    };
    const finish = (event: PointerEvent) => {
      if (splitResizePointerRef.current !== event.pointerId) return;
      splitResizePointerRef.current = null;
      setResizingSplit(false);
    };
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, [ratioFromPointer, setSplitRatio]);

  const onSplitKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const direction = event.key === "ArrowLeft" ? -1 : 1;
    const step = event.shiftKey ? 0.05 : 0.02;
    const rect = workspaceRef.current?.getBoundingClientRect();
    const usable = Math.max(1, (rect?.width ?? 652) - 12);
    const minimum = Math.min(0.5, 320 / usable);
    setSplitRatio(Math.min(1 - minimum, Math.max(minimum, splitRatio + direction * step)));
  }, [setSplitRatio, splitRatio]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (closingRef.current) { event.preventDefault(); return; }
      const mod = event.ctrlKey || event.metaKey;
      if (event.key === "Escape" && (modal.type === "compare" || modal.type === "templates")) {
        event.preventDefault();
        setModal({ type: "none" });
        return;
      }
      const key = event.key.toLowerCase();
      if (modal.type !== "none") return;
      if (event.altKey && key === "z") { event.preventDefault(); applyQuickSettings({ wordWrapByDefault: !settings.wordWrapByDefault }); return; }
      if (!mod) return;
      if (key === "w") {
        const tabId = useAppStore.getState().activeTab[useAppStore.getState().activePane];
        if (tabId) { event.preventDefault(); requestCloseTab(useAppStore.getState().activePane, tabId); }
      }
      if (key === "tab") {
        const state = useAppStore.getState();
        const paneTabs = state.tabs[state.activePane];
        const index = paneTabs.findIndex((tab) => tab.id === state.activeTab[state.activePane]);
        if (paneTabs.length) {
          event.preventDefault();
          const direction = event.shiftKey ? -1 : 1;
          const next = paneTabs[(Math.max(0, index) + direction + paneTabs.length) % paneTabs.length];
          setActiveTab(state.activePane, next.id);
        }
      }
      if (key === "t" && event.shiftKey) { event.preventDefault(); void reopenClosedTab(); }
      if (key === "n") { event.preventDefault(); createDocument(activePane); }
      if (key === "o") { event.preventDefault(); void openFiles(); }
      if (key === "p") { event.preventDefault(); beginPrint(); }
      if (key === "d" && event.shiftKey && canCompareSplitPanes) { event.preventDefault(); openComparison(); }
      if (key === "s") { event.preventDefault(); void saveActive(event.shiftKey); }
      if (key === "f") { event.preventDefault(); openSearch(); }
      if (key === "h") { event.preventDefault(); openSearch(true); }
      if (key === "g" && !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement)) { event.preventDefault(); goToLineInPane(activePane); }
      if (key === "\\") { event.preventDefault(); toggleSplit(); }
      if (key === "=" || key === "+") { event.preventDefault(); applyQuickSettings({ fontSize: Math.min(28, settings.fontSize + 1) }); }
      if (key === "-") { event.preventDefault(); applyQuickSettings({ fontSize: Math.max(10, settings.fontSize - 1) }); }
      if (key === "0") { event.preventDefault(); applyQuickSettings({ fontSize: 14 }); }
      if (key === ",") { event.preventDefault(); setModal({ type: "settings", snapshot: settings }); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activePane, applyQuickSettings, beginPrint, canCompareSplitPanes, createDocument, modal.type, openComparison, openFiles, openSearch, reopenClosedTab, requestCloseTab, saveActive, setActiveTab, settings, toggleSplit]);

  const contextTabs = tabContextMenu ? tabs[tabContextMenu.pane] : [];
  const contextTabIndex = tabContextMenu?.tabId ? contextTabs.findIndex((tab) => tab.id === tabContextMenu.tabId) : -1;
  const contextTab = contextTabIndex >= 0 ? contextTabs[contextTabIndex] : undefined;
  const contextDocument = contextTab ? documents[contextTab.documentId] : undefined;
  const dragTab = tabDrag ? tabs[tabDrag.sourcePane].find((tab) => tab.id === tabDrag.tabId) : undefined;
  const dragDocument = dragTab ? documents[dragTab.documentId] : undefined;

  return (
    <main className="app-shell" inert={windowClosing}>
      <TitleBar onClose={requestCloseWindow} />
      <Toolbar
        canUndo={Boolean(history?.undo.length)}
        canRedo={Boolean(history?.redo.length)}
        split={split}
        wrap={settings.wordWrapByDefault}
        canCompare={canCompareSplitPanes}
        hasActiveDocument={Boolean(activeDocument)}
        canUseTools={Boolean(activeDocument && !activeDocument.readOnly)}
        recentFiles={recentFiles}
        recentFileMissing={recentFileMissing}
        onNew={() => createDocument(activePane)}
        onTemplates={() => setModal({ type: "templates", pane: activePane })}
        onOpen={() => void openFiles()}
        onOpenRecent={(path) => void openRecent(path)}
        onRemoveRecent={removeRecent}
        onClearRecent={clearRecent}
        onSave={() => void saveActive()}
        onSaveAs={() => void saveActive(true)}
        onPrint={beginPrint}
        onUndo={() => activeDocument && undoDocument(activeDocument.id)}
        onRedo={() => activeDocument && redoDocument(activeDocument.id)}
        onFind={() => openSearch()}
        onReplace={() => openSearch(true)}
        onCleanup={runTextCleanup}
        onCompare={() => void openComparison()}
        onWrap={() => updateSettings({ wordWrapByDefault: !settings.wordWrapByDefault })}
        onSplit={toggleSplit}
        onSettings={() => setModal({ type: "settings", snapshot: settings })}
      />

      {search.open && <SearchBar pane={activePane} matches={matches} searchValid={searchResult.valid} matchIndex={matchIndex} onMatchIndex={setMatchIndex} openedResult={openedSearchResult} documents={documents} onSelectOpenedMatch={selectOpenedSearchMatch} />}

      {activeDocument?.externalModified && (
        <div className="notice-bar">
          <div><strong>{t("externalChanged")}</strong><span>{t("externalChangedBody")}</span></div>
          <button type="button" className="button-secondary" onClick={() => void openConflictModal(activeDocument.id)}>{t("handleConflict")}</button>
        </div>
      )}
      {activeDocument?.missing && <div className="notice-bar warning"><span>{t("missingFile")}</span><button type="button" className="button-secondary" onClick={() => void saveActive(true)}>{t("saveAs")}</button></div>}
      {activeDocument?.readOnly && <div className="notice-bar"><span>{t("readonlyNotice")}</span><button type="button" className="button-secondary" onClick={() => void saveActive(true)}>{t("saveAs")}</button></div>}
      {activeDocument && autoSaveFailures[activeDocument.id] !== undefined && (
        <div className="notice-bar warning" role="alert">
          <div><strong>{t("autoSaveFailed")}</strong><span>{t("autoSaveFailedBody")}</span></div>
          <div className="notice-actions">
            <button type="button" className="button-secondary" onClick={() => void saveDocumentById(activeDocument.id, { automatic: true, bypassFailure: true })}>{t("retry")}</button>
            <button type="button" className="button-secondary" onClick={() => void saveDocumentById(activeDocument.id, { forceSaveAs: true })}>{t("saveAs")}</button>
          </div>
        </div>
      )}
      {sessionSaveFailed && (
        <div className="notice-bar warning" role="alert">
          <span>{t("sessionCheckpointFailed")}</span>
          <button type="button" className="button-secondary" onClick={() => void checkpointWorkspace()}>{t("retry")}</button>
        </div>
      )}
      <div
        ref={workspaceRef}
        className={"workspace " + (split ? "split " : "") + (resizingSplit ? "resizing " : "")}
        style={split ? { gridTemplateColumns: `minmax(320px, ${splitRatio * 100}fr) 12px minmax(320px, ${(1 - splitRatio) * 100}fr)` } : undefined}
      >
        {tabs.left.length === 0 && tabs.right.length === 0 && !split ? (
          <Welcome
            recentFiles={recentFiles}
            recentFileMissing={recentFileMissing}
            onNew={() => createDocument("left")}
            onTemplates={() => setModal({ type: "templates", pane: "left" })}
            onOpen={() => void openFiles()}
            onOpenRecent={(path) => void openRecent(path)}
            onRemoveRecent={removeRecent}
            onClearRecent={clearRecent}
            onRecovery={() => setModal({ type: "recovery" })}
            onRestoreSession={() => void loadSession().then((session) => session && restoreSessionIntoStore(session)).catch(() => flash(t("recoveryLoadFailed")))}
          />
        ) : <EditorPane pane="left" onCloseTab={requestCloseTab} onActivateTab={activateTab} onTabPointerDown={beginTabDrag} onTabContextMenu={setTabContextMenu} drag={tabDrag} editorRuntimeReady={editorRuntimeReady} onRequestEditorRuntime={requestEditorRuntime} revealTarget={revealTarget} onRevealHandled={(id) => setRevealTarget((target) => target?.id === id ? null : target)} fileDropTarget={fileDropPane === "left"} cloudStatus={visibleCloudStatus} draftStatus={draftStatus} />}
        {split && (
          <>
            <div
              className="split-divider"
              role="separator"
              aria-label={t("resizeSplit")}
              aria-orientation="vertical"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(splitRatio * 100)}
              tabIndex={0}
              onPointerDown={onSplitPointerDown}
              onKeyDown={onSplitKeyDown}
            ><DotsThree size={20} weight="bold" /></div>
            <EditorPane pane="right" onCloseTab={requestCloseTab} onActivateTab={activateTab} onTabPointerDown={beginTabDrag} onTabContextMenu={setTabContextMenu} drag={tabDrag} editorRuntimeReady={editorRuntimeReady} onRequestEditorRuntime={requestEditorRuntime} revealTarget={revealTarget} onRevealHandled={(id) => setRevealTarget((target) => target?.id === id ? null : target)} fileDropTarget={fileDropPane === "right"} draftStatus={draftStatus} />
          </>
        )}
        {tabDrag?.dragging && tabDrag.rightEdge && <div className="split-drop-overlay" aria-hidden="true"><Columns size={28} /><span>{t("dropToSplit")}</span></div>}
      </div>
      {visibleCloudStatus && !split && tabs.left.length === 0 && tabs.right.length === 0 && <StatusBar pane="left" cloudStatus={visibleCloudStatus} />}

      {tabDrag?.dragging && dragDocument && <div className="tab-drag-ghost" style={{ left: tabDrag.x + 12, top: tabDrag.y + 12 }}><FileText size={16} /><span>{localizedDocumentName(dragDocument, t)}</span></div>}

      {tabContextMenu && (
        <TabContextMenu
          menu={tabContextMenu}
          filePath={contextDocument?.filePath}
          hasOtherTabs={Boolean(contextTab && contextTabs.length > 1)}
          hasTabsToRight={contextTabIndex >= 0 && contextTabIndex < contextTabs.length - 1}
          recent={recentlyClosedTabs[0]}
          showCloseSplit={split && tabContextMenu.pane === "right"}
          onDismiss={() => setTabContextMenu(null)}
          onNew={() => createDocument(tabContextMenu.pane)}
          onClose={() => contextTab && requestCloseTab(tabContextMenu.pane, contextTab.id)}
          onCloseOthers={() => contextTab && requestCloseTabs(contextTabs.filter((tab) => tab.id !== contextTab.id).map((tab) => ({ pane: tabContextMenu.pane, tabId: tab.id })), true)}
          onCloseRight={() => contextTab && requestCloseTabs(contextTabs.slice(contextTabIndex + 1).map((tab) => ({ pane: tabContextMenu.pane, tabId: tab.id })), true)}
          onMove={() => contextTab && moveTab(contextTab.id, tabContextMenu.pane === "left" ? "right" : "left", tabs[tabContextMenu.pane === "left" ? "right" : "left"].length)}
          onCopyPath={() => contextDocument?.filePath && void copyText(contextDocument.filePath).then(() => flash(t("filePathCopied"))).catch(() => flash(t("copyFilePathFailed")))}
          onRevealInFolder={() => contextDocument?.filePath && void revealFileInDirectory(contextDocument.filePath).catch(() => flash(t("revealInFolderFailed")))}
          onCloseSplit={toggleSplit}
          onReopen={() => void reopenClosedTab()}
        />
      )}

      {toast && <div className="toast" role="status">{toast}</div>}

      {printJob && <div className="print-view" aria-hidden="true"><pre>{printJob.content}</pre></div>}

      {modal.type === "templates" && (
        <TemplateModal
          templates={templateCatalog.templates}
          loading={templatesLoading}
          issues={templateCatalog.issues.length}
          onClose={() => setModal({ type: "none" })}
          onManage={(templateId) => setModal({ type: "settings", snapshot: settings, templateId })}
          onSelect={(preset) => {
            const pane = modal.pane;
            createDocument(pane, preset);
            setModal({ type: "none" });
            requestEditorRuntime(pane);
          }}
        />
      )}

      {modal.type === "settings" && (
        <SettingsModal
          settings={settings}
          directoryChecks={directoryChecks}
          applying={settingsApplying}
          currentVersion={appVersion}
          checkingForUpdates={checkingForUpdates}
          updateCheckStatus={updateCheckStatus}
          canApply={(["defaultSaveFolder", "cloudSyncFolder"] as DirectoryField[]).every((field) => (
            !settings[field] || directoryChecks[field].status === "valid"
          ))}
          onChange={updateSettings}
          onApply={(changes) => void applySettings(changes)}
          onCancel={() => { loadSettingsIntoStore(modal.snapshot); setModal({ type: "none" }); }}
          onChooseDirectory={(field) => void chooseDirectory().then((path) => {
            if (!path) return;
            setDirectoryChecks((current) => ({ ...current, [field]: { status: "checking" } }));
            updateSettings(field === "cloudSyncFolder" && path !== settings.cloudSyncFolder
              ? { cloudSyncFolder: path, cloudWorkspaceEnabled: false }
              : { [field]: path });
          })}
          onClearDirectory={(field) => updateSettings({ [field]: undefined })}
          onOpenRecovery={() => setModal({ type: "recovery" })}
          onCheckUpdates={() => void requestUpdateCheck()}
          onOpenSource={() => void showSourceCode()}
          onOpenAuthorProject={() => void showAuthorProject()}
          storeEdition={import.meta.env.VITE_APP_CHANNEL === "microsoft-store"}
          contextMenuStatus={contextMenuStatus}
          contextMenuBusy={contextMenuBusy}
          onContextMenuChange={(enabled) => void changeContextMenu(enabled)}
          templates={templateCatalog}
          templatesLoading={templatesLoading}
          templatesError={templatesError}
          initialTemplateId={modal.templateId}
          onRefreshTemplates={() => void refreshTemplates()}
          onOpenTemplatesDirectory={() => void openDocumentTemplatesDirectory().catch(() => flash(t("templatesFolderFailed")))}
        />
      )}
      {modal.type === "recovery" && <RecoveryModal onClose={() => setModal({ type: "none" })} />}
      {modal.type === "conflict" && conflictDocument && (
        <ConflictModal
          modal={modal}
          document={conflictDocument}
          onLater={() => setModal({ type: "none" })}
          onSaveCopy={() => void handleConflictSaveCopy()}
          onReload={() => void handleConflictReload()}
          onRequestOverwrite={() => setModal((current) => current.type === "conflict" ? { ...current, phase: "confirm-overwrite", message: undefined } : current)}
          onCancelOverwrite={() => setModal((current) => current.type === "conflict" ? { ...current, phase: "compare" } : current)}
          onConfirmOverwrite={() => void handleConflictOverwrite()}
        />
      )}
      {modal.type === "compare" && <CompareModal modal={modal} onClose={() => setModal({ type: "none" })} />}
      {modal.type === "startup-recovery" && (
        <StartupRecoveryModal
          session={modal.session}
          onStartFresh={() => { setModal({ type: "none" }); setHydrated(true); }}
          onRestore={() => {
            restoreSessionIntoStore(modal.session);
            setModal({ type: "none" });
            setHydrated(true);
          }}
        />
      )}
      {modal.type === "exit" && (
        <ExitModal
          documents={modal.documents}
          onCancel={() => setModal({ type: "none" })}
          onDiscard={() => void finishClose(modal.documents.map((document) => document.id))}
          onSave={() => void saveAllAndExit(modal.documents)}
        />
      )}
      {modal.type === "bulk-close" && (
        <BulkCloseModal
          documents={modal.documents}
          onCancel={() => setModal({ type: "none" })}
          onDiscard={() => { closeTargetsNow(modal.targets); setModal({ type: "none" }); }}
          onSave={() => void saveAllAndCloseTabs(modal.targets, modal.documents)}
        />
      )}
      {modal.type === "close-tab" && (
        <CloseTabModal
          modal={modal}
          onCancel={() => setModal({ type: "none" })}
          onDiscard={() => { closeTargetsNow([{ pane: modal.pane, tabId: modal.tabId }]); setModal({ type: "none" }); }}
          onSave={() => void saveDocumentById(modal.document.id, { notifySuccess: false }).then((saved) => {
            if (!saved) return;
            closeTargetsNow([{ pane: modal.pane, tabId: modal.tabId }]);
            setModal({ type: "none" });
          })}
        />
      )}
      {updateDialog && (
        <UpdateModal
          state={updateDialog}
          onClose={() => setUpdateDialog(null)}
          onInstall={() => void installAvailableUpdate()}
        />
      )}
    </main>
  );
}
