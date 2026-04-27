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

// Workspace packages must be bundled into the main + preload outputs rather than
// externalized. They ship as TypeScript sources (no built dist), and Node's ESM
// loader at Electron runtime cannot resolve a `@andromeda/shared/db` directory
// import — it requires either a transpiled .js with explicit subpath, or for
// vite to bundle the source. Bundling is simpler.
const workspacePackageNames = packageNames.map((name) => `@andromeda/${name}`);

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: workspacePackageNames })],
    resolve: { alias },
    build: {
      outDir: resolve(__dirname, "out/main")
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: workspacePackageNames })],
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
      // Distinct from the original `project andromeda` repo (port 9123) so both
      // dev servers can run side-by-side without `strictPort` conflicts.
      port: 9133,
      strictPort: true
    }
  }
});
