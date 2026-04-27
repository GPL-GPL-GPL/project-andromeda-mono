# Andromeda Mono — Session Handoff

**Date:** 2026-04-27
**Branch:** `main`
**HEAD:** `cd4b087` (build fix: regex aliases + observatory subpath)
**Tree:** clean (no uncommitted changes)
**Build status:** `npm run verify` exits 0 — typecheck clean, color check clean, **262/262 vitest** across 60 files. `electron-vite build` produces all three outputs.

If you are a new session opening this project: read `docs/master-plan.md` first, then this file, then any phase doc.

## Headline

This is the **WebGL2 monorepo successor** to the original `project andromeda` build at `c:/Users/gabeb/projects/project andromeda`. It was inception'd, ported, and shipped to Phase 7 in a single session: 10 commits, 32k+ LOC of TypeScript across one `apps/` and six `packages/`, no installer build attempted yet (sub-task 113).

The original repo committed to WebGPU exclusively. This repo commits to WebGL2 exclusively per ADR 0002. The renderer code path was rewritten where it touched WebGPU — `WebGPURenderer` → `WebGLRenderer`, `webgpuDiagnostics.ts` → `webgl2Diagnostics.ts`, four `enable-webgpu-*` switches removed from main bootstrap, `App.tsx` probe rewritten to synchronous `getContext("webgl2")`.

## Commit history

```
cd4b087 build fix: regex aliases in electron-vite + renderer imports observatory views via subpath
3c7ba00 phase 7 hardening: recovery, retention, backup; perf + script tests; bootstrap wirings live
9b45509 desktop integration: main bootstrap, IPC handlers, full renderer shell with WebGL2 boot
3e4d37d infra: launch-electron-vite wrapper + electron-builder NSIS config
d64c9be phase 6 usage+observatory: importers, store, rollups, cost budget, attribution, views
26c7174 phase 5 memory: graph, vector store, embeddings, freshness, context policy, compactor, retrieval eval
c8c93ee phase 3+4 runtime+bridge: adapters, missions, sandbox, safety, audit, orchestrators, review
ba7890d phase 2 renderer (WebGL2): galaxy scene, camera, LOD, realms, overlays, materials
c01954a phase 1 catalog: scanner, persistence, refresh, project actions, safety policy
51e8fb4 phase 0: monorepo foundation, WebGL2 rework, Phase 0 acceptance
```

## Implementation status

`grep -rn "not implemented:" packages apps` returns zero matches.

| Phase | Status | Package |
|-------|--------|---------|
| 0 | DONE | `apps/desktop` shell, `packages/shared`, scripts, ADRs, electron-vite |
| 1 | DONE | `packages/catalog` |
| 2 | DONE (WebGL2) | `packages/renderer` |
| 3 | DONE | `packages/runtime` |
| 4 | DONE | `packages/runtime/src/bridge` |
| 5 | DONE | `packages/memory` |
| 6 | DONE | `packages/usage` (data + observatory views) |
| 7 | **9 of 11 sub-tasks done** | `apps/desktop/src/main/{recovery,retention,persistence}`. **Remaining:** packaged Windows build (113) + manual acceptance run (114) + ship tag (115). |

## Layout

