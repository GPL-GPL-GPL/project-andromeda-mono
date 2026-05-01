import {
  BoxGeometry,
  BufferGeometry,
  CircleGeometry,
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  Object3D,
  PointLight,
  Quaternion,
  SphereGeometry,
  Vector3,
  type Material
} from "three";

import type { LayoutSeed, MaterialRecipe, ProjectStar } from "@andromeda/shared/domain/types";
import { materialRecipes } from "@andromeda/shared/design/material-recipes";
import { getColorDesignToken } from "@andromeda/shared/design/tokens";

import { ThreeMaterialRecipeAdapter } from "../materialAdapter";

export interface ProjectStarRealmRenderInput {
  readonly stars: readonly ProjectStar[];
  readonly layoutSeed: LayoutSeed;
  readonly selectedStarId: string | null;
}

export interface ProjectStarRealmDescription {
  readonly id: "project-star-realm";
  readonly starCount: number;
  readonly selectedStarId: string | null;
}

export interface ProjectStarRealm {
  render(input: ProjectStarRealmRenderInput): ProjectStarRealmDescription;
  attach(parent: object): void;
  detach(): void;
}

// Per-planet decorative instances previously scaled with surfaceDensity:
// panels (12-56), craters (6-28), scaffolds (8-28), and point lights (4-16).
// With dozens of selected projects this creates thousands of matrices plus
// hundreds of dynamic lights. Keep the gates at zero for the desktop WebGL2
// shell; raise individual constants later only with a measured frame budget.
const PANEL_BASE_COUNT = 0;
const PANEL_MAX_COUNT = 0;
const LIGHT_BASE_COUNT = 0;
const LIGHT_MAX_COUNT = 0;
const CRATER_BASE_COUNT = 0;
const CRATER_MAX_COUNT = 0;
const SCAFFOLD_RING_BASE_COUNT = 0;
const SCAFFOLD_RING_MAX_COUNT = 0;
const PANEL_THICKNESS_RATIO = 0.04;
const PANEL_FACE_RATIO = 0.18;
const CRATER_RATIO = 0.12;
const SCAFFOLD_PIECE_RATIO = 0.05;
const LIGHT_INTENSITY_BASE = 0.6;
const LIGHT_DISTANCE_RATIO = 6;
const SCAFFOLD_RING_RATIO = 1.55;
const PANEL_OFFSET_RATIO = 1.02;
const CRATER_OFFSET_RATIO = 0.985;
const STAR_ROTATION_RATE = 0.04;
const SCAFFOLD_ROTATION_RATE = 0.12;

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

function pickRecipeForStar(star: ProjectStar): MaterialRecipe {
  const lifecycle = star.catalogEntry.lifecycle;
  if (lifecycle === "selected" || lifecycle === "pinned") {
    return materialRecipes.selectedProjectStar;
  }
  return materialRecipes.dormantProjectStar;
}

function clampDensity(value: number, baseCount: number, maxCount: number): number {
  const density = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  const proposed = Math.round(baseCount + (maxCount - baseCount) * density);
  return Math.min(maxCount, Math.max(0, proposed));
}

function makeQuaternionFromUpAxis(target: Vector3): Quaternion {
  const up = new Vector3(0, 1, 0);
  return new Quaternion().setFromUnitVectors(up, target.clone().normalize());
}

interface ProjectStarBuild {
  readonly group: Group;
  readonly geometries: readonly BufferGeometry[];
  readonly materials: readonly Material[];
  readonly scaffolds: readonly Group[];
}

