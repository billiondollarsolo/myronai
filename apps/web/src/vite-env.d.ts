/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_PROVIDER?: string;
}

// Default: empty (relative URLs via Vite proxy). When VITE_API_URL is set
// (e.g. in prod builds), the client calls the API directly cross-origin.
const DEFAULT_API_URL = "";

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
