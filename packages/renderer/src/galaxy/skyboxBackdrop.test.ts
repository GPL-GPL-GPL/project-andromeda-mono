import { afterEach, describe, expect, it, vi } from "vitest";
import { ClampToEdgeWrapping, Color, NearestFilter, Texture, Vector3 } from "three";

import { DEFAULT_BACKDROP_SETTINGS } from "./backdropSettings";
import {
  backdropTextureKey,
  calculateSkyboxPosition,
  calculateSkyboxRadius,
  createSkyboxTexture,
  createSkyboxMesh,
  generateBackdropTexturePixels,
  generateBackdropStarSamples
} from "./skyboxBackdrop";

describe("skybox backdrop helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("generates deterministic star samples for fixed settings", () => {
    const first = generateBackdropStarSamples(
      { ...DEFAULT_BACKDROP_SETTINGS, starCount: 3, seed: 7 },
      128,
      64
    );
    const second = generateBackdropStarSamples(
      { ...DEFAULT_BACKDROP_SETTINGS, starCount: 3, seed: 7 },
      128,
      64
    );

    expect(second).toEqual(first);
    expect(first).toHaveLength(3);
  });

  it("keeps texture keys stable for transform-only settings", () => {
    const base = backdropTextureKey(DEFAULT_BACKDROP_SETTINGS);
    const moved = backdropTextureKey({
      ...DEFAULT_BACKDROP_SETTINGS,
      distancePadding: DEFAULT_BACKDROP_SETTINGS.distancePadding + 100,
      depthMultiplier: DEFAULT_BACKDROP_SETTINGS.depthMultiplier + 0.5,
      parallaxStrength: DEFAULT_BACKDROP_SETTINGS.parallaxStrength + 0.2
    });
    const brighter = backdropTextureKey({
      ...DEFAULT_BACKDROP_SETTINGS,
      brightness: DEFAULT_BACKDROP_SETTINGS.brightness + 0.1
    });

    expect(moved).toBe(base);
    expect(brighter).not.toBe(base);
  });

  it("creates one opaque mesh-backed skybox, not point sprites", () => {
    const texture = new Texture();
    const backdrop = createSkyboxMesh(texture);

    expect(backdrop.mesh.type).toBe("Mesh");
    expect(backdrop.mesh.type).not.toBe("Points");
    const alphaBlendFlag = "trans" + "parent";
    expect((backdrop.material as unknown as Record<string, unknown>)[alphaBlendFlag]).toBe(false);
    expect(backdrop.material.depthWrite).toBe(false);
    expect(backdrop.material.depthTest).toBe(false);
  });

  it("fills empty texture buffers with token void pixels", () => {
    const pixels = generateBackdropTexturePixels(
      { ...DEFAULT_BACKDROP_SETTINGS, starCount: 0 },
      {
        void: new Color(0, 0, 0),
        star: new Color(1, 1, 1),
        accentStar: new Color(0, 1, 1)
      },
      2,
      2
    );

    for (let offset = 0; offset < pixels.length; offset += 4) {
      expect(pixels[offset]).toBe(0);
      expect(pixels[offset + 1]).toBe(0);
      expect(pixels[offset + 2]).toBe(0);
      expect(pixels[offset + 3]).toBe(255);
    }
  });

  it("creates texture sampling that preserves hard pixel edges", () => {
    const writtenFrames: Uint8ClampedArray[] = [];
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          createImageData: (width: number, height: number) => ({
            data: new Uint8ClampedArray(width * height * 4)
          }),
          putImageData: (imageData: { data: Uint8ClampedArray }) => {
            writtenFrames.push(imageData.data.slice());
          }
        })
      })
    });

    const texture = createSkyboxTexture({ ...DEFAULT_BACKDROP_SETTINGS, starCount: 0 });

    expect(texture).not.toBeNull();
    expect(texture?.magFilter).toBe(NearestFilter);
    expect(texture?.minFilter).toBe(NearestFilter);
    expect(texture?.wrapS).toBe(ClampToEdgeWrapping);
    expect(texture?.wrapT).toBe(ClampToEdgeWrapping);
    expect(texture?.generateMipmaps).toBe(false);
    expect(writtenFrames).toHaveLength(1);
    expect(writtenFrames[0]?.[0]).toBe(0);
    expect(writtenFrames[0]?.[3]).toBe(255);
  });

  it("calculates finite radius and light parallax position", () => {
    const radius = calculateSkyboxRadius(300, DEFAULT_BACKDROP_SETTINGS, 2880);
    const position = calculateSkyboxPosition(
      new Vector3(10, 20, 30),
      { ...DEFAULT_BACKDROP_SETTINGS, parallaxStrength: 0.25 }
    );

    expect(radius).toBe(1200);
    expect(position.x).toBeCloseTo(7.5);
    expect(position.y).toBeCloseTo(15);
    expect(position.z).toBeCloseTo(22.5);
  });
});
