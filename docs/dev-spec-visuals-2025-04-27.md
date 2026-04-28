# Visuals Round — Parallel Agent Development Spec

**Date:** 2026-04-27
**Status:** Re-reviewed against `main` after codex commit `18089a0 chore: align runtime and galaxy cleanup`. **Ready to spawn.** Baseline `npm run verify` clean (300/300 across 70 files).
**Plan file (mirror):** `~/.claude/plans/within-andromeda-mono-can-tidy-rose.md`

---

## Goal

Ship five visible improvements:

1. Layout-pane standard: every parameter gets a hover description; description card opens to the **right** of the panel (not at cursor).
2. FPS counter overlay.
3. Home planet label.
4. Smoother spheres (home + project stars + halos).
5. Per-ship orbital planes with slow drift.

…plus the schema/UX foundation for **model-tier agent visuals** (Haiku/Sonnet/Opus differentiation) so future model selection has a place to land.

### Acceptance criteria

- Every parameter in the layout adjuster has a matching `LAYOUT_PARAM_DESCRIPTIONS` entry; hovering any control updates a sticky card pinned to the right of the panel.
- FPS counter visible top-right of canvas; updates ~once per second.
- Home anchor labeled "andromeda · home" via the existing star-label projection path.
- Spheres at icosahedron detail 3 (1280 tris each) — visibly rounder than detail 1-2.
- Three concurrent agents on the same planet trace three distinct precessing orbital arcs.
- Composer has a model-tier dropdown (Haiku/Sonnet/Opus); the chosen tier reaches the SDK call. Visual differentiation per tier is the next round.

---

## Lane decomposition

```
Lane 0  ── Layout-pane standard: hover descriptions (right-of-pane card)   (~150 LOC, renderer-only)
Lane 1  ── FPS counter overlay                                              (~80 LOC, renderer-only)
Lane 2  ── Scene visual polish (home tag + spheres + orbital planes)        (~250 LOC + 1 layout param)
Lane 3a ── Model-tier schema + composer dropdown                            (~200 LOC)
Lane 3b ── Adapter wires the model into SDK                                 (~50 LOC, after 3a)
Lane 4  ── Model-tier scene visuals  (FUTURE ROUND, not in this spec)
```

Total fresh code: ~580-730 LOC. Disjoint enough that lanes 0/1/3a can run fully concurrently against `main`. Lane 2 has a soft dep on Lane 0. Lane 3b has a hard dep on Lane 3a.

---

## Lane 0 — Layout-pane hover description standard

### Scope

Every parameter in the layout adjuster gets a hover description rendered in a sticky card pinned to the right of the panel. Establish this as a project standard: every new layout parameter must ship with a matching description entry.

### File boundary

Allowed:
- `apps/desktop/src/renderer/app/LayoutAdjusterPanel.tsx`
- `apps/desktop/src/renderer/app/layoutSettings.ts` (export new `LAYOUT_PARAM_DESCRIPTIONS`)
- `apps/desktop/src/renderer/app/LayoutAdjusterPanel.test.tsx` (create if missing)

Must not modify: anything else.

### Dependencies

None.

### Expected LOC

~150.

### Design

Sticky description card pinned right of the panel:

```
┌ expanded panel ────────┐  ┌ description card ──────────┐
│ size                   │  │ ▸ Curve                    │
│   curve  [log10  ▾]    │  │                            │
│   multiplier  [1.6]    │  │ Math curve mapping a       │
│   min  [2]             │  │ project's LOC to its size. │
│   max  [8]             │  │ log10 compresses huge      │
│ ring distance          │  │ variance into a narrow     │
│   …                    │  │ band; linear keeps         │
│ decorations            │  │ proportions.               │
│   …                    │  │                            │
└────────────────────────┘  └────────────────────────────┘
```

