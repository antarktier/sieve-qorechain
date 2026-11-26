import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {
    ignorePatterns: ["**/dist/**", "contracts/**", "keys/**", "**/node_modules/**"],
  },
  lint: {
    options: { typeAware: true, typeCheck: true },
    ignorePatterns: ["keys/**", "**/dist/**", "contracts/**"],
  },
  test: {
    projects: [
      {
        test: {
          name: "core",
          include: ["packages/core/test/**/*.test.ts", "scripts/**/*.test.ts"],
        },
      },
      "./app",
    ],
  },
});
