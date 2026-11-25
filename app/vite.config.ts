import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [tailwindcss()],
  build: {
    target: "es2022",
    rolldownOptions: {
      onwarn(warning, warn) {
        if (
          warning.code === "MODULE_LEVEL_DIRECTIVE" &&
          /\/(?:@base-ui|lucide-react)\//.test(warning.id ?? "")
        )
          return;
        warn(warning);
      },
      output: {
        codeSplitting: {
          groups: [
            { name: "pqc", test: /\/(?:@noble|@qorechain|@scure)\// },
            { name: "evm", test: /\/viem\// },
          ],
        },
      },
    },
  },
  test: {
    name: "app",
    environment: "jsdom",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "test/**/*.test.ts"],
    testTimeout: 60_000,
  },
});