function buildSingleProjectStar(
  star: ProjectStar,
  adapter: ThreeMaterialRecipeAdapter
): ProjectStarBuild {
  const radius = star.radius > 0 ? star.radius : 1;
  const recipe = pickRecipeForStar(star);

  const group = new Group();
  group.name = `project-star:${star.catalogEntry.id}`;
  group.position.set(star.position.x, star.position.y, star.position.z);

  const geometries: BufferGeometry[] = [];
  const materials: Material[] = [];

  // Core sphere.
  const coreGeometry = new SphereGeometry(radius, 32, 24);
  const coreMaterial = adapter.createStandardMaterial(recipe);
  const coreMesh = new Mesh(coreGeometry, coreMaterial);
  coreMesh.name = "project-star-core";
  group.add(coreMesh);
  geometries.push(coreGeometry);
  materials.push(coreMaterial);

  // Atmosphere shell (thin, translucent) for selected/active projects.
  if (recipe.id === materialRecipes.selectedProjectStar.id) {
    const atmosphereRecipe: MaterialRecipe = {
      id: "project-star-atmosphere",
      baseColorToken: "mechanicalWorlds.selectedProjectAtmosphere",
      emissiveColorToken: "mechanicalWorlds.activeProjectRim",
      metalness: 0,
      roughness: 1,
      opacity: 0.18,
      glowIntensity: 0.6,
      shaderUniformTokens: {}
    };
    const atmosphereGeometry = new SphereGeometry(radius * 1.06, 32, 24);
    const atmosphereMaterial = adapter.createStandardMaterial(atmosphereRecipe);
    atmosphereMaterial.depthWrite = false;
    const atmosphereMesh = new Mesh(atmosphereGeometry, atmosphereMaterial);
    atmosphereMesh.name = "project-star-atmosphere";
    group.add(atmosphereMesh);
    geometries.push(atmosphereGeometry);
    materials.push(atmosphereMaterial);
  }

  // Panels — instanced cubes spaced around the surface using a Fibonacci sphere distribution.
  const panelCount = clampDensity(star.surfaceDensity, PANEL_BASE_COUNT, PANEL_MAX_COUNT);
  if (panelCount > 0) {
    const panelSize = radius * PANEL_FACE_RATIO;
    const panelDepth = radius * PANEL_THICKNESS_RATIO;
    const panelGeometry = new BoxGeometry(panelSize, panelDepth, panelSize);
    const panelRecipe: MaterialRecipe = {
      id: "project-star-panel",
      baseColorToken: recipe.baseColorToken,
      emissiveColorToken: "mechanicalWorlds.activeProjectRim",
      metalness: 0.7,
      roughness: 0.32,
      opacity: 1,
      glowIntensity: 0.45,
      shaderUniformTokens: {}
    };
    const panelMaterial = adapter.createStandardMaterial(panelRecipe);
    const panelMesh = new InstancedMesh(panelGeometry, panelMaterial, panelCount);
    panelMesh.name = "project-star-panels";
    const matrix = new Matrix4();
    const position = new Vector3();
    const scale = new Vector3(1, 1, 1);
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let index = 0; index < panelCount; index += 1) {
      const t = (index + 0.5) / panelCount;
      const y = 1 - 2 * t;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const phi = golden * index;
      const x = Math.cos(phi) * r;
      const z = Math.sin(phi) * r;
      const dir = new Vector3(x, y, z);
      position.copy(dir).multiplyScalar(radius * PANEL_OFFSET_RATIO);
      const quaternion = makeQuaternionFromUpAxis(dir);
      matrix.compose(position, quaternion, scale);
      panelMesh.setMatrixAt(index, matrix);
    }
    panelMesh.instanceMatrix.needsUpdate = true;
    group.add(panelMesh);
    geometries.push(panelGeometry);
    materials.push(panelMaterial);
  }

  // Lights — equatorial point lights tinted by recipe rim color.
  const lightCount = clampDensity(star.surfaceDensity, LIGHT_BASE_COUNT, LIGHT_MAX_COUNT);
  if (lightCount > 0) {
    const rimColorTokenPath =
      recipe.emissiveColorToken ?? "mechanicalWorlds.activeProjectRim";
    const lightColor = new Color(getColorDesignToken(rimColorTokenPath).value);
    for (let index = 0; index < lightCount; index += 1) {
      const angle = (index / lightCount) * Math.PI * 2;
      const light = new PointLight(
        lightColor,
        LIGHT_INTENSITY_BASE,
        radius * LIGHT_DISTANCE_RATIO,
        2
      );
      light.position.set(
        Math.cos(angle) * radius * 1.08,
        0,
        Math.sin(angle) * radius * 1.08
      );
      light.name = `project-star-light:${index}`;
      group.add(light);
    }
  }

  // Craters — instanced dark disks pushed slightly into the surface.
  const craterCount = clampDensity(star.surfaceDensity, CRATER_BASE_COUNT, CRATER_MAX_COUNT);
  if (craterCount > 0) {
    const craterRadius = radius * CRATER_RATIO;
    const craterGeometry = new CircleGeometry(craterRadius, 18);
    const craterRecipe: MaterialRecipe = {
      id: "project-star-crater",
      baseColorToken: "galaxyRealms.backgroundNebula",
      emissiveColorToken: null,
      metalness: 0.05,
      roughness: 0.95,
      opacity: 0.85,
      glowIntensity: 0,
      shaderUniformTokens: {}
    };
    const craterMaterial = adapter.createStandardMaterial(craterRecipe);
    const craterMesh = new InstancedMesh(craterGeometry, craterMaterial, craterCount);
    craterMesh.name = "project-star-craters";
    const matrix = new Matrix4();
    const position = new Vector3();
    const scale = new Vector3(1, 1, 1);
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let index = 0; index < craterCount; index += 1) {
      const t = (index + 0.5) / craterCount;
      const y = 1 - 2 * t;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      // Offset by half a step from the panels to avoid overlap.
      const phi = golden * index + Math.PI * 0.5;
      const x = Math.cos(phi) * r;
      const z = Math.sin(phi) * r;
      const dir = new Vector3(x, y, z);
      position.copy(dir).multiplyScalar(radius * CRATER_OFFSET_RATIO);
      const quaternion = makeQuaternionFromUpAxis(dir);
      matrix.compose(position, quaternion, scale);
      craterMesh.setMatrixAt(index, matrix);
    }
    craterMesh.instanceMatrix.needsUpdate = true;
    group.add(craterMesh);
    geometries.push(craterGeometry);
    materials.push(craterMaterial);
  }

  // Scaffolds / stations — sparse rings of small instanced meshes orbiting at small angles.
  const scaffolds: Group[] = [];
  const scaffoldRingCount = clampDensity(
    star.surfaceDensity,
    SCAFFOLD_RING_BASE_COUNT,
    SCAFFOLD_RING_MAX_COUNT
  );
  if (scaffoldRingCount > 0) {
    const stationGeometry = new BoxGeometry(
      radius * SCAFFOLD_PIECE_RATIO,
      radius * SCAFFOLD_PIECE_RATIO * 0.4,
      radius * SCAFFOLD_PIECE_RATIO
    );
    const scaffoldRecipe: MaterialRecipe = {
      id: "project-star-scaffold",
      baseColorToken: "mechanicalWorlds.activeProjectRim",
      emissiveColorToken: "mechanicalWorlds.activeProjectRim",
      metalness: 0.85,
      roughness: 0.25,
      opacity: 0.95,
      glowIntensity: 0.7,
      shaderUniformTokens: {}
    };
    const scaffoldMaterial = adapter.createStandardMaterial(scaffoldRecipe);
    const scaffoldRing = new Group();
    scaffoldRing.name = "project-star-scaffold-ring";
    scaffoldRing.rotation.z = 0.18; // small tilt
    const stationMesh = new InstancedMesh(stationGeometry, scaffoldMaterial, scaffoldRingCount);
    stationMesh.name = "project-star-scaffold-stations";
    const matrix = new Matrix4();
    const position = new Vector3();
    const quaternion = new Quaternion();
    const scale = new Vector3(1, 1, 1);
    const orbitalRadius = radius * SCAFFOLD_RING_RATIO;
    for (let index = 0; index < scaffoldRingCount; index += 1) {
      const angle = (index / scaffoldRingCount) * Math.PI * 2;
      position.set(Math.cos(angle) * orbitalRadius, 0, Math.sin(angle) * orbitalRadius);
      quaternion.setFromAxisAngle(new Vector3(0, 1, 0), angle);
      matrix.compose(position, quaternion, scale);
      stationMesh.setMatrixAt(index, matrix);
    }
    stationMesh.instanceMatrix.needsUpdate = true;
    scaffoldRing.add(stationMesh);
    group.add(scaffoldRing);
    scaffolds.push(scaffoldRing);
    geometries.push(stationGeometry);
    materials.push(scaffoldMaterial);
  }

  return { group, geometries, materials, scaffolds };
}