- `position: absolute; left: <panel-right> + 12px; top: 12px;` in the same `andromeda-galaxy-container` parent the panel uses.
- Width 280px. Max-height = viewport - 24px so it scrolls if body is long.
- Single `activeDescription: { paramId: string } | null` state. Each input/select/dropdown row gains `onMouseEnter` + `onFocus` handlers. **Keep-last** semantics on `mouseleave` so the card is a stable read surface, not a flicker.
- Default content when state is null: "Hover any control for details."
- Card disappears when panel is collapsed (only renders inside the expanded JSX branch).
- Token-styled: `appChrome.panelSurface` background, `appChrome.panelBorder` border, `appChrome.textPrimary` body, JetBrains Mono uppercase title with `letter-spacing: 0.16em`.

### Description data shape

```ts
// apps/desktop/src/renderer/app/layoutSettings.ts (or sibling module)
export const LAYOUT_PARAM_DESCRIPTIONS = {
  "size.mode": {
    title: "Size curve",
    body: "Math curve mapping a project's LOC to its rendered size. log10 compresses huge LOC variance into a narrow band; linear keeps proportions raw; sqrt/cbrt sit between."
  },
  "size.multiplier": {
    title: "Size multiplier",
    body: "Final scale applied after the curve. Bigger = larger planets onscreen."
  },
  "size.min": {
    title: "Size min",
    body: "Floor — no planet renders smaller than this in world units."
  },
  "size.max": {
    title: "Size max",
    body: "Ceiling. Keep ≤ ~30 to avoid the focus camera saturating its [80, 900] clamp on big planets."
  },
  "size.powerExponent": {
    title: "Power exponent",
    body: "Used only when curve = power. 0.5 ≈ sqrt, 0.33 ≈ cbrt, 1.0 = linear, 2.0 = quadratic. Higher = more aggressive growth on big projects."
  },
  "ringDistance.mode": { title: "Ring curve", body: "..." },
  "ringDistance.multiplier": { title: "Ring multiplier", body: "..." },
  "ringDistance.min": { title: "Ring min", body: "..." },
  "ringDistance.max": { title: "Ring max", body: "..." },
  "ringDistance.powerExponent": { title: "Power exponent", body: "..." },
  "ringDistance.baseOffset": {
    title: "Ring base offset",
    body: "Constant added before scaling. Pushes the entire ring band outward by this many world units."
  },
  "decorations.haloShellMultiplier": {
    title: "Halo shell radius",
    body: "Selection halo's translucent atmosphere shell radius, as a multiple of the planet's radius."
  },
  "decorations.haloRingInnerMultiplier": {
    title: "Halo ring inner",
    body: "Inner radius of the bold yellow selection ring, relative to the planet."
  },
  "decorations.haloRingOuterMultiplier": {
    title: "Halo ring outer",
    body: "Outer radius of the same ring. Larger gap (vs inner) = thicker ring."
  },
  "decorations.shipSizeMultiplier": {
    title: "Ship body size",
    body: "Agent ship body size relative to its target planet's radius."
  },
  "decorations.shipSizeFloor": {
    title: "Ship size floor",
    body: "Minimum ship size in absolute world units. Keeps ships visible against tiny planets."
  },
  "decorations.shipOrbitBaseMultiplier": {
    title: "Orbit radius",
    body: "Distance from planet center to ship orbit, as a multiple of the planet's radius."
  },
  "decorations.shipOrbitIndexStep": {
    title: "Orbit stagger",
    body: "Additional orbit radius per concurrent ship at the same target. Spreads stacked agents apart."
  },
  "decorations.labelOffsetMultiplier": {
    title: "Label offset",
    body: "How far above each planet the floating label sits, in radii."
  },
  "decorations.focusTargetRadiusRatio": {
    title: "Focus zoom",
    body: "Apparent size when you click a planet. 0.18 = ~36% viewport fill. Lower = ship fills less; higher = closer zoom."
  },
  "backdrop.enabled": {
    title: "Backdrop on/off",
    body: "Master toggle for the parallax starfield behind the galaxy. Off renders against the flat shell color."
  },
  "backdrop.starCount": {
    title: "Backdrop star count",
    body: "How many parallax stars are sprayed across the backdrop. Range 0-3000. Higher = denser field."
  },
  "backdrop.brightness": {
    title: "Backdrop brightness",
    body: "Master brightness multiplier for the backdrop stars. Range 0-2 (1.0 = baseline)."
  },
  "backdrop.accentRatio": {
    title: "Accent ratio",
    body: "Fraction of backdrop stars rendered as bright accents (warm tinted). Range 0-0.4."
  },
  "backdrop.accentBrightness": {
    title: "Accent brightness",
    body: "Brightness multiplier specifically for the accent stars. Range 0-3."
  },
  "backdrop.distancePadding": {
    title: "Distance padding",
    body: "Extra world-space distance between camera and the nearest backdrop layer. Range 0-1200."
  },
  "backdrop.depthMultiplier": {
    title: "Depth multiplier",
    body: "How far the deepest backdrop layer sits beyond the nearest. Range 1-3 (1 = single shell, 3 = deep field)."
  },
  "backdrop.parallaxStrength": {
    title: "Parallax strength",
    body: "How much the backdrop drifts as the camera moves. 0 = locked, 1 = full parallax. Range 0-1."
  },
  "backdrop.seed": {
    title: "Backdrop seed",
    body: "Integer that fully determines the random star placement. Bump to reroll the field."
  }
} as const;
```

