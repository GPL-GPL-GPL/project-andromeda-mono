Back to master plan: [docs/master-plan.md](../../master-plan.md)

# Phase 7: Hardening, Release, And Polish

## Objective

Make the year-one release shippable: backups, recovery, retention, onboarding, accessibility, performance budgets, packaged Windows build, acceptance run.

## Numbered Steps

103. Run full regression suite on catalog, renderer, runtime, memory, and usage.
104. Add database backup/export/import.
105. Add crash recovery for interrupted missions.
106. Add corrupted DB recovery path.
107. Add app-data cleanup and artifact retention settings.
108. Add onboarding for first scan and first star selection.
109. Add accessibility pass for non-3D catalog/workstation controls.
110. Add performance budgets: scan time, renderer FPS, memory usage, mission event throughput.
111. Add packaged Windows build.
112. Add final acceptance run against all current projects in `C:\Users\gabeb\projects`.
113. Ship year-one release.

## Acceptance Criteria

Packaged Windows release launches, scans, persists, renders, recovers from expected failure modes, and passes the full acceptance suite (`docs/ACCEPTANCE.md`).

## Package ownership (cross-cutting)

- `apps/desktop/src/main/persistence/` — backup/import/export, integrity check, recovery service, retention sweeper.
- `apps/desktop/src/renderer/onboarding/` — three-step first-run wizard.
- `apps/desktop/src/renderer/a11y/` — keyboard nav for non-3D controls, ARIA live regions, focus management.
- `tests/perf/` — five-layer regression suite (scanner, embedding, rollup, scene.setStars, retrieval).
- `electron-builder.yml` — NSIS installer config; signs `apps/desktop/out/*` and bundles sql.js wasm.
- `docs/ACCEPTANCE.md` — manual acceptance checklist + result.

## Backup / recovery

`PersistenceBackup.export(targetPath)` writes `(catalog.db, memory.db, settings.json, audit-log.jsonl, manifest.json)` as a zip. `import(zipPath)` validates `manifest.json` schema, restores in a transaction.

`IntegrityCheck.verify()` runs `PRAGMA integrity_check` and walks key foreign keys. On corruption, `RecoveryService.attempt()` falls back to the most recent backup or rebuilds from scan snapshots.

`CrashRecoveryService` boots after `app.whenReady`, scans `MissionStore` and `EventLedger` for missions in `running` or `pending` states whose last event is older than 5 minutes, and transitions them to `cancelled` with reason `"interrupted"`. Orphaned worktrees (no matching mission) get cleaned up.

`RetentionSweeper` runs every 24h, deletes mission artifacts older than `settings.artifactTtlDays` (default 30), respects `pinned` flags.

## Onboarding

Three steps: (1) confirm scan target directory, (2) pick first project to materialize as a star, (3) pick a runtime preference. Stored in `settings.onboardingCompletedAt`.

## Accessibility

Non-3D controls (catalog table, mission UI, observatory views, command palette) get keyboard navigation, ARIA roles, focus rings (token: `appChrome.focusRing`), and `aria-live="polite"` regions for state changes. The 3D galaxy is decorative for AT users; the catalog table is the primary surface.

## Performance budgets

Per `tests/perf/measureMs.ts`, with a 2x grace factor for CI noise:

| Layer | Budget | Measured (dev box) |
|-------|--------|--------------------|
| `CatalogScanner.scanProject` | 100ms | 0.7-1.0ms |
| `embedder.embed(text)` | 50ms | 0.15-0.2ms |
| `usageRollup.compute` | 200ms | 0.4-0.5ms |
| `scene.setStars(50)` | 16.67ms (60fps frame) | 0.07-0.1ms |
| `retrievalEval.run` | 5s | 0.3-0.5s |

Regressions fail CI.

## Packaging

`electron-builder` config produces an NSIS Windows installer at `apps/desktop/out/installer/`. Installer bundles main + preload + renderer + sql.js wasm + design assets. Code signing scaffolding present (placeholder cert paths); not enabled by default.

## Acceptance

Manual run against `C:\Users\gabeb\projects` (the user's actual project tree). Verify: scan completes, stars materialize, observatory shows real-ish numbers, mission spawn works against a single CLI runtime (whichever is installed), audit log persists across restart, retention sweeper runs at 24h. Document results in `docs/ACCEPTANCE.md`. Tag `v1.0.0`.
