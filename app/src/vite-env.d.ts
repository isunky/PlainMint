/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APP_CHANNEL?: string;
}

interface Window {
  __TAURI_INTERNALS__?: unknown;
}
