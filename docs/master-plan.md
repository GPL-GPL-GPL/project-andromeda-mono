# Andromeda Mono Build Spec

## Summary

Andromeda Mono is a local-first WebGL2 Electron workstation for one power user. It scans projects under `C:\Users\gabeb\projects`, lets selected projects become mechanical star systems, and runs policy-gated agent missions in isolated git worktrees.

The only live runtime is `andromeda-agent`, the product-level runtime backed by Anthropic's Claude Agent SDK. Runtime interfaces stay narrow and extensible, but the codebase carries no inactive CLI or provider-API runtime IDs.

## Package Boundaries

- `apps/desktop`: Electron main, preload, renderer shell, IPC wiring, recovery, retention, backup, and app-data path resolution.
- `packages/shared`: domain types, IPC contracts, database schema, design tokens, and material recipes.
- `packages/catalog`: project scanning, stack/git detection, refresh service, safety policy source, and project actions.
- `packages/renderer`: WebGL2 galaxy scene, camera, LOD, materials, realms, overlays, minimap, and diagnostics.
- `packages/runtime`: Anthropic SDK adapter, mission lifecycle, worktree management, sandbox policy, audit log, bridge orchestration, review bundles, and collision detection.
- `packages/memory`: local memory graph, deterministic embeddings, vector store, freshness tracking, context policy, local compaction, and retrieval evals.
- `packages/usage`: SDK usage event store, rollups, budgets, usage heat, and observatory views.

Dependency direction is `shared <- packages <- apps/desktop`. Cycles are forbidden.

## Fixed Product Decisions

- Renderer: WebGL2 only. If WebGL2 is unavailable, show a diagnostic screen.
- Runtime: `andromeda-agent` only, provider `anthropic` only.
- Mission model: every agent mission runs against an isolated git worktree and is merged back explicitly.
- Turn model: SDK sessions park in `awaiting` between turns; the user explicitly completes or discards.
- Memory: local deterministic embeddings and local compaction until SDK-backed compaction is intentionally added.
- Usage: usage infrastructure is forward-facing for SDK telemetry; it does not import old local session logs.
- Design: all colors flow through semantic design tokens and material recipes. No raw component colors.
- Visual balance: preserve 60/30/10 balance where practical.

## Core Interfaces

Defined in `packages/shared/src/domain/types.ts`:

- `WorkerRuntime = "andromeda-agent"`.
- `WorkerProvider = "anthropic"`.
- `RuntimeAdapter`: detect, spawn, stop, stream events, send follow-up prompts, collect artifacts, estimate cost, and describe capabilities.
- `Mission`: target star, prompt, runtime, role, sandbox, worktree path, status, event stream, review bundle, memory links, and last turn timestamp.
- `WorkerUnit`: runtime, provider, role, status, active mission/star, route, skills, control group, and safety policy.
- `AndromedaEvent`: append-only project, mission, runtime, usage, review, memory, and telemetry events.
- `DesignToken` and `MaterialRecipe`: semantic visual contracts consumed by CSS, React, and Three.js.

## Current Roadmap

1. Keep the catalog, renderer, runtime, memory, usage, recovery, retention, and persistence packages green under `npm run verify`.
2. Improve the Anthropic SDK mission loop: follow-ups, completion, worktree preview, merge, discard, audit feed, and crash recovery.
3. Expand SDK usage telemetry when the runtime exposes reliable token/cost details.
4. Promote local compaction to SDK-backed compaction only through the same runtime/provider discipline.
5. Package and acceptance-test the Windows desktop build.

## Acceptance

- `npm run verify` passes.
- `npm run -w @andromeda/desktop build` passes.
- A selected project can spawn an `andromeda-agent` mission, stream activity, park between turns, commit agent edits to the mission branch, preview committed and pending worktree files, and merge or discard explicitly.
- The renderer uses WebGL2 and token-backed materials only.
- No inactive runtime IDs or log-importer surfaces remain in code, tests, or docs.