export interface ProjectStarRealmOptions {
  readonly adapter?: ThreeMaterialRecipeAdapter;
}

export class DefaultProjectStarRealm implements ProjectStarRealm {
  private readonly rootGroup: Group;
  private readonly adapter: ThreeMaterialRecipeAdapter;
  private readonly stars = new Map<
    string,
    {
      readonly build: ProjectStarBuild;
    }
  >();
  private parent: Object3D | null = null;
  private description: ProjectStarRealmDescription = {
    id: "project-star-realm",
    starCount: 0,
    selectedStarId: null
  };
  private disposed = false;

  public constructor(options: ProjectStarRealmOptions = {}) {
    this.adapter = options.adapter ?? new ThreeMaterialRecipeAdapter();
    this.rootGroup = new Group();
    this.rootGroup.name = "project-star-realm";
  }

  public render(input: ProjectStarRealmRenderInput): ProjectStarRealmDescription {
    if (this.disposed) {
      throw new Error("ProjectStarRealm.render: realm has been disposed.");
    }
    const incomingIds = new Set<string>();
    for (const star of input.stars) {
      incomingIds.add(star.catalogEntry.id);
    }

    // Drop stars that vanished from the input.
    for (const [starId, entry] of this.stars) {
      if (!incomingIds.has(starId)) {
        this.rootGroup.remove(entry.build.group);
        this.disposeBuild(entry.build);
        this.stars.delete(starId);
      }
    }

    // Add or update remaining stars. We rebuild on identity change to keep this
    // implementation simple — geometry/material counts depend on `surfaceDensity`
    // so per-instance editing is brittle. The renderer should debounce frequent
    // structural updates upstream.
    for (const star of input.stars) {
      const existing = this.stars.get(star.catalogEntry.id);
      if (existing !== undefined) {
        this.rootGroup.remove(existing.build.group);
        this.disposeBuild(existing.build);
      }
      const build = buildSingleProjectStar(star, this.adapter);
      this.rootGroup.add(build.group);
      this.stars.set(star.catalogEntry.id, { build });
    }

    this.description = {
      id: "project-star-realm",
      starCount: this.stars.size,
      selectedStarId: input.selectedStarId
    };
    return this.description;
  }