**Total entries:** 6 size-axis + 6 ring-axis + 9 decorations + 9 backdrop = ~30 entries. Codex's hardening pass added the backdrop section to the layout panel; without these descriptions Lane 0 would leave 9 controls undocumented and break the standard.

### The standard (codified)

> Every new parameter exposed in the layout adjuster MUST have a matching entry in `LAYOUT_PARAM_DESCRIPTIONS`. Any agent brief that adds a layout parameter must include the description text inline. Establish convention via PR review for now; lint-pass automation if it ever drifts.

### Verification

- `npm run verify` green.
- Manual: launch dev → expand panel → hover the curve dropdown → description card appears to the right with title + body. Move to multiplier → card updates. Collapse panel → card disappears.

### Agent brief (paste into mission composer or PR description)

> Add hover-description support to Andromeda Mono's `LayoutAdjusterPanel`. Two parts:
>
> (1) In `apps/desktop/src/renderer/app/layoutSettings.ts`, export `LAYOUT_PARAM_DESCRIPTIONS` — a `Record<string, { title: string; body: string }>` keyed on dotted paths matching the panel's data-control attributes (`"size.mode"`, `"decorations.haloShellMultiplier"`, `"backdrop.starCount"`, etc.). Populate every parameter the panel currently surfaces: size axis (mode, multiplier, min, max, powerExponent), ring distance axis (same five + baseOffset), the nine decoration fields (haloShell, haloRingInner, haloRingOuter, shipSize, shipSizeFloor, shipOrbitBase, shipOrbitIndexStep, labelOffset, focusTargetRadiusRatio), AND the nine backdrop fields codex added in `18089a0` (enabled, starCount, brightness, accentRatio, accentBrightness, distancePadding, depthMultiplier, parallaxStrength, seed). Each entry: ≤120-char title + 1-2 sentence body. Be specific about safe ranges (e.g. focusTargetRadiusRatio: 0.18 = ~36% viewport fill; backdrop ranges live in `BACKDROP_SETTING_LIMITS`).
>
> (2) In `LayoutAdjusterPanel.tsx`, add a sticky description card pinned to the right of the expanded panel: `position: absolute; left: <panel-right> + 24px; top: 12px;` in the same parent the panel uses; width 280px; max-height matches viewport-12px so it scrolls. Single `activeDescription: { paramId: string } | null` state. Wire `onMouseEnter` + `onFocus` on every input/select/dropdown row to set the active id; do NOT clear on mouseleave (keep-last makes the card a stable read surface, not a flicker). Default content when null: "Hover any control for details." Card uses tokens: `appChrome.panelSurface`, `appChrome.panelBorder`, `appChrome.textPrimary`, JetBrains Mono uppercase title with letter-spacing 0.16em. Card only renders inside the expanded JSX branch.
>
> Update `LayoutAdjusterPanel.test.tsx` (or create it) with a `renderToStaticMarkup` test that the expanded panel includes the default description copy. Don't add new dependencies. Don't touch scene.ts or any file outside the listed boundary.

