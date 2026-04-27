import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

const monorepoRoot = resolve(__dirname, "../..");

const packageNames = [
  "shared",
  "catalog",
  "renderer",
  "runtime",
  "memory",
  "usage"
] as const;

// Subpath aliases must come before barrel aliases so the deeper match wins.
// Vite's alias matcher walks the array in order; prefix-matched string aliases
// would otherwise rewrite `@andromeda/shared/design/tokens` to
// `<path-to>/index.ts/design/tokens`.
const subpathAliases = packageNames.map((name) => ({
  find: new RegExp(`^@andromeda/${name}/(.*)$`),
  replacement: resolve(monorepoRoot, `packages/${name}/src/$1`)
}));

const barrelAliases = packageNames.map((name) => ({
  find: new RegExp(`^@andromeda/${name}$`),
  replacement: resolve(monorepoRoot, `packages/${name}/src/index.ts`)
}));

const desktopAlias = {
  find: /^@desktop\/(.*)$/,
  replacement: resolve(__dirname, "src/$1")
};

const alias = [...subpathAliases, ...barrelAliases, desktopAlias];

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
