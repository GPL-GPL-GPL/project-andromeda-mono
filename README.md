# Andromeda Mono

Local-first Electron command center for project cataloging, WebGL2 galaxy visualization, and agent runtime orchestration. Monorepo successor to `project andromeda` (the WebGPU-only single-package build at `c:/Users/gabeb/projects/project andromeda`).

## Layout

```
andromeda-mono/
  apps/
    desktop/             Electron app (main + preload + renderer)
  packages/
    shared/              Domain types, design tokens, material recipes, db schema
    catalog/             Phase 1 — project scanner, persistence, refresh service
    renderer/            Phase 2 — WebGL2 galaxy renderer, realms, overlays, minimap
    runtime/             Phase 3+4 — runtime adapters, missions, sandbox, safety, audit, bridge
    memory/              Phase 5 — memory graph, embeddings, vector store, compaction
    usage/               Phase 6 — Claude/Codex/API usage importers, observatory
  docs/
    master-plan.md       Canonical product spec (WebGL2 renderer)
    adr/                 Architecture Decision Records
    plan/phases/         Per-phase implementation plans
    plan/sections/       Master plan section sources
  scripts/
    check-hardcoded-visuals.mjs   Color-check (enforces no raw colors outside tokens)
```

## Verification gate

Before any commit:

```bash
npm run verify
```

That runs `typecheck`, `color:check`, and `test` in sequence.

## Quick start

```bash
npm install
npm run dev
```

Builds the Electron desktop app. WebGL2 is required; the renderer presents a diagnostic screen if `getContext("webgl2")` fails.

## Key decisions

- **Renderer:** WebGL2 (see `docs/adr/0002-webgl2-renderer.md`). Supersedes the original WebGPU-only ADR.
- **Local-first:** SQLite is the source of truth; vector/memory indexes are rebuildable derived stores.
- **Token discipline:** No raw color literals outside `packages/shared/src/design/tokens.ts` and `packages/shared/src/design/material-recipes.ts`. CI fails on violations.
- **Strict TS:** `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, no `any`.