---

## Lane 1 — FPS counter overlay

### Scope

Token-styled FPS readout pinned top-right of the galaxy canvas. Computes 1-second rolling average from `requestAnimationFrame` deltas; no Three.js coupling.

### File boundary

Allowed:
- `apps/desktop/src/renderer/app/FpsCounter.tsx` (create)
- `apps/desktop/src/renderer/app/FpsCounter.test.tsx` (create)
- `apps/desktop/src/renderer/app/App.tsx` (only mount inside `andromeda-galaxy-container`)

Must not modify: anything in `packages/` or anything else in `apps/desktop/`.

### Dependencies

None.

### Expected LOC

~80 (component ~50, test ~20, App.tsx wiring ~10).

### Verification

- `npm run verify` green.
- Manual: launch dev, observe FPS pill in top-right corner, value updates ~once per second, drops when many missions are spawned.

### Agent brief

> Add an FPS counter overlay to Andromeda Mono's galaxy view. Create `apps/desktop/src/renderer/app/FpsCounter.tsx` — a React component that runs its own `requestAnimationFrame` loop, tracks frame timestamps in a 60-sample ring buffer, computes a 1-second rolling FPS average, and renders a small pill: token-styled (`appChrome.controlSurface` background, `appChrome.textSecondary` text), JetBrains Mono, 0.7rem, top-right of its parent container (`position: absolute; top: 12px; right: 12px; z-index: 4`). Display format: `FPS 60` (pad to 2 digits, no decimals). Mount inside `apps/desktop/src/renderer/app/App.tsx` next to where `LayoutAdjusterPanel` is mounted (inside `andromeda-galaxy-container`). Write a `renderToStaticMarkup` test asserting the initial render shows a placeholder (`FPS --`). Don't touch scene.ts. Don't add dependencies.

---

## Lane 2 — Scene visual polish (home tag + spheres + orbital planes)

### Scope

Three coordinated improvements to scene.ts. Bundled because all three touch the same file and partitioning them creates merge collisions for zero benefit.

### File boundary

Allowed:
- `packages/renderer/src/galaxy/scene.ts`
- `packages/renderer/src/materials/instancedRecipeMaterial.ts` (only the project-star geometry detail bump)
- `apps/desktop/src/renderer/app/App.tsx` (only the existing `starLabels.map` block — render the home label specially)
- `apps/desktop/src/renderer/app/layoutSettings.ts` (only to ADD the new `shipOrbitDriftPeriodSec` parameter to `decorations`)
- `apps/desktop/src/renderer/app/LayoutAdjusterPanel.tsx` (only to ADD the new field row + its `LAYOUT_PARAM_DESCRIPTIONS` entry — follow the Lane 0 pattern)
- `apps/desktop/src/renderer/app/MissionsTab.tsx` (ONLY the `MergeDiscardPanel` sub-component — surface `pendingWorktreeFiles` per sub-spec 2D)

Must not modify: anything else.

### Dependencies

Soft dep on Lane 0: the Lane 2 brief says "if Lane 0 has merged, follow its pattern; otherwise add the description in the same shape and merge into Lane 0's record on resolution."

### Expected LOC

~270 (scene.ts ~180, materials ~10, App.tsx ~40, layoutSettings ~10, LayoutAdjusterPanel ~10, MissionsTab MergeDiscardPanel ~20, plus tests).

### Sub-spec 2A — Home planet label

- Extend `publishStarLabels` in scene.ts to include the home anchor as a synthetic entry: `starId: "__home__"`, `name: "andromeda"`.
- App.tsx's label renderer detects the sentinel and renders a two-line label (`andromeda` primary + `home` subtitle), styled with the existing JetBrains Mono uppercase pattern but at slightly larger size and brighter color (still tokenized).
- Position offset: `position.set(0, AGENT_HOME_RADIUS * 1.4, 0)`.

### Sub-spec 2B — Sphere subdivision