  public attach(parent: object): void {
    if (this.disposed) {
      throw new Error("ProjectStarRealm.attach: realm has been disposed.");
    }
    if (!(parent instanceof Object3D)) {
      throw new Error("ProjectStarRealm.attach: parent must be a THREE.Object3D.");
    }
    if (this.parent !== null && this.parent !== parent) {
      this.parent.remove(this.rootGroup);
    }
    parent.add(this.rootGroup);
    this.parent = parent;
  }

  public detach(): void {
    if (this.parent !== null) {
      this.parent.remove(this.rootGroup);
      this.parent = null;
    }
  }

  public update(deltaSeconds: number): void {
    if (this.disposed) {
      return;
    }
    const dt = Number.isFinite(deltaSeconds) && deltaSeconds > 0 ? deltaSeconds : 0;
    for (const entry of this.stars.values()) {
      entry.build.group.rotation.y += dt * STAR_ROTATION_RATE;
      for (const scaffold of entry.build.scaffolds) {
        scaffold.rotation.y += dt * SCAFFOLD_ROTATION_RATE;
      }
    }
  }

  public getGroup(): Group {
    return this.rootGroup;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.detach();
    for (const entry of this.stars.values()) {
      this.disposeBuild(entry.build);
    }
    this.stars.clear();
    this.disposed = true;
  }

  private disposeBuild(build: ProjectStarBuild): void {
    for (const geometry of build.geometries) {
      disposeGeometry(geometry);
    }
    for (const material of build.materials) {
      disposeMaterial(material);
    }
  }
}
