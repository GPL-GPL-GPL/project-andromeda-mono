Back to master plan: [docs/master-plan.md](../../master-plan.md)

# Phase 2: Galaxy Renderer MVP (WebGL2)

## Objective

Build the first usable galaxy map as a WebGL2 Three.js renderer where selected projects materialize as readable mechanical star systems and infrastructure realms stay soft/tron-like. Per ADR 0002, WebGL2 is the only renderer; the diagnostic screen handles the rare case of a context creation failure.

## Numbered Steps

30. Build full-screen Three.js scene as the first screen, not a landing page.
31. Use WebGL2 rendering (`THREE.WebGLRenderer` with a probed `getContext("webgl2")` check).
32. Do not implement a WebGL1 fallback.
33. Show a clear diagnostic screen when WebGL2 is unsupported or context creation fails.
34. Treat the three.js procedural-galaxy and post-bloom examples as loose visual references, not clone targets.
35. Add camera controls, keyboard navigation, focus, pan, zoom, reset, minimap.
36. Render Agent Home Realm as central soft/tron infrastructure world.
37. Render Project Catalog Realm as searchable orbital archive/gate.
38. Render selected projects as mechanical stars/worlds.
39. Keep dormant projects out of primary galaxy space.
40. Map LOC to world radius using clamped logarithmic scaling.
41. Map file count to surface density using procedural panels, lights, craters, scaffolds, stations.
42. Add LOD tiers for distant stars, focused stars, and inspected worlds.
43. Add stable layout persistence so existing stars never reshuffle.
44. Add deterministic placement for newly selected projects.
45. Add hover, selection rings, labels, and detail overlays.
46. Add semantic token bindings for all materials, lights, fog, overlays, minimap states, labels, rings, route effects, shader uniforms, and CSS through `MaterialRecipe` adapters.
47. Add renderer diagnostics panel: FPS, draw calls, memory, selected object.
48. Add canvas pixel checks to prevent blank renderer regressions.

## Acceptance Criteria

Select/deselect project changes galaxy materialization without losing layout/history. Unsupported WebGL2 environments get a useful diagnostic instead of a broken canvas.

## Package ownership

`packages/renderer` owns:
- `webgl2Diagnostics.ts` — `WebGl2SupportProbe`, `WebGl2SupportReport`, `Webgl2DiagnosticScreen` React component.
- `galaxy/scene.ts` — `GalaxyScene` interface and `WebglGalaxyScene` implementation backed by `WebGLRenderer`.
- `galaxy/camera.ts` — orbit + pan + zoom + keyboard navigation.
- `galaxy/lod.ts` — distance + viewport-coverage classifier, instance budgets.
- `galaxy/minimap.ts` — 2D projection panel.
- `galaxy/realms/agentHomeRealm.ts` — core + halo + memory mist sublayers.
- `galaxy/realms/projectStarRealm.ts` — mechanical world geometry.
- `galaxy/overlays/` — six overlay renderers (mission, worker, collision, memory, usage, review).
- `materials/recipeMaterial.ts` — wraps `ThreeMaterialRecipeAdapter.createStandardMaterial`.
- `materials/instancedRecipeMaterial.ts` — instanced mesh sharing recipe with per-instance color slot.
- `materialAdapter.ts` — `ThreeMaterialRecipeAdapter` resolves `MaterialRecipe` to `MeshStandardMaterial` / `ShaderMaterial`.

## WebGL2 contract

`WebGl2SupportProbe.probe(canvas?: HTMLCanvasElement): WebGl2SupportReport` runs synchronously (unlike the original WebGPU adapter probe which had to await `requestAdapter`). Logic:
1. Check `typeof window === "undefined"` → return `status: "no-dom"`.
2. Use the supplied canvas or create a transient one and call `getContext("webgl2", { antialias: true, powerPreference: "high-performance" })`.
3. If `null`, return `status: "missing-webgl2"`.
4. If non-null, read extension list, max texture size, max instanced draw count via `getParameter`. Return `status: "supported"` with capabilities.
5. If `getContext` throws, return `status: "init-failure"` with `reason`.

`WebglGalaxyScene.mount` constructs `new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" })`. `WebGLRenderer` itself probes the runtime and falls back to WebGL1 internally — so the explicit `getContext("webgl2")` probe runs first to gate the diagnostic screen, and the renderer is constructed only once we know WebGL2 is available.

## Stars from project data

`scene.setStars(stars)` diffs against current state, retiring removed stars (instance scale → 0) without reshuffling and adding new ones at deterministic positions from `LayoutSeed.seedHash`. LOC → radius via clamped log scaling (`clamp(log10(loc + 1) * 4, 1.5, 30)`). Surface density derived from file count → panel count.

## Token discipline

Every renderer color flows through `readDesignTokenValue("...")` or a `MaterialRecipe`. Shaders consume named uniforms set by `ThreeMaterialRecipeAdapter`. The color check fails if a hex/named color literal appears outside `packages/shared/src/design/tokens.ts` or `material-recipes.ts`.