```
andromeda-mono/
  apps/
    desktop/                    Electron app (main + preload + renderer)
      src/main/                  bootstrap, db wiring, IPC, recovery, retention, persistence, platform
      src/preload/               contextBridge IPC API
      src/renderer/app/          App, Onboarding, a11y, firstRunState, toProjectStar
      electron.vite.config.ts    regex aliases for @andromeda/<pkg>
      electron-builder.yml       NSIS Windows installer config
      scripts/launch-electron-vite.mjs  ELECTRON_RUN_AS_NODE clearing wrapper
  packages/
    shared/                     domain types, design tokens, material recipes,
                                db schema, IPC channels, app-data policy
    catalog/                    Phase 1 — scanner, refresh service, project actions
    renderer/                   Phase 2 — WebGL2 galaxy + materials + diagnostics
    runtime/                    Phases 3+4 — adapters, missions, bridge orchestrators
    memory/                     Phase 5 — graph, vector store, embeddings, compaction
    usage/                      Phase 6 — importers, store, rollups, observatory views
  docs/
    master-plan.md              canonical product spec
    adr/0001-monorepo-foundation.md
    adr/0002-webgl2-renderer.md  supersedes original WebGPU-only ADR
    plan/phases/00-07-*.md       per-phase plans
  scripts/
    check-hardcoded-visuals.mjs  walks the whole monorepo
  tests/
    perf/                       5 perf budgets + measureMs
    scripts/                    color-check regression
  vitest.config.ts              regex package aliases
  tsconfig.base.json            strict TS + path aliases
  package.json                  npm workspaces
```

## Tree health

- `npx tsc --noEmit -p tsconfig.json` — 0
- `node scripts/check-hardcoded-visuals.mjs` — 0
- `npx vitest run` — **262 passed across 60 files**
- `npx electron-vite build` (from `apps/desktop/`):
  - `out/main/index.js` (61.6 kB)
  - `out/preload/index.mjs` (1.78 kB)
  - `out/renderer/index.html` + `assets/index-*.js` (1.7 MB) + `assets/index-*.css` (4.7 kB)
- LOC: ~32,500 across `apps/` + `packages/` (TS/TSX); ~33k incl. tests + docs

## What's intentionally NOT yet done

These items are tracked but require either external tooling (not available in this session) or product decisions:

1. **Sub-task 113: NSIS installer build.** `npm run build:installer` invokes `electron-builder` with the existing `electron-builder.yml`. Requires a clean run on a Windows machine with Node + electron-vite + electron-builder. The original repo confirmed the same config produces a 102 MB installer at `out/installer/`.
2. **Sub-task 114: Manual acceptance run.** Walk the packaged build through onboarding against `c:/Users/gabeb/projects/`. Document in `docs/ACCEPTANCE.md`.
3. **Sub-task 115: `v1.0.0` tag.** After acceptance signs off.
4. **Mission UI surface in renderer.** The desktop integration round added a placeholder for the missions tab. The original repo's `MissionComposer` / `MissionDrawer` / `MissionList` components were not in scope this session. The composer hook (`composerStarId`) is wired so adding them is mechanical.
5. **`mission:event` push broadcast** + **`mission:runtimes` query handler.** TODO markers in `apps/desktop/src/main/app/missionIpc.ts`. These need new channel constants + payload types in `packages/shared/src/ipc/missionChannels.ts` first; then the broadcast/handler can be wired and the preload exposed.
6. **`UsageOverlayPayload` / `UsageOverlayRenderer` duplication.** `packages/usage/src/views/starHeatOverlay.ts` re-declares these locally because Phase 2 (renderer) was being ported in parallel. They are structurally identical to the renderer-side declarations and assignable in either direction. Folding the renderer's declarations into `packages/shared/` would let usage and renderer both consume the canonical type.
7. **`MODEL_PRICING_TABLE` duplication.** `packages/runtime/src/runtime/adapters/apiClient.ts` has a `RUNTIME_MODEL_PRICING_TABLE` inline because the runtime port couldn't depend on `@andromeda/usage` at the time. `packages/usage/src/apiCostAttributor.ts` exports the canonical `MODEL_PRICING_TABLE`. A follow-up PR can collapse to a single source — likely re-export from runtime via `@andromeda/usage`, or hoist both into `packages/shared/`.
8. **`OpenAIEmbeddingProvider` is a stub.** Throws on construction unless `OPENAI_API_KEY` is set — the deterministic local provider is the production default. Wiring the OpenAI embeddings is a Phase 7 polish, not a launch dependency.

## How parallel agents were dispatched

