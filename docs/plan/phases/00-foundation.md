Back to master plan: [docs/master-plan.md](../../master-plan.md)

# Phase 0: Foundation

## Objective

Establish the monorepo, technical shell, architecture boundaries, domain token discipline, and verification scripts that all later work depends on.

## Numbered Steps

1. Create `C:\Users\gabeb\projects\andromeda-mono` and initialize the npm workspace.
2. Scaffold Electron + Vite + React + TypeScript inside `apps/desktop`.
3. Add React Three Fiber, Three.js, Zustand, sql.js, Vitest at the workspace root.
4. Add strict TS with `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, no `any`.
5. Define semantic domain tokens in `packages/shared/src/design/tokens.ts` and material recipes in `material-recipes.ts` before any UI or renderer work.
6. Add hardcoded visual value checker (`scripts/check-hardcoded-visuals.mjs`) covering React, CSS, renderer, material, and shader code.
7. Add architecture decision records under `docs/adr/` (ADR 0001 monorepo, ADR 0002 WebGL2 renderer).
8. Add verification scripts: typecheck, test, color check, build.
9. Add app shell with main process, preload bridge, renderer root inside `apps/desktop/src/{main,preload,renderer}`.
10. Add local app-data directory policy and path resolver.

## Acceptance Criteria

`npm run verify` exits 0 with phase-0 files present. `npm run dev` boots an Electron window that loads the renderer and detects WebGL2.

## Package ownership

- `apps/desktop` — Electron main, preload, renderer entry, electron-vite config, electron-builder config.
- `packages/shared` — domain types, design tokens, material recipes, db schema, IPC channel constants, app-data resolver.
- `scripts/` — color check.
- `docs/` — master plan, ADRs, phase plans.

## Output guarantees

- Strict TS (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).
- All members `readonly` where they don't need to mutate.
- No raw color literals outside `packages/shared/src/design/tokens.ts` and `material-recipes.ts`.
- WebGL2 only. No `three/webgpu` import anywhere in the monorepo.
- Verification gate before any commit: `npm run verify`.