- `installAgentHome`: bump core from `IcosahedronGeometry(r, 1)` → `(r, 3)` (80 → 1280 tris). Bump halo from `(r, 2)` → `(r, 3)`.
- `createSelectionHalo`: bump shell from `IcosahedronGeometry(1, 2)` → `(1, 3)`.
- Project-star instanced geometry in `instancedRecipeMaterial.ts`: bump detail to 3.
- Total triangle budget: detail-3 × ~30 instances ≈ 38k tris. Well under budget.

### Sub-spec 2C — Per-ship orbital planes with drift

- `MissionShipRecord` gains: `planeNormal: Vector3`, `planeNormalTarget: Vector3`, `planeDriftStartedAtMs: number`, `planeDriftDurationMs: number` (~8000ms default).
- At spawn (`createMissionShip`), derive initial plane normal deterministically from `hash(missionId)`. Initialize target = current normal.
- Per frame in `advanceShipOrbit`: slerp current normal toward target by `easeInOutCubic(t)` where `t = (now - planeDriftStartedAtMs) / planeDriftDurationMs`. When `t >= 1`, pick a new random target normal and reset.
- Compute orbit position in a basis aligned with the current plane normal: pick orthogonal `right` via `cross(normal, worldUp)` (handle the degenerate normal-aligned-with-Y case), then `up = cross(normal, right)`. Orbit position = `center + cos(θ) * radius * right + sin(θ) * radius * up`.
- Result: 3 concurrent ships at the same planet trace 3 intersecting precessing arcs.
- New layout parameter: `decorations.shipOrbitDriftPeriodSec` (default 8.0). Add to `LAYOUT_PARAM_DESCRIPTIONS` with body explaining drift cadence.

### Sub-spec 2D — Surface `pendingWorktreeFiles` in the merge dialog

Codex's hardening pass added `pendingWorktreeFiles` to `WorktreeDiffSummary` + `MissionSummarizeWorktreeDiffResponsePayload` — a list of files that are dirty in the worktree but NOT yet committed to the mission branch (the merge sweep will roll them into a synthetic commit before the merge proceeds). The renderer's `MergeDiscardPanel` doesn't surface this list yet.

- In `MissionsTab.tsx`'s `MergeDiscardPanel`, when rendering the `summary` state, add a third file list under the existing committed-changes list: header "Pending in worktree (will be swept on Merge)", styled identically to the committed file list but tinted using `safetyStates.approvalRequired` for the row glyph so the user can tell at a glance that these are uncommitted.
- Cap the rendered count at 30 like the existing list, with the same "... and N more" overflow line.
- If `pendingWorktreeFiles.length === 0`, render nothing (no empty section).
- Test expectation: render the panel with `pendingWorktreeFiles: [{path: "foo.md", change: "modified"}]` and confirm the file path appears in the rendered markup.

### Verification

- `npm run verify` green. New tests in `scene.test.ts` for the orbital plane math (deterministic plane normal from missionId hash; orthonormal basis construction including the degenerate Y-aligned case).
- Manual: launch dev, materialize home, confirm "andromeda · home" label visible. Spheres noticeably rounder. Spawn 3 concurrent missions on same project — confirm 3 visibly distinct precessing arcs.

### Agent brief

> See `docs/dev-spec-visuals-2025-04-27.md` Lane 2. Make all four sub-changes (2A home label, 2B sphere subdivision, 2C per-ship orbital planes, 2D pendingWorktreeFiles in merge dialog) in one round, single coherent commit. Do NOT touch any file outside the listed file boundary. Orbital-plane math is the most error-prone — write `scene.test.ts` cases for plane-normal-from-missionId hash and orthonormal basis construction (especially the degenerate normal-parallel-to-Y case). Add a `decorations.shipOrbitDriftPeriodSec` parameter to layoutSettings (default 8.0), expose in LayoutAdjusterPanel decorations section, and add a `LAYOUT_PARAM_DESCRIPTIONS` entry following Lane 0's pattern. For sub-spec 2D, only modify the `MergeDiscardPanel` sub-component in MissionsTab.tsx — do not touch other parts of that file. Don't add new dependencies.

---

## Lane 3a — Model-tier schema + composer dropdown

