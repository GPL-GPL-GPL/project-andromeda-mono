import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Points,
  PointsMaterial,
  RingGeometry,
  TorusGeometry,
  type Material
} from "three";

import type { GalaxyPosition, MaterialRecipe } from "@andromeda/shared/domain/types";
import { getColorDesignToken } from "@andromeda/shared/design/tokens";

import { ThreeMaterialRecipeAdapter } from "../materialAdapter";

export interface AgentHomeCoreLayer {
  readonly center: GalaxyPosition;
  readonly radius: number;
  readonly coreColorTokenPath: string;
}

export interface AgentHomeHaloLayer {
  readonly innerRadius: number;
  readonly outerRadius: number;
  readonly haloColorTokenPath: string;
}

export interface AgentHomeMemoryMistLayer {
  readonly extentRadius: number;
  readonly densityFactor: number;
  readonly mistColorTokenPath: string;
}

export interface AgentHomeRealmDescription {
  readonly id: "agent-home";
  readonly core: AgentHomeCoreLayer;
  readonly halo: AgentHomeHaloLayer;
  readonly memoryMist: AgentHomeMemoryMistLayer;
}

export interface AgentHomeRealm {
  describe(): AgentHomeRealmDescription;
  attach(parent: object): void;
  detach(): void;
}

const DEFAULT_CORE_RADIUS = 6;
const DEFAULT_CORE_DETAIL = 2;
const DEFAULT_HALO_INNER_RATIO = 1.4;
const DEFAULT_HALO_OUTER_RATIO = 2.6;
const DEFAULT_HALO_SEGMENTS = 64;
const DEFAULT_MIST_EXTENT_RATIO = 4.5;
const DEFAULT_MIST_BASE_PARTICLES = 240;
const DEFAULT_MIST_DENSITY_FACTOR = 1;
const DEFAULT_MIST_PARTICLE_SIZE = 0.45;
const DEFAULT_CORE_ROTATION_RATE = 0.18;
const DEFAULT_HALO_ROTATION_RATE = -0.04;
const DEFAULT_MIST_ROTATION_RATE = 0.06;

const AGENT_HOME_CORE_RECIPE: MaterialRecipe = {
  id: "agent-home-core",
  baseColorToken: "galaxyRealms.agentHomeCore",
  emissiveColorToken: "galaxyRealms.agentHomeCore",
  metalness: 0.18,
  roughness: 0.34,
  opacity: 1,
  glowIntensity: 1.6,
  shaderUniformTokens: {
    uCoreColor: "galaxyRealms.agentHomeCore"
  }
};

const AGENT_HOME_HALO_RECIPE: MaterialRecipe = {
  id: "agent-home-halo",
  baseColorToken: "galaxyRealms.agentHomeHalo",
  emissiveColorToken: "galaxyRealms.agentHomeHalo",
  metalness: 0,
  roughness: 0.9,
  opacity: 0.32,
  glowIntensity: 1.2,
  shaderUniformTokens: {
    uHaloColor: "galaxyRealms.agentHomeHalo"
  }
};

export interface AgentHomeRealmOptions {
  readonly center?: GalaxyPosition;
  readonly coreRadius?: number;
  readonly haloInnerRatio?: number;
  readonly haloOuterRatio?: number;
  readonly mistExtentRatio?: number;
  readonly mistDensityFactor?: number;
}

interface DisposableMaterial {
  dispose(): void;
}

interface DisposableGeometry {
  dispose(): void;
}

function disposeMaterial(material: Material | readonly Material[] | null | undefined): void {
  if (material === null || material === undefined) {
    return;
  }
  if (Array.isArray(material)) {
    for (const entry of material) {
      (entry as unknown as DisposableMaterial).dispose();
    }
    return;
  }
  (material as unknown as DisposableMaterial).dispose();
}

function disposeGeometry(geometry: BufferGeometry | null | undefined): void {
  if (geometry === null || geometry === undefined) {
    return;
  }
  (geometry as unknown as DisposableGeometry).dispose();
}

