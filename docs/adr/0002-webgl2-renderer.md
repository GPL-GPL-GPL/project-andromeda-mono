# ADR 0002: WebGL2 Renderer With No WebGL1 Fallback

## Status

Accepted. Supersedes the original `project andromeda` ADR 0002 (`WebGPU-Only Renderer With No WebGL Fallback`).

## Context

The original Andromeda build committed to WebGPU exclusively, on the reasoning that procedural galaxy fidelity, shader-driven depth, and route effects required modern compute and instanced rendering. That ADR also rejected a WebGL fallback to avoid maintaining two divergent capability surfaces.

Two years later the practical picture is different:

- WebGL2 is universally available in Electron (every Chromium build since 56 ships it). The original "single-power-user with a recent desktop GPU" target trivially meets WebGL2.
- WebGPU support inside Electron remains gated behind feature flags on some Electron versions and is missing on others. The original repo's Phase 7 acceptance run hit `navigator.gpu === undefined` on a Windows laptop with current Electron, forcing a manual flag flip before launch.
- Three.js's `WebGLRenderer` plus instanced meshes, post-processing (UnrealBloomPass), and ShaderMaterial uniforms covers everything Andromeda's procedural galaxy actually needs: 50+ instanced star systems, animated route effects, hover/selection rings, particle fields, and minimap projection.
- The single-capability-surface argument flips in WebGL2's favor: keeping one stable surface that works in every Electron build is more valuable than the marginal compute capability of WebGPU for a 50-star scene.

## Decision

- The renderer targets WebGL2 exclusively. The Andromeda renderer constructs `THREE.WebGLRenderer` with `{ canvas, antialias: true, powerPreference: "high-performance" }` and verifies `canvas.getContext("webgl2") !== null` before mount.
- There is no WebGPU code path. The `three/webgpu` import is forbidden. The shader language is GLSL ES 3.00 (Three.js auto-targets it under WebGL2).
- There is no WebGL1 fallback. When `getContext("webgl2")` returns null or `WebGLRenderer` initialization throws, the renderer presents a clear diagnostic screen identifying the reason. It does not silently degrade.
- The diagnostic screen is part of Phase 2's acceptance, not optional polish.
- Material recipes consume semantic design tokens through `ThreeMaterialRecipeAdapter` (in `packages/renderer/src/galaxy/materialAdapter.ts`). Shaders read uniforms named in the recipe. No raw color literals appear outside `packages/shared/src/design/tokens.ts` and `packages/shared/src/design/material-recipes.ts`.

## Consequences

- Phase 2 (Galaxy Renderer MVP) and any later renderer work commit to a single capability surface.
- The diagnostic screen handles the rare case of a broken GPU driver or a WebGL2 context creation failure (e.g., context loss, GPU process crash). It is not the expected path.
- The original repo's `webgpuDiagnostics.ts` module is reauthored as `webgl2Diagnostics.ts` with the equivalent React diagnostic component, probing `getContext("webgl2")` and the `WEBGL_lose_context` extension instead of `navigator.gpu.requestAdapter()`.
- Material recipes and shader uniforms remain the only path from semantic tokens to GPU values; the hardcoded-visual-value checker enforces this at CI time.
- Existing `MaterialRecipe` definitions and the `ThreeMaterialRecipeAdapter` from the original repo port to WebGL2 unchanged — they consume `MeshStandardMaterial` / `ShaderMaterial`, both of which are WebGL-native classes.
