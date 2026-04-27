# ADR 0001: Monorepo Foundation With npm Workspaces

## Status

Accepted

## Context

The original Andromeda build placed all phase code under `src/main/**`, `src/preload/**`, `src/renderer/**`, `src/shared/**` inside a single package. Phase isolation was directory-based but every phase wrote into shared parent directories (`src/main/persistence/`, `src/main/missions/`, `src/renderer/galaxy/`). Three out of seven implementation rounds collided on the staging area when parallel agents committed concurrently because `git status` and `git add` are repo-global, not directory-local.

The 1-year roadmap continues to dispatch parallel agents per phase. To avoid the recurring collision pattern and to make per-phase ownership concrete, the monorepo successor splits each major concern into its own workspace package.

## Decision

- Use npm workspaces (no new tooling — npm is already required by Electron + Vite).
- One package per phase or per concern:
  - `apps/desktop` — Electron app, IPC plumbing, window management, electron-builder config.
  - `packages/shared` — domain types, design tokens, material recipes, db schema, IPC channel contracts.
  - `packages/catalog` — Phase 1.
  - `packages/renderer` — Phase 2.
  - `packages/runtime` — Phases 3 and 4.
  - `packages/memory` — Phase 5.
  - `packages/usage` — Phase 6.
- Single root `tsconfig.base.json` defining strict compiler options and `@andromeda/*` path aliases. Each package has its own `tsconfig.json` extending the base with `include: ["src/**/*"]`.
- Single root `vitest.config.ts` defining the same path aliases plus the test-include glob across packages.
- Color check (`scripts/check-hardcoded-visuals.mjs`) walks the entire monorepo and only excepts `packages/shared/src/design/tokens.ts` and `material-recipes.ts`.
- Workspace dependency direction: `shared <- everything else <- desktop`. Cycles are forbidden.
- Cross-package writes happen at well-defined seams. Adding a method on a shared interface is a `packages/shared` write; consuming it is the consumer package's write. A phase implementation never reaches into another phase's package.

## Consequences

- Parallel agents own one package each. Their `git status` view is necessarily local to that package because their write set is local. The collision pattern from the original build is structurally eliminated — two agents writing into different packages cannot stage each other's files unless the orchestrator stages everything.
- Orchestrator-managed staging remains the recommended pattern for committing concurrent agent work, layered on top of the disjoint-package isolation.
- The root `package.json` carries the verification gate (`npm run verify`) and dispatches per-package builds via `-w @andromeda/<pkg>`.
- Each package's `package.json` declares its actual dependencies, including its dependency on `@andromeda/shared`. This makes the dependency graph explicit and reviewable.
- Adding a new package requires: a `package.json`, a `tsconfig.json` extending the base, a `src/index.ts` barrel, a path-alias entry in `tsconfig.base.json` and `vitest.config.ts`. ~60 lines of mechanical work.
