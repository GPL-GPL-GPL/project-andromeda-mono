# Skybox backdrop performance notes

**Audience:** Future agents tuning galaxy visuals.

**Status:** Living note. Update this when backdrop rendering changes.

---

## Outcome

The star wallpaper became much clearer and faster-feeling after the backdrop was treated as a single opaque skybox texture instead of a transparent 3D point field. The important win was not just "fewer objects"; it was removing every source of blur, blend cost, and accidental haze from the backdrop path.

## What worked

- Use one inward-facing skybox mesh with an opaque `MeshBasicMaterial`.
- Keep the backdrop as a background layer: `transparent: false`, `depthWrite: false`, `depthTest: false`, low render order, no point sprites.
- Source all colors from semantic tokens. The void/background color is `galaxyRealms.skyboxVoid`; base and accent stars are `galaxyRealms.skyboxStar` and `galaxyRealms.skyboxAccentStar`.
- Set the Three scene fallback background to `galaxyRealms.skyboxVoid` too. Otherwise loading, disabled, or failed texture states can still show the old shell surface haze.
- Generate texture pixels directly with `ImageData` instead of drawing anti-aliased canvas arcs. Exact pixel writes made stars visibly sharper and avoided per-star path drawing overhead.
- Use `NearestFilter` for both min and mag filtering, clamp wrapping, and no mipmaps. Linear filtering and mipmaps were enough to make tiny stars read as fuzzy.
- Keep texture regeneration keyed only to texture-affecting settings: enabled, star count, brightness, accent ratio, accent brightness, and seed. Distance, depth, and parallax should only update mesh transforms.
- Preserve deterministic seeded generation. It makes visual tuning repeatable and gives tests something stable to assert.

## Useful test coverage

- Empty star fields should fill the whole pixel buffer with the void token color and opaque alpha.
- Texture creation should assert nearest sampling, clamped wrapping, and mipmaps disabled.
- Texture keys should stay stable when only transform settings change.
- Scene tests should continue to assert the skybox path uses a mesh, not `Points`.

## Tuning guidance

- Prefer star count, brightness, accent ratio, and accent brightness as user-facing artistic controls.
- Prefer texture resolution and rare multi-pixel accent stars as clarity controls. Do not reintroduce transparent point clouds for sparkle.
- Keep parallax subtle. The backdrop can feel spatial without paying for real 3D stars.
- If clarity still needs improvement, add an explicit texture resolution or sharpness setting before adding more geometry.

## Anti-patterns to avoid

- Transparent point sprites for a dense static background.
- Canvas `arc()` stars for tiny pixels; anti-aliasing turns them soft.
- Hardcoded visual values outside design tokens.
- Rebuilding the texture when only camera-distance or parallax settings changed.
- Letting the scene background use a different token than the skybox void.
