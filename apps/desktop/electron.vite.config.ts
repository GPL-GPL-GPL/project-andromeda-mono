import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

const monorepoRoot = resolve(__dirname, "../..");

const alias = {
  "@andromeda/shared": resolve(monorepoRoot, "packages/shared/src/index.ts"),
  "@andromeda/shared/": resolve(monorepoRoot, "packages/shared/src/"),
  "@andromeda/catalog": resolve(monorepoRoot, "packages/catalog/src/index.ts"),
  "@andromeda/catalog/": resolve(monorepoRoot, "packages/catalog/src/"),
  "@andromeda/renderer": resolve(monorepoRoot, "packages/renderer/src/index.ts"),
  "@andromeda/renderer/": resolve(monorepoRoot, "packages/renderer/src/"),
  "@andromeda/runtime": resolve(monorepoRoot, "packages/runtime/src/index.ts"),
  "@andromeda/runtime/": resolve(monorepoRoot, "packages/runtime/src/"),
  "@andromeda/memory": resolve(monorepoRoot, "packages/memory/src/index.ts"),
  "@andromeda/memory/": resolve(monorepoRoot, "packages/memory/src/"),
  "@andromeda/usage": resolve(monorepoRoot, "packages/usage/src/index.ts"),
  "@andromeda/usage/": resolve(monorepoRoot, "packages/usage/src/"),
  "@desktop": resolve(__dirname, "src")
};

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias },
    build: {
      outDir: resolve(__dirname, "out/main")
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias },
    build: {
      outDir: resolve(__dirname, "out/preload")
    }
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    plugins: [react()],
    resolve: { alias },
    build: {
      outDir: resolve(__dirname, "out/renderer")
    },
    server: {
      port: 9123,
      strictPort: true
    }
  }
});
