/// <reference types="vite-plus/client" />
interface ImportMetaEnv {
  readonly VITE_SIEVE_TEST_RPC?: string;
  readonly VITE_SIEVE_TEST_REGISTRY?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
