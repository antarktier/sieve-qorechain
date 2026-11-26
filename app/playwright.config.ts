import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 110_000,
  workers: 1,
  use: { baseURL: "http://127.0.0.1:15297", browserName: "chromium" },
  webServer: [
    {
      command: "cd .. && bun scripts/e2e-devnet.ts",
      url: "http://127.0.0.1:15297",
      timeout: 120_000,
    },
    {
      command:
        "vp build --emptyOutDir --outDir ../out/e2e-release && vp preview --outDir ../out/e2e-release --host 127.0.0.1 --port 15298 --strictPort",
      url: "http://127.0.0.1:15298",
      timeout: 120_000,
    },
  ],
});
