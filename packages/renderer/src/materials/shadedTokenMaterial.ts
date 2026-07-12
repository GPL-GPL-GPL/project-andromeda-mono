import {
  Color,
  ShaderMaterial,
  Vector3,
  type Blending,
  type Material,
  type Side
} from "three";

import type { MaterialRecipe } from "@andromeda/shared/domain/types";
import { getColorDesignToken } from "@andromeda/shared/design/tokens";

export interface ShadedTokenMaterialOptions {
  readonly depthWrite?: boolean;
  readonly blending?: Blending;
  readonly side?: Side;
  readonly rimStrength?: number;
  readonly surfaceDepth?: number;
  readonly mistStrength?: number;
  readonly bandFrequency?: number;
  readonly pulseStrength?: number;
}

const PLANET_VERTEX_SHADER = `
varying vec3 vNormal;
varying vec3 vViewDirection;
varying vec3 vObjectNormal;

void main() {
  mat4 worldMatrix = modelMatrix;

  #ifdef USE_INSTANCING
    worldMatrix = modelMatrix * instanceMatrix;
  #endif

  vec4 worldPosition = worldMatrix * vec4(position, 1.0);
  vec4 viewPosition = viewMatrix * worldPosition;

  vNormal = normalize(mat3(viewMatrix * worldMatrix) * normal);
  vViewDirection = normalize(-viewPosition.xyz);
  vObjectNormal = normalize(normal);

  gl_Position = projectionMatrix * viewPosition;
}
`;

const PLANET_FRAGMENT_SHADER = `
uniform vec3 uBaseColor;
uniform vec3 uRimColor;
uniform vec3 uMistColor;
uniform vec3 uLightDirection;
uniform float uGlowIntensity;
uniform float uOpacity;
uniform float uRoughness;
uniform float uMetalness;
uniform float uRimStrength;
uniform float uSurfaceDepth;
uniform float uMistStrength;
uniform float uBandFrequency;
uniform float uPulseStrength;
uniform float uTime;

varying vec3 vNormal;
varying vec3 vViewDirection;
varying vec3 vObjectNormal;

float ridgedSignal(vec3 p) {
  vec3 q = p * 3.1 + vec3(uTime * 0.035, -uTime * 0.025, uTime * 0.018);
  float a = sin(q.x * 2.3 + q.y * 1.7);
  float b = sin(q.y * 3.7 - q.z * 2.1);
  float c = sin(q.z * 4.1 + q.x * 1.3);
  return abs((a + b + c) / 3.0);
}

void main() {
  vec3 normal = normalize(vNormal);
  vec3 viewDirection = normalize(vViewDirection);
  vec3 lightDirection = normalize(uLightDirection);
  vec3 objectNormal = normalize(vObjectNormal);

  float litFace = max(dot(normal, lightDirection), 0.0);
  float wrappedLight = litFace * 0.58 + 0.42;
  float rim = pow(1.0 - max(dot(normal, viewDirection), 0.0), 2.2);
  float rimMask = smoothstep(0.18, 0.9, rim) * uRimStrength;
  float latitudeBand = sin(
    (objectNormal.y + objectNormal.x * 0.34 + uTime * 0.12) * uBandFrequency
  ) * 0.5 + 0.5;
  float longitudeBand = sin(
    atan(objectNormal.z, objectNormal.x) * 5.0 + objectNormal.y * 3.0 - uTime * 0.18
  ) * 0.5 + 0.5;
  float ridges = ridgedSignal(objectNormal);
  float surfaceMix = mix(latitudeBand, ridges, 0.42);
  float surfaceDetail = mix(
    1.0 - uSurfaceDepth * 0.22,
    1.0 + uSurfaceDepth * 0.24,
    surfaceMix * (1.0 - uRoughness * 0.28)
  );
  float metalLift = 1.0 + uMetalness * 0.18;
  float pulse = sin(uTime * 1.7) * 0.5 + 0.5;
  float mistVein = smoothstep(0.58, 0.96, longitudeBand * ridges);

  vec3 shadedBase = uBaseColor * (0.24 + wrappedLight * 0.76) * surfaceDetail;
  vec3 mistBlend = mix(
    shadedBase,
    uMistColor,
    mistVein * uMistStrength * (0.28 + pulse * uPulseStrength)
  );
  vec3 rimBlend = mix(mistBlend, uRimColor * metalLift, rimMask * 0.38);
  vec3 glow = uRimColor * rimMask * uGlowIntensity * (0.28 + pulse * uPulseStrength);
  vec3 finalColor = rimBlend + glow;

  gl_FragColor = vec4(finalColor, uOpacity);
}
`;

export function createShadedTokenMaterial(
  recipe: MaterialRecipe,
  options: ShadedTokenMaterialOptions = {}
): ShaderMaterial {
  const material = new ShaderMaterial({
    uniforms: {
      ...resolveShaderUniformTokens(recipe),
      uBaseColor: { value: resolveTokenColor(recipe.baseColorToken) },
      uRimColor: { value: resolveTokenColor(recipe.emissiveColorToken ?? recipe.baseColorToken) },
      uMistColor: {
        value: resolveTokenColor(recipe.shaderUniformTokens.uMistColor ?? recipe.baseColorToken)
      },
      uLightDirection: { value: new Vector3(0.36, 0.72, 0.58).normalize() },
      uGlowIntensity: { value: recipe.glowIntensity },
      uOpacity: { value: recipe.opacity },
      uRoughness: { value: recipe.roughness },
      uMetalness: { value: recipe.metalness },
      uRimStrength: { value: options.rimStrength ?? 1 },
      uSurfaceDepth: { value: options.surfaceDepth ?? 0.36 },
      uMistStrength: { value: options.mistStrength ?? 0.16 },
      uBandFrequency: { value: options.bandFrequency ?? 8 },
      uPulseStrength: { value: options.pulseStrength ?? 0.18 },
      uTime: { value: 0 }
    },
    vertexShader: PLANET_VERTEX_SHADER,
    fragmentShader: PLANET_FRAGMENT_SHADER,
    transparent: recipe.opacity < 1,
    depthWrite: options.depthWrite ?? recipe.opacity >= 1
  });

  if (options.blending !== undefined) {
    material.blending = options.blending;
  }
  if (options.side !== undefined) {
    material.side = options.side;
  }

  return material;
}

export function setShadedTokenMaterialTime(
  material: Material | readonly Material[] | null | undefined,
  elapsedSeconds: number
): void {
  if (material === null || material === undefined) {
    return;
  }
  const materials = Array.isArray(material) ? material : [material];
  for (const entry of materials) {
    const uniform = (entry as unknown as {
      uniforms?: { uTime?: { value: number } };
    }).uniforms?.uTime;
    if (uniform !== undefined) {
      uniform.value = elapsedSeconds;
    }
  }
}

function resolveTokenColor(tokenPath: string): Color {
  return new Color(getColorDesignToken(tokenPath).value);
}

function resolveShaderUniformTokens(
  recipe: MaterialRecipe
): Record<string, { value: Color }> {
  return Object.fromEntries(
    Object.entries(recipe.shaderUniformTokens).map(([uniformName, tokenPath]) => [
      uniformName,
      { value: resolveTokenColor(tokenPath) }
    ])
  );
}