Five disjoint-package agents in parallel:
- catalog → `packages/catalog`
- renderer → `packages/renderer` (with WebGPU → WebGL2 rewrite mandate)
- memory → `packages/memory`
- usage → `packages/usage`
- runtime + bridge → `packages/runtime`

Each agent:
1. Read source from `c:/Users/gabeb/projects/project andromeda/src/main/<X>/` or `src/renderer/<X>/`.
2. Wrote to its own package directory only.
3. Rewrote `@shared/X` → `@andromeda/shared/X`, `@main/X` → relative or `@andromeda/X`.
4. Verified `tsc + color-check + vitest` from monorepo root.
5. Returned a structured report; orchestrator (this session) staged + committed serially.

The disjoint-directory + orchestrator-managed-staging pattern eliminated the Round 3/5/6 collision class from the original build. Zero collisions in this session.

## Next-up work

### Round A — Mission UI + IPC channel completion (single agent)

1. Add `mission:event`, `mission:runtimes` channel constants + payloads + IPC types to `packages/shared/src/ipc/missionChannels.ts`.
2. Wire the broadcast helper + handler in `apps/desktop/src/main/app/missionIpc.ts` (replace TODOs).
3. Add `MissionPreloadApi.onEvent` + `runtimes` to `apps/desktop/src/preload/index.ts`.
4. Port `MissionComposer` / `MissionDrawer` / `MissionList` from `c:/Users/gabeb/projects/project andromeda/src/renderer/...` (search for those component names).

### Round B — Type consolidation (single agent)

1. Move canonical `UsageOverlayPayload`, `UsageOverlayRenderer` into `packages/shared/src/usage/types.ts`. Update both `packages/renderer` and `packages/usage/src/views` to import from there.
2. Move canonical `MODEL_PRICING_TABLE` to `packages/shared/src/runtime/pricing.ts`. Update both `packages/runtime` and `packages/usage` to import from there. Delete `RUNTIME_MODEL_PRICING_TABLE` from `apiClient.ts`.

### Round C — Installer + acceptance (manual)

1. `npm run build:installer` from monorepo root.
2. Boot the packaged build, walk onboarding against `c:/Users/gabeb/projects/`.
3. Verify scan completes, stars materialize, observatory shows real numbers, mission spawn works against an installed CLI runtime, audit log persists, retention sweeper runs.
4. Document results in `docs/ACCEPTANCE.md`. Tag `v1.0.0`.

## Saved memory pointers

In `~/.claude/projects/c--Users-gabeb-projects-project-andromeda/memory/`:

- `MEMORY.md` — index (still points at the original `project andromeda` repo at the top — append a pointer to this monorepo on next memory write).
- `reference_handoff_doc.md` — the original repo's HANDOFF pointer.
- `project_andromeda.md` — orientation for the original repo.
- `feedback_parallel_agent_strategy.md` — collision lessons from the original build (Round 3/5/6). The monorepo's disjoint-package + orchestrator-managed-staging pattern superseded those concerns; zero collisions in the inception session.

## Operational notes for the next session

- **Always check `git log --oneline -10` first.**
- **Verification gate per commit:** `npm run verify` (typecheck + color-check + vitest).
- **Co-Authored-By trailer** on every agent commit.
- **No hardcoded colors** outside `packages/shared/src/design/tokens.ts` and `material-recipes.ts`. CI fails otherwise.
- **WebGL2 only.** No `three/webgpu` imports anywhere. No `navigator.gpu`. ADR 0002 documents the decision.
- **Renderer imports from `@andromeda/usage/views`**, not the package barrel — the data layer pulls in node:fs which vite cannot bundle for the renderer.
- **Vite/Vitest aliases use regex form** (`/^@andromeda/<name>/(.*)$/`) so deep subpaths resolve correctly.
- **Performance numbers are dev-box headroom**, not production budgets; the 2x grace factor in `tests/perf/measureMs.ts` covers CI noise.
