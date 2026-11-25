import { defineConfig } from "@playwright/test";

const apiPort = process.env.SIEVE_E2E_API_PORT ?? "28931";
const appPort = process.env.SIEVE_E2E_APP_PORT ?? "28932";
const api = `http://127.0.0.1:${apiPort}`;
const baseURL = `http://127.0.0.1:${appPort}`;

export default defineConfig({
  testDir: "./e2e",
  timeout: 180_000,
  workers: 1,
  use: { baseURL, viewport: { width: 1440, height: 900 } },
  webServer: [
    {
      command: "bun e2e/serve-local.ts",
      url: `${api}/v1/config`,
      timeout: 30_000,
      env: { SIEVE_E2E_API_PORT: apiPort },
    },
    {
      command: `vp build && vp preview --host 127.0.0.1 --port ${appPort} --strictPort`,
      url: baseURL,
      timeout: 120_000,
      env: { VITE_SIEVE_API: api },
    },
  ],
});
