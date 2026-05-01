import path from "node:path";
import { defineConfig } from "vitest/config";

const root = path.resolve(__dirname);

const packageNames = [
  "shared",
  "catalog",
  "renderer",
  "runtime",
  "memory",
  "usage",
  "workflow-atlas"
];

const subpathAliases = packageNames.map((name) => ({
  find: new RegExp(`^@andromeda/${name}/(.*)$`),
  replacement: path.join(root, `packages/${name}/src/$1`)
}));

const barrelAliases = packageNames.map((name) => ({
  find: new RegExp(`^@andromeda/${name}$`),
  replacement: path.join(root, `packages/${name}/src/index.ts`)
}));

export default defineConfig({
  resolve: {
    // Subpath aliases must come before barrel aliases so a deeper match wins.
    alias: [...subpathAliases, ...barrelAliases]
  },
  test: {
    environment: "node",
    include: [
      "packages/*/src/**/*.test.ts",
      "packages/*/src/**/*.test.tsx",
      "apps/*/src/**/*.test.ts",
      "apps/*/src/**/*.test.tsx",
      "tests/**/*.test.ts",
      "tests/**/*.test.tsx"
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "**/out/**", "**/build/**"]
  }
});
