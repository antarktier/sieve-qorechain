/// <reference types="vite-plus/client" />
interface ImportMetaEnv {
  readonly VITE_SIEVE_API?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