### Scope

Add a `modelTier` field to `Mission`, expose it in the composer, surface it on the mission row.

### File boundary

Allowed:
- `packages/shared/src/domain/types.ts` (`WorkerModelTier = "haiku" | "sonnet" | "opus"`; `Mission.modelTier: WorkerModelTier`)
- `packages/runtime/src/missions/missionStore.ts` (`MissionCreateInput.modelTier`)
- `packages/shared/src/ipc/missionChannels.ts` (`MissionCreateRequestPayload.modelTier`)
- `apps/desktop/src/main/app/missionIpc.ts` (pass `modelTier` through `handleCreate`)
- `apps/desktop/src/renderer/app/MissionsTab.tsx` (composer dropdown + mission row meta tag)
- `apps/desktop/src/renderer/app/terminology.ts` (three new `modelTier:*` term entries)
- Every Mission test fixture in the codebase (add `modelTier: "sonnet"` defensively)

### Dependencies

None.

### Expected LOC

~200.

### Verification

- `npm run verify` green.
- Manual: spawn a mission, confirm chosen tier appears on the mission row's meta line.

### Agent brief

> See `docs/dev-spec-visuals-2025-04-27.md` Lane 3a. Add a `WorkerModelTier` discriminated string union to `packages/shared/src/domain/types.ts`: `"haiku" | "sonnet" | "opus"`. Default for new missions is `"sonnet"`. Thread it through `MissionCreateInput`, `MissionCreateRequestPayload`, the IPC `handleCreate`, the `InMemoryMissionStore.create`. Add a select dropdown to the composer in `MissionsTab.tsx` with three options labeled "Haiku — fast/cheap, good for context-watch", "Sonnet — balanced (recommended)", "Opus — slow/expensive, deepest reasoning". Add three `modelTier:*` entries to `terminology.ts`. Add a small `mission.modelTier` tag to the mission row's meta line, mono-spaced, between `mission.runtime` and `mission.role`. **Re-grep `tests` and `*.test.ts` files at fanout time** — codex's `18089a0` hardening pass added `lastTurnAt: null` to several Mission fixtures and may have added more by the time you spawn; ensure every Mission literal in the codebase gets `modelTier: "sonnet"` regardless of who created it. Do NOT touch the scene, the SDK adapter, or any file under `packages/renderer/`. Do NOT reintroduce broader runtime/provider strings (`WorkerRuntime` is intentionally narrowed to `"andromeda-agent"` only; `WorkerProvider` to `"anthropic"` only). Lane 3b will wire the model into the SDK call once your changes land.

---

## Lane 3b — Adapter wires the model into SDK

### Scope

Replace the hardcoded `claude-sonnet-4-6` model in `andromedaAgentAdapter.ts` with a tier→modelId mapping driven by `mission.modelTier`.

### File boundary

Allowed:
- `packages/runtime/src/runtime/adapters/andromedaAgentAdapter.ts`
- `packages/runtime/src/runtime/adapters/andromedaAgentAdapter.test.ts`

### Dependencies

**Hard dep on Lane 3a** (`mission.modelTier` must exist).

### Expected LOC

~50.

### Verification

- `npm run verify` green.
- Manual: spawn a mission with `modelTier: "haiku"`, confirm via DevTools/audit that the SDK's `unstable_v2_createSession({ model })` call uses the Haiku model id.

### Agent brief

> See `docs/dev-spec-visuals-2025-04-27.md` Lane 3b. In `packages/runtime/src/runtime/adapters/andromedaAgentAdapter.ts`, replace the `DEFAULT_MODEL = "claude-sonnet-4-6"` constant with a `MODEL_BY_TIER: Record<WorkerModelTier, string>` mapping: `haiku → "claude-haiku-4-5"`, `sonnet → "claude-sonnet-4-6"`, `opus → "claude-opus-4-7"`. In `spawn()`, use `MODEL_BY_TIER[mission.modelTier]` for the SDK session's `model` field. Add a unit test that constructs a mission with `modelTier: "haiku"` and asserts the fake SDK session factory was called with `model: "claude-haiku-4-5"`. Don't touch scene.ts, the IPC layer, or the composer.