function buildMistGeometry(extent: number, particleCount: number): BufferGeometry {
  const positions = new Float32Array(particleCount * 3);
  // Deterministic toroidal scatter: golden-ratio sweep + radius jitter via sin/cos.
  const phi = (Math.sqrt(5) - 1) * 0.5; // ~0.618
  const minorRadius = extent * 0.32;
  const majorRadius = extent * 0.78;
  for (let index = 0; index < particleCount; index += 1) {
    const u = (index * phi) % 1;
    const v = ((index * 7) % particleCount) / particleCount;
    const theta = u * Math.PI * 2;
    const psi = v * Math.PI * 2;
    const r = majorRadius + Math.cos(psi) * minorRadius * (0.6 + 0.4 * Math.sin(theta * 3));
    const x = Math.cos(theta) * r;
    const z = Math.sin(theta) * r;
    const y = Math.sin(psi) * minorRadius * 0.45;
    positions[index * 3] = x;
    positions[index * 3 + 1] = y;
    positions[index * 3 + 2] = z;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  return geometry;
}

export class DefaultAgentHomeRealm implements AgentHomeRealm {
  private readonly group: Group;
  private readonly coreMesh: Mesh;
  private readonly haloMesh: Mesh;
  private readonly mistPoints: Points;
  private readonly coreGeometry: BufferGeometry;
  private readonly haloGeometry: BufferGeometry;
  private readonly distantHaloGeometry: BufferGeometry;
  private readonly mistGeometry: BufferGeometry;
  private readonly coreMaterial: Material;
  private readonly haloMaterial: Material;
  private readonly mistMaterial: Material;
  private readonly description: AgentHomeRealmDescription;
  private parent: Object3D | null = null;
  private disposed = false;

  public constructor(
    options: AgentHomeRealmOptions = {},
    adapter: ThreeMaterialRecipeAdapter = new ThreeMaterialRecipeAdapter()
  ) {
    const center = options.center ?? { x: 0, y: 0, z: 0 };
    const coreRadius = options.coreRadius ?? DEFAULT_CORE_RADIUS;
    const haloInnerRatio = options.haloInnerRatio ?? DEFAULT_HALO_INNER_RATIO;
    const haloOuterRatio = options.haloOuterRatio ?? DEFAULT_HALO_OUTER_RATIO;
    const mistExtentRatio = options.mistExtentRatio ?? DEFAULT_MIST_EXTENT_RATIO;
    const mistDensityFactor = options.mistDensityFactor ?? DEFAULT_MIST_DENSITY_FACTOR;

    const haloInnerRadius = coreRadius * haloInnerRatio;
    const haloOuterRadius = coreRadius * haloOuterRatio;
    const mistExtentRadius = coreRadius * mistExtentRatio;
    const particleCount = Math.max(
      8,
      Math.floor(DEFAULT_MIST_BASE_PARTICLES * Math.max(0.05, mistDensityFactor))
    );

    this.description = {
      id: "agent-home",
      core: {
        center,
        radius: coreRadius,
        coreColorTokenPath: AGENT_HOME_CORE_RECIPE.baseColorToken
      },
      halo: {
        innerRadius: haloInnerRadius,
        outerRadius: haloOuterRadius,
        haloColorTokenPath: AGENT_HOME_HALO_RECIPE.baseColorToken
      },
      memoryMist: {
        extentRadius: mistExtentRadius,
        densityFactor: mistDensityFactor,
        mistColorTokenPath: "galaxyRealms.memoryGraphMist"
      }
    };

    const group = new Group();
    group.name = "agent-home-realm";
    group.position.set(center.x, center.y, center.z);

    // Core: faceted icosahedron driven by core recipe (emissive glow tint).
    this.coreGeometry = new IcosahedronGeometry(coreRadius, DEFAULT_CORE_DETAIL);
    this.coreMaterial = adapter.createStandardMaterial(AGENT_HOME_CORE_RECIPE);
    const coreMesh = new Mesh(this.coreGeometry, this.coreMaterial);
    coreMesh.name = "agent-home-core";
    group.add(coreMesh);
    this.coreMesh = coreMesh;

    // Halo: thin torus ring, additive-blended translucent halo material.
    this.haloGeometry = new TorusGeometry(
      (haloInnerRadius + haloOuterRadius) * 0.5,
      Math.max(0.05, (haloOuterRadius - haloInnerRadius) * 0.18),
      24,
      DEFAULT_HALO_SEGMENTS
    );
    const haloParams = adapter.toMeshStandardMaterialParameters(AGENT_HOME_HALO_RECIPE);
    const haloMaterial = new MeshStandardMaterial({
      ...haloParams,
      depthWrite: false,
      blending: AdditiveBlending
    });
    this.haloMaterial = haloMaterial;
    const haloMesh = new Mesh(this.haloGeometry, haloMaterial);
    haloMesh.name = "agent-home-halo";
    haloMesh.rotation.x = Math.PI / 2;
    group.add(haloMesh);
    this.haloMesh = haloMesh;

    // Distance-sustained outer halo ring (RingGeometry) — keeps the soft glow visible from far out.
    const distantHaloGeometry = new RingGeometry(haloOuterRadius * 1.05, haloOuterRadius * 1.45, DEFAULT_HALO_SEGMENTS);
    const distantHaloMesh = new Mesh(distantHaloGeometry, haloMaterial);
    distantHaloMesh.name = "agent-home-halo-distant";
    distantHaloMesh.rotation.x = Math.PI / 2;
    group.add(distantHaloMesh);
    // RingGeometry is owned by the realm and disposed alongside halo geometry; track it.
    this.distantHaloGeometry = distantHaloGeometry;

    // Memory mist: instanced point cloud / sprites distributed in a torus.
    this.mistGeometry = buildMistGeometry(mistExtentRadius, particleCount);
    const mistMaterial = new PointsMaterial({
      size: DEFAULT_MIST_PARTICLE_SIZE,
      transparent: true,
      depthWrite: false,
      opacity: 0.55,
      sizeAttenuation: true,
      color: new Color(getColorDesignToken(this.description.memoryMist.mistColorTokenPath).value)
    });
    (mistMaterial as unknown as { blending?: number }).blending = AdditiveBlending;
    this.mistMaterial = mistMaterial;
    const mistPoints = new Points(this.mistGeometry, mistMaterial);
    mistPoints.name = "agent-home-memory-mist";
    group.add(mistPoints);
    this.mistPoints = mistPoints;

    this.group = group;
  }

  public describe(): AgentHomeRealmDescription {
    return this.description;
  }

  public attach(parent: object): void {
    if (this.disposed) {
      throw new Error("AgentHomeRealm.attach: realm has been disposed.");
    }
    if (!(parent instanceof Object3D)) {
      throw new Error("AgentHomeRealm.attach: parent must be a THREE.Object3D.");
    }
    if (this.parent !== null && this.parent !== parent) {
      this.parent.remove(this.group);
    }
    parent.add(this.group);
    this.parent = parent;
  }

  public detach(): void {
    if (this.parent !== null) {
      this.parent.remove(this.group);
      this.parent = null;
    }
  }

  public update(deltaSeconds: number): void {
    if (this.disposed) {
      return;
    }
    const dt = Number.isFinite(deltaSeconds) && deltaSeconds > 0 ? deltaSeconds : 0;
    this.coreMesh.rotation.y += dt * DEFAULT_CORE_ROTATION_RATE;
    this.coreMesh.rotation.x += dt * DEFAULT_CORE_ROTATION_RATE * 0.5;
    this.haloMesh.rotation.z += dt * DEFAULT_HALO_ROTATION_RATE;
    this.mistPoints.rotation.y += dt * DEFAULT_MIST_ROTATION_RATE;
  }

  public getGroup(): Group {
    return this.group;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.detach();
    disposeGeometry(this.coreGeometry);
    disposeGeometry(this.haloGeometry);
    disposeGeometry(this.distantHaloGeometry);
    disposeGeometry(this.mistGeometry);
    disposeMaterial(this.coreMaterial);
    disposeMaterial(this.haloMaterial);
    disposeMaterial(this.mistMaterial);
    this.disposed = true;
  }
}
