Back to master plan: [docs/master-plan.md](../../master-plan.md)

# Phase 1: Catalog And Persistence

## Objective

Discover every top-level project under `C:\Users\gabeb\projects`, extract enough metadata to drive both the catalog UI and the galaxy renderer, and persist scans/selections/layouts/events in a local SQLite database.

## Numbered Steps

11. Implement top-level project discovery under `C:\Users\gabeb\projects`.
12. Exclude Andromeda's own app-data/cache directories.
13. Detect Git state, branch, dirty files, remotes, latest commit, commit count.
14. Detect stacks from `package.json`, `pyproject.toml`, `Cargo.toml`, `README`, lockfiles, source extensions.
15. Count files using ignore rules for `.git`, `node_modules`, `dist`, `build`, `out`, `.next`, `target`, virtualenvs, caches, vendored deps.
16. Count LOC by language and total LOC using the same ignore policy.
17. Parse package scripts and infer dev commands.
18. Detect likely local URLs from common dev scripts and config.
19. Extract README summary locally.
20. Create SQLite schema for catalog entries, scans, settings, events, selected stars, layouts, actions, growth snapshots.
21. Store scan snapshots append-only.
22. Build catalog refresh service with progress events.
23. Build search/filter/sort model.
24. Implement selected-as-star, pinned, dormant, hidden, and archived states.
25. Add bulk select/deselect and pinned favorites.
26. Build catalog UI with dense operational table (renderer-side, in `apps/desktop`).
27. Add project detail drawer.
28. Add project actions: open folder, terminal, editor, local URL, git origin, run dev command.
29. Add safety gates around executable project actions.

## Acceptance Criteria

Every top-level folder appears in the catalog unless explicitly hidden. Selections, layouts, and events survive an app restart.

## Package ownership

- `packages/catalog` — scanner, sql.js bootstrap + schema migrations, repos (catalog/scans/settings/events/layouts), refresh service, project actions, safety policy.
- `apps/desktop/src/main` — IPC handlers exposing catalog services to the renderer.
- `apps/desktop/src/renderer` — catalog UI: table, detail drawer, action buttons.

## Detector contract

Each detector exposes `detect(projectPath: string): Promise<DetectorResult>`. Detectors are pure (no mutation), idempotent, and never throw on missing files. Composed by `CatalogScanner` which fans out per project and aggregates into a `ProjectCatalogEntry`.

Detectors:

- `GitDetector` — branch, commit, dirty state, remote URL, commit count.
- `StackDetector` — language/framework signals from manifest files and source extensions.
- `FileCountDetector` + `LineCountDetector` — share an ignore policy; LOC bucketed by language.
- `DevScriptDetector` — `package.json` scripts plus heuristics for `pnpm dev`, `npm run dev`, `cargo run`, etc.
- `LocalUrlDetector` — peeks `vite.config.*`, `next.config.*`, env files, common port heuristics.
- `ReadmeSummaryDetector` — first paragraph of `README.md`/`README.mdx`.

## Persistence

`CatalogDatabase` wraps `sql.js`. Schema versions managed by `appliedMigrations(currentVersion)`. Repos:

- `CatalogEntryRepo`, `ScanSnapshotRepo` (append-only), `SettingsRepo`, `EventRepo`, `SelectedStarRepo`, `LayoutSeedRepo`, `ProjectActionRepo`, `GrowthSnapshotRepo`.

`CatalogRefreshService` orchestrates scan + diff + persist + event emission. Progress events surface to the renderer over IPC.

## Safety policy

`SafetyPolicySource` produces a `SafetyPolicy` from settings. Action runner enforces:
- Allowed paths (whitelist of project roots + `appdata`).
- Denied commands (rm -rf, force-push to main, etc.).
- Approval thresholds (per-action risk tier).
- Network policy (deny outbound by default for sandboxed actions).