---

## Merge / spawn order

**Recommended (zero-friction):**

```
T+0    Lane 0 alone
T+30m  Lane 0 merges → fan out Lane 1, Lane 2, Lane 3a concurrently
T+1h   Lanes 1, 2, 3a merge in any order
T+1h   Lane 3b spawns (after 3a merged)
T+1h15 Lane 3b merges
```

Friction cost: ~30 min of serialization upfront. Friction benefit: Lane 2's brief gets to literally cite the merged `LAYOUT_PARAM_DESCRIPTIONS` shape — no "hypothetical pattern" language.

**Recommended (max parallelism, accept some merge friction):**

```
T+0    Spawn Lane 0 + Lane 1 + Lane 2 + Lane 3a concurrently
T+30m  All four land; resolve any LayoutAdjusterPanel collision (Lane 0 vs Lane 2; trivial — different sub-trees)
T+30m  Lane 3b spawns
T+45m  Lane 3b merges
```

---

## Collision risk register

- **Test fixtures.** Lane 3a adds `modelTier: "sonnet"` to every Mission fixture. If Lane 1 or Lane 2 add new Mission fixtures, they must include `modelTier`. Mitigation: brief Lanes 1 & 2 to include `modelTier: "sonnet"` defensively in any new fixtures they create.
- **App.tsx.** Lane 1 adds an `<FpsCounter>` mount inside `andromeda-galaxy-container`; Lane 2 modifies the existing `starLabels.map` block in the same container. Different sub-regions of the same JSX tree — git auto-merges cleanly.
- **scene.ts dominance.** Lane 2 owns scene.ts. No other lane touches it. Zero collision risk if file boundary is honored.
- **LayoutAdjusterPanel.** Lane 0 adds the description-card scaffolding; Lane 2 adds one new field row + one description entry. Both are additive to a Record and an array. Auto-merge clean.
- **IPC channel additions.** Lane 3a adds a field to `MissionCreateRequestPayload`. Other lanes don't touch missionChannels.ts. Zero collision.

---

## Future Lane (not in this round)

**Lane 4 — Model-tier scene visuals.** Builds on 3a + 3b. Ship size scales by tier (haiku 0.6×, sonnet 1×, opus 1.4×), orbit speed inversely (haiku 1.4×, opus 0.7×), maybe tier-specific glyph (haiku = small dart, opus = chunkier shape). Touches scene.ts so should NOT run parallel with Lane 2 (collision). Schedule as a separate round once Lane 2 lands.

---

## Re-review checklist (executed against codex `18089a0`)

Re-run on 2026-04-27 after codex completed the hardening pass. All boxes resolved before this spec flipped to "Ready to spawn":

- [x] File-boundary list re-read against current `main`. Codex added a new file (`packages/renderer/src/galaxy/backdropSettings.ts`) and broadened the renderer barrel; no renames affect the lane boundaries. Lane 2's allow-list extended to include `MissionsTab.tsx`'s `MergeDiscardPanel` to support sub-spec 2D.
- [x] `WorkerRuntime` narrowed to `"andromeda-agent"`; `WorkerProvider` narrowed to `"anthropic"`. Spec already assumes single-runtime; Lane 3a's brief now warns explicitly not to reintroduce broader strings.
- [x] `LayoutAdjusterPanel.tsx` re-read — codex added a `"backdrop"` SectionKey with 9 controls. Lane 0's `LAYOUT_PARAM_DESCRIPTIONS` example and brief both extended to cover the 9 backdrop fields (see Lane 0).
- [x] `validMissionTransitions` table unchanged; matches the spec's assumptions (Lane 3a does not depend on the transition graph).
- [x] `andromedaAgentAdapter.ts` re-read — `DEFAULT_MODEL = "claude-sonnet-4-6"` still at line 22; structural shape (handles map, pump, sandbox config) intact. Lane 3b's `MODEL_BY_TIER` swap point unchanged.
- [x] `npm run verify` against `main` — 300/300 green across 70 files. Clean baseline.
