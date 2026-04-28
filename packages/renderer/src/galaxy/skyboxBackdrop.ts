import {
  BackSide,
  CanvasTexture,
  ClampToEdgeWrapping,
  Color,
  Mesh,
  MeshBasicMaterial,
  NearestFilter,
  SphereGeometry,
  Texture,
  Vector3
} from "three";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

import {
  DEFAULT_BACKDROP_SETTINGS,
  normalizeBackdropSettings,
  type BackdropSettings
} from "./backdropSettings";

export const SKYBOX_TEXTURE_WIDTH = 1024;
export const SKYBOX_TEXTURE_HEIGHT = 512;
export const SKYBOX_MIN_RADIUS = 1200;

export interface BackdropStarSample {
  readonly x: number;
  readonly y: number;
  readonly pixelRadius: number;
  readonly intensity: number;
  readonly accent: boolean;
}

export interface BackdropPalette {
  readonly void: Color;
  readonly star: Color;
  readonly accentStar: Color;
}

export interface SkyboxBackdropMesh {
  readonly mesh: Mesh;
  readonly geometry: SphereGeometry;
  readonly material: MeshBasicMaterial;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function backdropTextureKey(settings: BackdropSettings): string {
  const normalized = normalizeBackdropSettings(settings);
  return [
    normalized.enabled ? "1" : "0",
    normalized.starCount,
    normalized.brightness.toFixed(3),
    normalized.accentRatio.toFixed(3),
    normalized.accentBrightness.toFixed(3),
    normalized.seed
  ].join(":");
}

export function generateBackdropStarSamples(
  settings: BackdropSettings,
  width: number = SKYBOX_TEXTURE_WIDTH,
  height: number = SKYBOX_TEXTURE_HEIGHT
): readonly BackdropStarSample[] {
  const normalized = normalizeBackdropSettings(settings);
  if (!normalized.enabled || normalized.starCount === 0) {
    return [];
  }

  const random = seededRandom(normalized.seed);
  const samples: BackdropStarSample[] = [];
  for (let index = 0; index < normalized.starCount; index += 1) {
    const accent = random() < normalized.accentRatio;
    const baseIntensity = 0.38 + random() * 0.62;
    const accentBoost = accent ? normalized.accentBrightness : 1;
    const sizeRoll = random();
    samples.push({
      x: random() * width,
      y: random() * height,
      pixelRadius: accent && sizeRoll > 0.9 ? 1 : 0,
      intensity: clamp(baseIntensity * normalized.brightness * accentBoost, 0, 1),
      accent
    });
  }
  return samples;
}

export function createSkyboxMesh(texture: Texture): SkyboxBackdropMesh {
  const geometry = new SphereGeometry(1, 48, 24);
  const material = new MeshBasicMaterial({
    map: texture,
    side: BackSide,
    transparent: false,
    depthWrite: false,
    depthTest: false,
    fog: false
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = "skybox-backdrop";
  mesh.renderOrder = -1000;
  mesh.frustumCulled = false;
  return { mesh, geometry, material };
}

export function calculateSkyboxRadius(
  furthestProjectDistance: number,
  settings: BackdropSettings,
  maxRadius: number
): number {
  const normalized = normalizeBackdropSettings(settings);
  const raw = (Math.max(0, furthestProjectDistance) + normalized.distancePadding) *
    normalized.depthMultiplier;
  return clamp(raw, SKYBOX_MIN_RADIUS, maxRadius);
}

export function calculateSkyboxPosition(
  cameraPosition: Vector3,
  settings: BackdropSettings
): Vector3 {
  const normalized = normalizeBackdropSettings(settings);
  return cameraPosition.clone().multiplyScalar(1 - normalized.parallaxStrength);
}

function colorToByte(value: number): number {
  return Math.round(clamp(value, 0, 1) * 255);
}

function writePixel(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  color: Color,
  intensity: number
): void {
  if (x < 0 || x >= width || y < 0 || y >= height) {
    return;
  }
  const offset = (y * width + x) * 4;
  const clampedIntensity = clamp(intensity, 0, 1);
  pixels[offset] = colorToByte(color.r * clampedIntensity);
  pixels[offset + 1] = colorToByte(color.g * clampedIntensity);
  pixels[offset + 2] = colorToByte(color.b * clampedIntensity);
  pixels[offset + 3] = 255;
}

export function generateBackdropTexturePixels(
  settings: BackdropSettings,
  palette: BackdropPalette,
  width: number = SKYBOX_TEXTURE_WIDTH,
  height: number = SKYBOX_TEXTURE_HEIGHT
): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const voidR = colorToByte(palette.void.r);
  const voidG = colorToByte(palette.void.g);
  const voidB = colorToByte(palette.void.b);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    pixels[offset] = voidR;
    pixels[offset + 1] = voidG;
    pixels[offset + 2] = voidB;
    pixels[offset + 3] = 255;
  }

  const samples = generateBackdropStarSamples(settings, width, height);
  for (const sample of samples) {
    const x = Math.floor(sample.x);
    const y = Math.floor(sample.y);
    const color = sample.accent ? palette.accentStar : palette.star;
    writePixel(pixels, width, height, x, y, color, sample.intensity);
    if (sample.pixelRadius > 0) {
      writePixel(pixels, width, height, x - 1, y, color, sample.intensity * 0.72);
      writePixel(pixels, width, height, x + 1, y, color, sample.intensity * 0.72);
      writePixel(pixels, width, height, x, y - 1, color, sample.intensity * 0.72);
      writePixel(pixels, width, height, x, y + 1, color, sample.intensity * 0.72);
    }
  }
  return pixels;
}

function readBackdropPalette(): BackdropPalette {
  return {
    void: new Color(readDesignTokenValue("galaxyRealms.skyboxVoid")),
    star: new Color(readDesignTokenValue("galaxyRealms.skyboxStar")),
    accentStar: new Color(readDesignTokenValue("galaxyRealms.skyboxAccentStar"))
  };
}

export function createSkyboxTexture(
  settings: BackdropSettings = DEFAULT_BACKDROP_SETTINGS
): CanvasTexture | null {
  const documentRef = typeof document === "undefined" ? null : document;
  if (documentRef === null) {
    return null;
  }
  const canvas = documentRef.createElement("canvas");
  canvas.width = SKYBOX_TEXTURE_WIDTH;
  canvas.height = SKYBOX_TEXTURE_HEIGHT;
  const context = canvas.getContext("2d");
  if (context === null) {
    return null;
  }

  const pixels = generateBackdropTexturePixels(
    settings,
    readBackdropPalette(),
    canvas.width,
    canvas.height
  );
  const imageData = context.createImageData(canvas.width, canvas.height);
  imageData.data.set(pixels);
  context.putImageData(imageData, 0, 0);

  const texture = new CanvasTexture(canvas);
  texture.name = `skybox-backdrop:${backdropTextureKey(settings)}`;
  texture.magFilter = NearestFilter;
  texture.minFilter = NearestFilter;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}
