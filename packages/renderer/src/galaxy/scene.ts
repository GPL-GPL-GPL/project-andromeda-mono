import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry as ThreeBufferGeometry,
  Color,
  IcosahedronGeometry,
  InstancedMesh,
  Line,
  LineBasicMaterial,
  LineDashedMaterial,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  OctahedronGeometry,
  PerspectiveCamera,
  Points,
  PointsMaterial,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
  type BufferGeometry,
  type CanvasTexture,
  type Material
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

import type { ProjectStar, RendererDiagnostics, WorkerRuntime } from "@andromeda/shared/domain/types";
import { materialRecipes } from "@andromeda/shared/design/material-recipes";
import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

import {
  DefaultInstancedRecipeMaterialFactory,
  type InstancedRecipeMaterialFactory
} from "../materials/instancedRecipeMaterial";
import {
  createShadedTokenMaterial,
  setShadedTokenMaterialTime
} from "../materials/shadedTokenMaterial";

import {
  DEFAULT_BACKDROP_SETTINGS,
  normalizeBackdropSettings,
  type BackdropSettings
} from "./backdropSettings";
import { DEFAULT_DECORATION_SETTINGS, type DecorationSettings } from "./decorationSettings";
import {
  RendererHealthMonitor,
  type RendererHealthIssue,
  type RendererHealthSessionSummary
} from "./rendererHealthMonitor";
import {
  ActiveAgentVisualDescriptorFactory,
  DefaultGalaxyObjectRegistry,
  buildHomeAnchorDescriptor,
  buildProjectPlanetDescriptor,
  buildSelectionHaloDescriptor,
  buildSkyboxDescriptor,
  RoutedGalaxyObjectFactory,
  SelectionHaloObjectFactory,
  isSelectionHaloObjectHandle,
  runtimeIdentityTokenPath,
  type GalaxyObjectFactory,
  type GalaxyObjectHandle,
  type GalaxyVisualObjectDescriptor,
  type SelectionHaloObjectHandle
} from "./objects";
import {
  calculateSkyboxRadius,
  backdropTextureKey,
  createSkyboxMesh,
  createSkyboxTexture
} from "./skyboxBackdrop";

export type GalaxySceneStatus =
  | "uninitialized"
  | "mounting"
  | "ready"
  | "mounted"
  | "unmounted"
  | "errored";

export interface GalaxySceneState {
  readonly status: GalaxySceneStatus;
  readonly mountedCanvasId: string | null;
  readonly lastFrameAt: string | null;
  readonly instancedStarCount: number;
  readonly activeRealms: readonly string[];
  readonly lastError: string | null;
}

export interface ActiveMissionDescriptor {
  readonly missionId: string;
  readonly targetStarId: string;
  readonly runtime: WorkerRuntime;
  /**
   * When this mission is part of a Fleet run, sibling lane missions of the
   * same fleet visually cluster together — same orbit-arc base angle so
   * the operator can see "these N ships belong together" at a glance.
   * Different fleets get different base angles via hash-of-fleetRunId.
   * Undefined for one-off missions (preserves the prior orbit-spacing
   * behavior — staggered around the full circle).
   */
  readonly fleetRunId?: string;
}

export interface StarLabelPosition {
  readonly starId: string;
  readonly name: string;
  readonly screenX: number;
  readonly screenY: number;
  readonly visible: boolean;
}

export interface GalaxySceneMountOptions {
  readonly canvas: HTMLCanvasElement;
  readonly canvasId: string;
  readonly onStarClick?: (starId: string) => void;
  /**
   * Fires when the user clicks the agent-home anchor at galaxy origin (the
   * pulsing core in the center). Distinct from `onStarClick` because the
   * home isn't a project — typical wiring is "open the mission composer
   * with no preselected target so the user can pick a project from a
   * dropdown and spawn a free-form agent".
   */
  readonly onHomeClick?: () => void;
  /**
   * Fires each animation frame with the projected screen positions of every
   * materialized star so the renderer can overlay HTML labels above them.
   * `visible` is false when the star is behind the camera or outside NDC
   * bounds; consumers should hide the corresponding label.
   */
  readonly onStarLabelsUpdated?: (labels: readonly StarLabelPosition[]) => void;
}

export interface GalaxyScene {
  mount(options: GalaxySceneMountOptions): Promise<void>;
  unmount(): Promise<void>;
  setStars(stars: readonly ProjectStar[]): void;
  /**
   * Tell the scene which missions are currently active (running/planned).
   * For every active mission a small "agent ship" mesh orbits the target
   * planet, colored by the mission's runtime. Multiple missions on the
   * same target compose at staggered orbit radii. Pass an empty array
   * to clear all ships.
   */
  setActiveMissions(missions: readonly ActiveMissionDescriptor[]): void;
  /**
   * Mark a single star as the currently selected/focused target. Renders a
   * soft outer-atmosphere halo around it, distinct from the active-mission
   * ring. Pass `null` to clear.
   */
  setSelectedStarId(starId: string | null): void;
  /**
   * Push fresh decoration multipliers (home, halo, ship, label, focus).
   * Settings apply immediately: the home planet re-scales, existing halos
   * rebuild their ring geometry and re-scale their shell; existing ships
   * re-scale on the next frame; the next focus call uses the new ratio.
   * Newly-spawned halos/ships pick up the current settings.
   */
  setDecorationSettings(settings: DecorationSettings): void;
  setBackdropSettings(settings: BackdropSettings): void;
  /**
   * Smoothly orbit the camera to focus on a star. Distance from the target
   * is computed so the apparent angular size of every star (radius / distance)
   * is constant — small planets get pulled in close, large ones pushed out.
   * No-op when the star id is unknown to the scene.
   */
  focusOnStar(starId: string): void;
  getState(): GalaxySceneState;
  sampleDiagnostics(): RendererDiagnostics;
}

const initialSceneState: GalaxySceneState = {
  status: "uninitialized",
  mountedCanvasId: null,
  lastFrameAt: null,
  instancedStarCount: 0,
  activeRealms: [],
  lastError: null
};

const defaultPerspectiveFovDegrees = 55;
const defaultPerspectiveNear = 0.1;
const defaultPerspectiveFar = 4000;
const defaultCameraZ = 320;
const STAR_INSTANCE_INITIAL_CAPACITY = 64;
const STAR_INSTANCE_GROWTH_FACTOR = 2;
const RETIRED_INSTANCE_SCALE = 0;
const AGENT_HOME_RADIUS = 18;
const AGENT_HOME_HALO_RADIUS = 36;
const AGENT_HOME_CORE_DETAIL = 4;
const AGENT_HOME_HALO_DETAIL = 3;
const AGENT_HOME_MIST_PARTICLE_COUNT = 220;
const AGENT_HOME_MIST_EXTENT_RADIUS = AGENT_HOME_RADIUS * 4.1;
const SCROLL_ZOOM_STEP = 18;
const SCROLL_ZOOM_MIN_Z = 80;
const SCROLL_ZOOM_MAX_Z = 900;
const SKYBOX_MAX_RADIUS = defaultPerspectiveFar * 0.72;
const MAX_DEVICE_PIXEL_RATIO = 1.5;
const RENDERER_PROFILE_LOG_INTERVAL_MS = 2500;

interface RendererFrameProfile {
  readonly lastFrameMs: number;
  readonly averageFrameMs: number;
  readonly frameCount: number;
  readonly lastLoggedAtMs: number;
}

function createInitialFrameProfile(): RendererFrameProfile {
  return {
    lastFrameMs: 0,
    averageFrameMs: 0,
    frameCount: 0,
    lastLoggedAtMs: 0
  };
}

function readHighResolutionNow(): number {
  if (
    typeof globalThis !== "undefined" &&
    globalThis.performance !== undefined &&
    typeof globalThis.performance.now === "function"
  ) {
    return globalThis.performance.now();
  }
  return Date.now();
}

function normalizeRendererDevicePixelRatio(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 1;
  }
  return Math.min(MAX_DEVICE_PIXEL_RATIO, value);
}

function isRendererProfileLoggingEnabled(): boolean {
  const env = (import.meta as ImportMeta & { readonly env?: { readonly DEV?: boolean } }).env;
  return env?.DEV === true;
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

function isMesh(value: unknown): value is Mesh {
  return value instanceof Mesh;
}

function collectMaterial(
  material: Material | readonly Material[] | null | undefined,
  materials: Set<Material>
): void {
  if (material === null || material === undefined) {
    return;
  }
  if (Array.isArray(material)) {
    for (const entry of material) {
      materials.add(entry);
    }
    return;
  }
  materials.add(material as Material);
}

function countSceneMaterials(scene: Scene | null): number {
  if (scene === null) {
    return 0;
  }
  const materials = new Set<Material>();
  scene.traverse((object) => {
    const material = (object as unknown as {
      readonly material?: Material | readonly Material[];
    }).material;
    collectMaterial(material, materials);
  });
  return materials.size;
}

function buildAgentHomeMistGeometry(): ThreeBufferGeometry {
  const positions = new Float32Array(AGENT_HOME_MIST_PARTICLE_COUNT * 3);
  const phi = (Math.sqrt(5) - 1) * 0.5;
  const minorRadius = AGENT_HOME_MIST_EXTENT_RADIUS * 0.22;
  const majorRadius = AGENT_HOME_MIST_EXTENT_RADIUS * 0.72;

  for (let index = 0; index < AGENT_HOME_MIST_PARTICLE_COUNT; index += 1) {
    const u = (index * phi) % 1;
    const v = ((index * 11) % AGENT_HOME_MIST_PARTICLE_COUNT) / AGENT_HOME_MIST_PARTICLE_COUNT;
    const theta = u * Math.PI * 2;
    const psi = v * Math.PI * 2;
    const ripple = 0.72 + 0.28 * Math.sin(theta * 3 + psi * 2);
    const radius = majorRadius + Math.cos(psi) * minorRadius * ripple;

    positions[index * 3] = Math.cos(theta) * radius;
    positions[index * 3 + 1] = Math.sin(psi) * minorRadius * 0.42;
    positions[index * 3 + 2] = Math.sin(theta) * radius;
  }

  const geometry = new ThreeBufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  return geometry;
}

interface StarInstanceRecord {
  readonly instanceIndex: number;
  star: ProjectStar;
}

type RetainedSceneVisualObjectHandle = GalaxyObjectHandle<GalaxyVisualObjectDescriptor>;
type SceneVisualObjectHandle = RetainedSceneVisualObjectHandle | SelectionHaloObjectHandle;
type AgentHomeObject = Mesh | Points;

class SceneVisualObjectFactory
  implements GalaxyObjectFactory<GalaxyVisualObjectDescriptor, RetainedSceneVisualObjectHandle>
{
  public create(descriptor: GalaxyVisualObjectDescriptor): RetainedSceneVisualObjectHandle {
    return { id: descriptor.id, descriptor };
  }

  public update(
    handle: RetainedSceneVisualObjectHandle,
    descriptor: GalaxyVisualObjectDescriptor
  ): RetainedSceneVisualObjectHandle {
    return { ...handle, descriptor };
  }

  public dispose(handle: RetainedSceneVisualObjectHandle): void {
    void handle;
  }
}

type ShipPhase =
  | { kind: "outbound"; startedAtMs: number; fromPosition: Vector3 }
  | { kind: "orbiting"; phaseOffset: number; indexAtTarget: number }
  | { kind: "returning"; startedAtMs: number; fromPosition: Vector3 };

interface MissionShipRecord {
  readonly targetStarId: string;
  readonly runtime: WorkerRuntime;
  /**
   * Fleet membership for visual grouping. Ships sharing a fleetRunId
   * cluster around the same orbit-arc base angle. Undefined for one-off
   * missions (legacy spread-around-the-circle behavior).
   */
  readonly fleetRunId: string | undefined;
  phase: ShipPhase;
  readonly mesh: Mesh;
  readonly material: MeshBasicMaterial;

  // Tether: dashed home -> planet line, lives the whole mission's ship lifetime.
  readonly tetherLine: Line;
  readonly tetherGeometry: ThreeBufferGeometry;
  readonly tetherMaterial: LineDashedMaterial;
  readonly tetherPositions: Float32Array;

  // Bee trail: rolling ring buffer of recent ship positions.
  readonly trailLine: Line;
  readonly trailGeometry: ThreeBufferGeometry;
  readonly trailMaterial: LineBasicMaterial;
  readonly trailPositions: Float32Array;
  readonly trailScratchPositions: Float32Array;
  readonly trailCapacity: number;
  trailWriteHead: number;
  trailValidCount: number;
  trailLastSampleAtMs: number;

  // Marked true when a returning ship reaches home; swept up by
  // disposeShipsThatHaveReturnedHome after the per-frame advance loop.
  readyToDespawn: boolean;
}

/**
 * Map a `WorkerRuntime` to the design-token path that paints its agent
 * ship.
 */
// ---- Flight-path constants -------------------------------------------------
// Each ship goes home -> planet (outbound) -> orbits -> planet -> home (returning).
const OUTBOUND_DURATION_MS = 2500;
const RETURN_DURATION_MS = 2500;
const ARRIVAL_EPSILON = 0.5;
// Bee-trail ring buffer parameters. ~12.5 Hz samples for ~5 seconds = 63 slots.
const TRAIL_DURATION_MS = 5000;
const TRAIL_SAMPLE_INTERVAL_MS = 80;
const TRAIL_CAPACITY = Math.ceil(TRAIL_DURATION_MS / TRAIL_SAMPLE_INTERVAL_MS);
// Agent home realm sits at world origin (see installAgentHome).
const HOME_ANCHOR_X = 0;
const HOME_ANCHOR_Y = 0;
const HOME_ANCHOR_Z = 0;

/**
 * Sentinel star id used by Fleet missions targeting the agent home anchor
 * (FleetTarget kind="home"). Mirrors ANDROMEDA_HOME_STAR_ID in
 * packages/runtime/src/fleets/fleetRunner.ts. When a mission has this
 * targetStarId, ships orbit the home anchor at galaxy origin instead of
 * a real catalog star — see `getStarRecordForTarget` below.
 */
const ANDROMEDA_HOME_STAR_ID = "andromeda-home";

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

function easeInCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped * clamped * clamped;
}

export class DefaultGalaxyScene implements GalaxyScene {
  private renderer: WebGLRenderer | null = null;
  private scene: Scene | null = null;
  private camera: PerspectiveCamera | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private mountedCanvas: HTMLCanvasElement | null = null;
  private renderLoopStarted = false;
  private state: GalaxySceneState = initialSceneState;
  private mountedAtMs: number = 0;
  private frameProfile: RendererFrameProfile = createInitialFrameProfile();
  private rendererHealthMonitor: RendererHealthMonitor | null = null;
  private effectiveDevicePixelRatio = 1;

  private readonly instancedMaterialFactory: InstancedRecipeMaterialFactory;
  private readonly activeAgentVisualDescriptorFactory: ActiveAgentVisualDescriptorFactory;
  private readonly selectionHaloObjectFactory: SelectionHaloObjectFactory;
  private readonly visualObjectRegistry: DefaultGalaxyObjectRegistry<
    GalaxyVisualObjectDescriptor,
    SceneVisualObjectHandle
  >;
  private starInstancedMesh: InstancedMesh | null = null;
  private starInstanceMaterial: Material | null = null;
  private readonly starRecords = new Map<string, StarInstanceRecord>();
  /**
   * Synthetic StarInstanceRecord for ships targeting the andromeda-home
   * anchor. Lazily built by `getStarRecordForTarget`. Kept separate from
   * `starRecords` so `setStars`'s retire-stale-records pass doesn't wipe
   * it (incoming catalog stars never include andromeda-home).
   */
  private homeAnchorStarRecord: StarInstanceRecord | null = null;
  private readonly retiredInstanceIndices: number[] = [];
  private starCapacity = 0;
  private starHighWaterMark = 0;

  private skyboxMesh: Mesh | null = null;
  private skyboxMaterial: MeshBasicMaterial | null = null;
  private skyboxGeometry: BufferGeometry | null = null;
  private skyboxTexture: CanvasTexture | null = null;
  private skyboxTextureKey: string | null = null;
  private agentHomeCore: Mesh | null = null;
  private agentHomeHalo: Mesh | null = null;
  private agentHomeMist: Points | null = null;
  private agentHomeGroup: AgentHomeObject[] = [];
  /**
   * One ship mesh per active mission. Map keyed by missionId so two
   * missions on the same target each get their own glyph.
   */
  private readonly activeMissionShips = new Map<string, MissionShipRecord>();
  private selectedStarId: string | null = null;
  private controls: OrbitControls | null = null;
  private pointerDownPosition: { x: number; y: number } | null = null;
  private pointerDownHandler: ((event: PointerEvent) => void) | null = null;
  private pointerUpHandler: ((event: PointerEvent) => void) | null = null;
  private onStarClick: ((starId: string) => void) | null = null;
  private onHomeClick: (() => void) | null = null;
  private onStarLabelsUpdated: ((labels: readonly StarLabelPosition[]) => void) | null = null;
  private focusAnimation: { targetEnd: Vector3; cameraEnd: Vector3 } | null = null;
  private decorationSettings: DecorationSettings = DEFAULT_DECORATION_SETTINGS;
  private backdropSettings: BackdropSettings = DEFAULT_BACKDROP_SETTINGS;
  private skyboxRadius = 0;
  private starLabelsDirty = true;

  public constructor(
    instancedMaterialFactory: InstancedRecipeMaterialFactory = new DefaultInstancedRecipeMaterialFactory()
  ) {
    this.instancedMaterialFactory = instancedMaterialFactory;
    this.activeAgentVisualDescriptorFactory = new ActiveAgentVisualDescriptorFactory();
    this.selectionHaloObjectFactory = new SelectionHaloObjectFactory({
      getScene: () => this.scene,
      getStar: (starId) => this.starRecords.get(starId)?.star,
      getDecorationSettings: () => this.decorationSettings
    });

    const retainedObjectFactory = new SceneVisualObjectFactory();
    this.visualObjectRegistry = new DefaultGalaxyObjectRegistry<
      GalaxyVisualObjectDescriptor,
      SceneVisualObjectHandle
    >(
      new RoutedGalaxyObjectFactory<GalaxyVisualObjectDescriptor, SceneVisualObjectHandle>({
        "project-planet": retainedObjectFactory,
        "home-anchor": retainedObjectFactory,
        "active-agent-ship": retainedObjectFactory,
        "mission-trail": retainedObjectFactory,
        "selection-halo": this.selectionHaloObjectFactory,
        skybox: retainedObjectFactory
      })
    );
  }

  private elapsedSecondsSinceMount(): number {
    return Math.max(0, (Date.now() - this.mountedAtMs) / 1000);
  }

  public setDecorationSettings(settings: DecorationSettings): void {
    this.decorationSettings = settings;
    this.starLabelsDirty = true;
    this.applyDecorationSettingsToExistingVisuals();
  }

  private currentHomePlanetRadiusMultiplier(): number {
    const multiplier = this.decorationSettings.homePlanetRadiusMultiplier;
    if (!Number.isFinite(multiplier) || multiplier <= 0) {
      return DEFAULT_DECORATION_SETTINGS.homePlanetRadiusMultiplier;
    }
    return multiplier;
  }

  private currentHomePlanetRadius(): number {
    return AGENT_HOME_RADIUS * this.currentHomePlanetRadiusMultiplier();
  }

  private currentHomePulseScale(elapsedSeconds: number = this.elapsedSecondsSinceMount()): number {
    return 1 + Math.sin(elapsedSeconds * 1.4) * 0.04;
  }

  private syncHomeAnchorSyntheticStar(): void {
    if (this.homeAnchorStarRecord !== null) {
      this.homeAnchorStarRecord.star = buildHomeAnchorSyntheticStar(
        this.currentHomePlanetRadius()
      );
    }
  }

  private applyAgentHomeScales(pulse: number = this.currentHomePulseScale()): void {
    const multiplier = this.currentHomePlanetRadiusMultiplier();
    if (this.agentHomeCore !== null) {
      this.agentHomeCore.scale.setScalar(multiplier);
    }
    if (this.agentHomeHalo !== null) {
      this.agentHomeHalo.scale.setScalar(multiplier * pulse);
    }
    if (this.agentHomeMist !== null) {
      this.agentHomeMist.scale.setScalar(multiplier);
    }
    this.syncHomeAnchorSyntheticStar();
  }

  public setBackdropSettings(settings: BackdropSettings): void {
    const previousSettings = this.backdropSettings;
    this.backdropSettings = normalizeBackdropSettings(settings);
    this.updateSkyboxTexture(previousSettings);
    this.updateSkyboxRadius();
    this.updateSkyboxTransform();
    this.updateActiveRealms();
    this.reconcileVisualObjectDescriptors();
  }

  private currentActiveRealms(): readonly string[] {
    return this.backdropSettings.enabled ? ["agent-home", "skybox-backdrop"] : ["agent-home"];
  }

  private updateActiveRealms(): void {
    if (this.state.status !== "mounted" && this.state.status !== "ready") {
      return;
    }
    this.state = {
      ...this.state,
      activeRealms: this.currentActiveRealms()
    };
  }

  private reconcileVisualObjectDescriptors(): void {
    this.visualObjectRegistry.reconcile(this.currentVisualObjectDescriptors());
  }

  private currentVisualObjectDescriptors(): readonly GalaxyVisualObjectDescriptor[] {
    if (this.scene === null) {
      return [];
    }

    const descriptors: GalaxyVisualObjectDescriptor[] = [];

    if (this.agentHomeCore !== null) {
      descriptors.push(buildHomeAnchorDescriptor());
    }

    if (this.skyboxMesh !== null) {
      descriptors.push(buildSkyboxDescriptor());
    }

    if (this.starInstancedMesh !== null) {
      for (const record of this.starRecords.values()) {
        descriptors.push(buildProjectPlanetDescriptor(record.star));
      }
    }

    descriptors.push(
      ...this.activeAgentVisualDescriptorFactory.createManyDescriptors(
        Array.from(this.activeMissionShips, ([missionId, ship]) => ({
          missionId,
          targetStarId: ship.targetStarId,
          runtime: ship.runtime,
          ...(ship.fleetRunId !== undefined ? { fleetRunId: ship.fleetRunId } : {})
        }))
      )
    );

    if (this.selectedStarId !== null && this.starRecords.has(this.selectedStarId)) {
      descriptors.push(buildSelectionHaloDescriptor(this.selectedStarId));
    }

    return descriptors;
  }

  private currentSelectionHaloHandle(): SelectionHaloObjectHandle | null {
    if (this.selectedStarId === null) {
      return null;
    }

    const handle = this.visualObjectRegistry.get(`selection-halo:${this.selectedStarId}`);
    return isSelectionHaloObjectHandle(handle) ? handle : null;
  }

  private applyDecorationSettingsToExistingVisuals(): void {
    const settings = this.decorationSettings;

    this.applyAgentHomeScales();

    const halo = this.currentSelectionHaloHandle();
    if (halo !== null) {
      this.selectionHaloObjectFactory.syncToCurrentStar(halo);
    }

    // Ships: re-scale via mesh.scale (geometry is unit). Orbit radius and
    // index step are read from settings inside advanceShipOrbit, so those
    // pick up automatically next frame without touching anything here.
    for (const ship of this.activeMissionShips.values()) {
      const record = this.getStarRecordForTarget(ship.targetStarId);
      const baseRadius =
        record !== undefined && record.star.radius > 0 ? record.star.radius : 1;
      const shipRadius = Math.max(
        settings.shipSizeFloor,
        baseRadius * settings.shipSizeMultiplier
      );
      ship.mesh.scale.setScalar(shipRadius);
    }
  }

  public async mount(options: GalaxySceneMountOptions): Promise<void> {
    if (this.state.status === "mounting" || this.state.status === "mounted" || this.state.status === "ready") {
      throw new Error(
        `GalaxyScene.mount called while already in status "${this.state.status}"; call unmount() first.`
      );
    }

    this.state = {
      status: "mounting",
      mountedCanvasId: options.canvasId,
      lastFrameAt: null,
      instancedStarCount: 0,
      activeRealms: [],
      lastError: null
    };

    const { canvas, canvasId } = options;
    this.onStarClick = options.onStarClick ?? null;
    this.onHomeClick = options.onHomeClick ?? null;
    this.onStarLabelsUpdated = options.onStarLabelsUpdated ?? null;

    try {
      // ADR 0002 mandates WebGL2. Probe the canvas before constructing
      // WebGLRenderer so we can fail fast with a useful message; the
      // App-level diagnostic catches this and shows Webgl2DiagnosticScreen.
      const probeContext = canvas.getContext("webgl2");
      if (probeContext === null) {
        throw new Error(
          'GalaxyScene.mount: canvas.getContext("webgl2") returned null. The runtime does not expose a WebGL2 rendering context.'
        );
      }

      const renderer = new WebGLRenderer({
        canvas,
        antialias: true,
        powerPreference: "high-performance"
      });
      this.renderer = renderer;

      const initialWidth = Math.max(1, Math.floor(canvas.clientWidth || canvas.width || 1));
      const initialHeight = Math.max(1, Math.floor(canvas.clientHeight || canvas.height || 1));
      const devicePixelRatioValue =
        typeof globalThis !== "undefined" &&
        typeof (globalThis as { devicePixelRatio?: number }).devicePixelRatio === "number"
          ? normalizeRendererDevicePixelRatio((globalThis as { devicePixelRatio: number }).devicePixelRatio)
          : 1;
      this.effectiveDevicePixelRatio = devicePixelRatioValue;
      renderer.setPixelRatio(devicePixelRatioValue);
      renderer.setSize(initialWidth, initialHeight, false);

      const scene = new Scene();
      const sceneBackground = new Color(readDesignTokenValue("galaxyRealms.skyboxVoid"));
      scene.background = sceneBackground;
      this.scene = scene;

      const camera = new PerspectiveCamera(
        defaultPerspectiveFovDegrees,
        initialWidth / initialHeight,
        defaultPerspectiveNear,
        defaultPerspectiveFar
      );
      camera.position.set(0, 0, defaultCameraZ);
      camera.lookAt(0, 0, 0);
      this.camera = camera;

      this.installSkyboxBackdrop(scene);
      this.installAgentHome(scene);
      this.installAmbientLighting(scene);
      this.installOrbitControls(canvas, camera);
      this.installPointerInteraction(canvas);

      const ResizeObserverCtor =
        typeof globalThis !== "undefined"
          ? (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
          : undefined;

      if (ResizeObserverCtor !== undefined) {
        const observer = new ResizeObserverCtor((entries) => {
          this.handleResize(entries);
        });
        observer.observe(canvas);
        this.resizeObserver = observer;
      }

      this.mountedCanvas = canvas;

      this.mountedAtMs = Date.now();
      this.frameProfile = createInitialFrameProfile();
      this.rendererHealthMonitor = isRendererProfileLoggingEnabled()
        ? new RendererHealthMonitor({}, this.mountedAtMs)
        : null;
      this.starLabelsDirty = true;
      // Static camera by user request — animation loop only renders frames and
      // applies a slow pulse on agent home so the scene doesn't feel frozen.
      // Camera position stays at the user's last scroll-zoom value.
      renderer.setAnimationLoop(() => {
        const frameStartedAtMs = readHighResolutionNow();
        const nowMs = Date.now();
        const elapsedSeconds = Math.max(0, (nowMs - this.mountedAtMs) / 1000);
        this.advanceShaderUniforms(elapsedSeconds);
        this.advanceAgentHomePulse(elapsedSeconds);
        this.advanceActiveMissionShips(nowMs, elapsedSeconds);
        this.advanceSelectionHalo(elapsedSeconds);
        const focusMoved = this.advanceFocusAnimation();
        const controlsMoved = this.controls?.update() ?? false;
        if (focusMoved || controlsMoved) {
          this.starLabelsDirty = true;
          this.updateSkyboxTransform();
        }
        this.renderFrame();
        this.publishStarLabels();
        this.recordFrameProfile(frameStartedAtMs);
      });
      this.renderLoopStarted = true;
      const initialRenderStartedAtMs = readHighResolutionNow();
      if (!this.renderFrame()) {
        throw new Error(this.state.lastError ?? "Galaxy scene initial render failed.");
      }
      this.recordFrameProfile(initialRenderStartedAtMs);

      this.state = {
        status: "mounted",
        mountedCanvasId: canvasId,
        lastFrameAt: new Date().toISOString(),
        instancedStarCount: 0,
        activeRealms: this.currentActiveRealms(),
        lastError: null
      };
      this.reconcileVisualObjectDescriptors();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.teardownInternals();
      this.state = {
        status: "errored",
        mountedCanvasId: null,
        lastFrameAt: null,
        instancedStarCount: 0,
        activeRealms: [],
        lastError: message
      };
      throw error;
    }
  }

  public async unmount(): Promise<void> {
    if (this.state.status === "unmounted" || this.state.status === "uninitialized") {
      return;
    }

    try {
      await this.teardownInternals();
      this.state = {
        status: "unmounted",
        mountedCanvasId: null,
        lastFrameAt: null,
        instancedStarCount: 0,
        activeRealms: [],
        lastError: null
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state = {
        status: "errored",
        mountedCanvasId: null,
        lastFrameAt: null,
        instancedStarCount: 0,
        activeRealms: [],
        lastError: message
      };
      throw error;
    }
  }

  public setStars(stars: readonly ProjectStar[]): void {
    const incomingIds = new Set<string>();
    for (const star of stars) {
      incomingIds.add(star.catalogEntry.id);
    }

    // Retire stars that are no longer present without reshuffling existing indices.
    for (const [starId, record] of this.starRecords) {
      if (!incomingIds.has(starId)) {
        this.retireInstance(record.instanceIndex);
        this.starRecords.delete(starId);
      }
    }

    // Ensure capacity for any newly-arriving stars (reuse retired slots first).
    const newlyArriving = stars.filter((star) => !this.starRecords.has(star.catalogEntry.id));
    const requiredFreshSlots = Math.max(0, newlyArriving.length - this.retiredInstanceIndices.length);
    if (this.starHighWaterMark + requiredFreshSlots > this.starCapacity) {
      this.growStarCapacity(this.starHighWaterMark + requiredFreshSlots);
    }

    // Assign new arrivals to a slot — prefer reused retired slots, then fresh high-water indices.
    for (const star of newlyArriving) {
      const reused = this.retiredInstanceIndices.shift();
      const instanceIndex = reused ?? this.starHighWaterMark++;
      this.starRecords.set(star.catalogEntry.id, {
        instanceIndex,
        star
      });
    }

    // Update existing records with refreshed star payloads (position, radius, etc. may have changed).
    for (const star of stars) {
      const record = this.starRecords.get(star.catalogEntry.id);
      if (record !== undefined) {
        record.star = star;
      }
    }

    // Push transforms into the instanced buffer.
    this.writeInstanceTransforms();
    this.updateSkyboxRadius();

    this.state = {
      ...this.state,
      instancedStarCount: this.starRecords.size,
      lastFrameAt: new Date().toISOString()
    };
    this.starLabelsDirty = true;

    // Stars moved or arrived — re-sync any active mission rings to the
    // updated positions. Cheap (touches only rings already in the map).
    this.repositionActiveMissionShips();
    this.repositionSelectionHalo();
    // Layout adjuster may have rewritten star radii via toProjectStar; halo
    // shell + ship meshes were built against the old radius, so resize them
    // against current radius using the active decoration multipliers.
    this.applyDecorationSettingsToExistingVisuals();
    this.reconcileVisualObjectDescriptors();

    // No dormant-star halo upgrade here: setSelectedStarId remains the
    // public contract for selecting a newly materialized star.
  }

  public setActiveMissions(missions: readonly ActiveMissionDescriptor[]): void {
    const scene = this.scene;
    if (scene === null) {
      return;
    }

    const incoming = new Map<string, ActiveMissionDescriptor>();
    for (const mission of missions) {
      incoming.set(mission.missionId, mission);
    }

    const now = Date.now();

    // Existing ships whose mission has dropped out of the active set: do
    // NOT dispose immediately. Transition outbound/orbiting ships into
    // `returning` so they fly back to home with the bee trail still
    // recording. Ships already returning stay as-is.
    for (const [missionId, ship] of this.activeMissionShips) {
      if (incoming.has(missionId)) {
        // Mission still active: leave the ship in whatever phase it's in.
        continue;
      }
      if (ship.phase.kind === "returning") {
        continue;
      }
      ship.phase = {
        kind: "returning",
        startedAtMs: now,
        fromPosition: ship.mesh.position.clone()
      };
    }

    // Newly-active missions: spawn a ship at home in `outbound` phase.
    for (const mission of missions) {
      const existing = this.activeMissionShips.get(mission.missionId);
      if (existing !== undefined) {
        // If the same mission re-entered while its ship was returning, send
        // it back outbound from wherever it currently is. Rare; supports
        // mission re-run in a future round.
        if (existing.phase.kind === "returning") {
          existing.phase = {
            kind: "outbound",
            startedAtMs: now,
            fromPosition: existing.mesh.position.clone()
          };
        }
        continue;
      }
      const record = this.getStarRecordForTarget(mission.targetStarId);
      if (record === undefined) {
        // Target not materialized; skip. The next setStars run won't
        // retroactively spawn — matches the dormant-skip pattern elsewhere.
        continue;
      }
      const ship = this.createMissionShip(
        record.star,
        mission.runtime,
        mission.targetStarId,
        now,
        mission.fleetRunId
      );
      scene.add(ship.record.mesh);
      scene.add(ship.record.tetherLine);
      scene.add(ship.record.trailLine);
      this.activeMissionShips.set(mission.missionId, ship.record);
    }
    this.reconcileVisualObjectDescriptors();
  }

  /**
   * Resolve a target star id to its StarInstanceRecord, with a special
   * branch for the andromeda-home sentinel used by Fleet missions whose
   * target.kind === "home". Returns a synthetic minimal record positioned
   * at the home anchor — enough for ship placement, tether endpoints, and
   * orbit math; not added to the public starRecords map.
   */
  private getStarRecordForTarget(targetStarId: string): StarInstanceRecord | undefined {
    if (targetStarId === ANDROMEDA_HOME_STAR_ID) {
      if (this.homeAnchorStarRecord === null) {
        this.homeAnchorStarRecord = {
          instanceIndex: -1,
          star: buildHomeAnchorSyntheticStar(this.currentHomePlanetRadius())
        };
      }
      return this.homeAnchorStarRecord;
    }
    return this.starRecords.get(targetStarId);
  }

  private countShipsForTarget(targetStarId: string): number {
    let count = 0;
    for (const ship of this.activeMissionShips.values()) {
      if (ship.targetStarId === targetStarId && ship.phase.kind === "orbiting") {
        count += 1;
      }
    }
    return count;
  }

  private createMissionShip(
    star: ProjectStar,
    runtime: WorkerRuntime,
    targetStarId: string,
    nowMs: number,
    fleetRunId: string | undefined
  ): { record: MissionShipRecord } {
    const baseRadius = star.radius > 0 ? star.radius : 1;
    const settings = this.decorationSettings;
    const shipRadius = Math.max(settings.shipSizeFloor, baseRadius * settings.shipSizeMultiplier);
    const tokenColor = new Color(readDesignTokenValue(runtimeIdentityTokenPath(runtime)));

    // Unit geometry + scale so the ship resizes via setDecorationSettings
    // without rebuilding geometry / disposing mid-flight.
    const geometry = new OctahedronGeometry(1, 0);
    const material = new MeshBasicMaterial({
      color: tokenColor.clone(),
      transparent: true,
      opacity: 0.92
    });
    const mesh = new Mesh(geometry, material);
    mesh.scale.setScalar(shipRadius);
    mesh.position.set(HOME_ANCHOR_X, HOME_ANCHOR_Y, HOME_ANCHOR_Z);

    // Tether: home -> planet, dashed, low opacity.
    const tetherPositions = new Float32Array(2 * 3);
    tetherPositions[0] = HOME_ANCHOR_X;
    tetherPositions[1] = HOME_ANCHOR_Y;
    tetherPositions[2] = HOME_ANCHOR_Z;
    tetherPositions[3] = star.position.x;
    tetherPositions[4] = star.position.y;
    tetherPositions[5] = star.position.z;
    const tetherGeometry = new ThreeBufferGeometry();
    tetherGeometry.setAttribute("position", new BufferAttribute(tetherPositions, 3));
    // Tether deliberately recedes — pale tokenized chrome color at low
    // opacity — so during in-transit phases (outbound/returning) it reads
    // as a thin guide rail, distinct from the bee trail behind the ship
    // which keeps the runtime-identity color at full saturation. Two
    // visually separate lines instead of one muddled overlay.
    const tetherMaterial = new LineDashedMaterial({
      color: new Color(readDesignTokenValue("appChrome.textSecondary")),
      transparent: true,
      opacity: 0.22,
      dashSize: 1.4,
      gapSize: 1.0,
      depthWrite: false
    });
    const tetherLine = new Line(tetherGeometry, tetherMaterial);
    tetherLine.computeLineDistances();

    // Bee trail: ring buffer of recent positions; geometry pre-allocated at
    // capacity so resizing the buffer is a `count` mutation, not a realloc.
    const trailPositions = new Float32Array(TRAIL_CAPACITY * 3);
    const trailScratchPositions = new Float32Array(TRAIL_CAPACITY * 3);
    const trailGeometry = new ThreeBufferGeometry();
    const trailAttribute = new BufferAttribute(trailPositions, 3);
    trailAttribute.setUsage(35048); // DynamicDrawUsage value (avoids importing the constant)
    trailGeometry.setAttribute("position", trailAttribute);
    trailGeometry.setDrawRange(0, 0); // no valid samples yet
    const trailMaterial = new LineBasicMaterial({
      color: tokenColor.clone(),
      transparent: true,
      opacity: 0.7,
      depthWrite: false
    });
    const trailLine = new Line(trailGeometry, trailMaterial);

    const record: MissionShipRecord = {
      targetStarId,
      runtime,
      fleetRunId,
      phase: {
        kind: "outbound",
        startedAtMs: nowMs,
        fromPosition: new Vector3(HOME_ANCHOR_X, HOME_ANCHOR_Y, HOME_ANCHOR_Z)
      },
      mesh,
      material,
      tetherLine,
      tetherGeometry,
      tetherMaterial,
      tetherPositions,
      trailLine,
      trailGeometry,
      trailMaterial,
      trailPositions,
      trailScratchPositions,
      trailCapacity: TRAIL_CAPACITY,
      trailWriteHead: 0,
      trailValidCount: 0,
      trailLastSampleAtMs: 0,
      readyToDespawn: false
    };
    return { record };
  }

  private repositionActiveMissionShips(): void {
    // If a target star is removed from the scene, transition the ship to
    // returning (so it flies back to home cleanly) instead of disposing
    // mid-air. Skip if it's already returning.
    const now = Date.now();
    for (const ship of this.activeMissionShips.values()) {
      if (this.getStarRecordForTarget(ship.targetStarId) !== undefined) {
        continue;
      }
      if (ship.phase.kind === "returning") {
        continue;
      }
      ship.phase = {
        kind: "returning",
        startedAtMs: now,
        fromPosition: ship.mesh.position.clone()
      };
    }
  }

  private disposeMissionShip(ship: MissionShipRecord): void {
    ship.mesh.removeFromParent();
    disposeGeometry(ship.mesh.geometry);
    disposeMaterial(ship.material);
    ship.tetherLine.removeFromParent();
    disposeGeometry(ship.tetherGeometry);
    disposeMaterial(ship.tetherMaterial);
    ship.trailLine.removeFromParent();
    disposeGeometry(ship.trailGeometry);
    disposeMaterial(ship.trailMaterial);
  }

  /**
   * Apparent angular size = radius / distance. Holding this ratio constant
   * across stars makes every focused planet occupy the same fraction of
   * viewport regardless of its world radius. The ratio is read from
   * `decorationSettings.focusTargetRadiusRatio` so the layout adjuster can
   * tune how prominent a focused planet appears (default 0.18 = ~36% of
   * viewport height at the current 55-deg FOV).
   */
  private static readonly FOCUS_LERP_ALPHA = 0.12;
  private static readonly FOCUS_DONE_EPSILON = 0.5;

  public focusOnStar(starId: string): void {
    const camera = this.camera;
    const controls = this.controls;
    if (camera === null || controls === null) {
      return;
    }
    const record = this.starRecords.get(starId);
    if (record === undefined) {
      return;
    }
    const star = record.star;
    const radius = star.radius > 0 ? star.radius : 1;
    const ratio = this.decorationSettings.focusTargetRadiusRatio;
    const safeRatio = ratio > 0 ? ratio : 0.18;
    const desired = radius / safeRatio;
    const distance = Math.min(SCROLL_ZOOM_MAX_Z, Math.max(SCROLL_ZOOM_MIN_Z, desired));

    const targetEnd = new Vector3(star.position.x, star.position.y, star.position.z);

    // Preserve the user's current orbit angle: keep the camera on the same
    // ray from the (current) target through the camera, just at the new
    // distance from the new target.
    const currentOffset = camera.position.clone().sub(controls.target);
    if (currentOffset.lengthSq() < 1e-6) {
      // Degenerate (camera coincident with target). Default to a +z offset.
      currentOffset.set(0, 0, distance);
    }
    const cameraEnd = targetEnd.clone().add(currentOffset.normalize().multiplyScalar(distance));

    this.focusAnimation = { targetEnd, cameraEnd };
    this.starLabelsDirty = true;
  }

  private advanceFocusAnimation(): boolean {
    const focus = this.focusAnimation;
    const camera = this.camera;
    const controls = this.controls;
    if (focus === null || camera === null || controls === null) {
      return false;
    }
    controls.target.lerp(focus.targetEnd, DefaultGalaxyScene.FOCUS_LERP_ALPHA);
    camera.position.lerp(focus.cameraEnd, DefaultGalaxyScene.FOCUS_LERP_ALPHA);
    const targetDelta = controls.target.distanceTo(focus.targetEnd);
    const cameraDelta = camera.position.distanceTo(focus.cameraEnd);
    if (targetDelta < DefaultGalaxyScene.FOCUS_DONE_EPSILON && cameraDelta < DefaultGalaxyScene.FOCUS_DONE_EPSILON) {
      controls.target.copy(focus.targetEnd);
      camera.position.copy(focus.cameraEnd);
      this.focusAnimation = null;
    }
    return true;
  }

  private publishStarLabels(): void {
    const callback = this.onStarLabelsUpdated;
    const camera = this.camera;
    const canvas = this.mountedCanvas;
    if (callback === null || camera === null || canvas === null) {
      return;
    }
    if (!this.starLabelsDirty) {
      return;
    }
    if (this.starRecords.size === 0) {
      callback([]);
      this.starLabelsDirty = false;
      return;
    }
    const width = canvas.clientWidth || canvas.width || 1;
    const height = canvas.clientHeight || canvas.height || 1;
    const projected = new Vector3();
    const labels: StarLabelPosition[] = [];
    const labelOffsetMultiplier = this.decorationSettings.labelOffsetMultiplier;
    for (const [starId, record] of this.starRecords) {
      const { position, radius } = record.star;
      // Anchor the label slightly above the star (along +Y in world space).
      const offset = (radius > 0 ? radius : 1) * labelOffsetMultiplier;
      projected.set(position.x, position.y + offset, position.z);
      projected.project(camera);
      const visible =
        projected.z > -1 && projected.z < 1 &&
        projected.x >= -1.05 && projected.x <= 1.05 &&
        projected.y >= -1.05 && projected.y <= 1.05;
      const screenX = ((projected.x + 1) * width) / 2;
      const screenY = ((1 - projected.y) * height) / 2;
      labels.push({
        starId,
        name: record.star.catalogEntry.name,
        screenX,
        screenY,
        visible
      });
    }
    callback(labels);
    this.starLabelsDirty = false;
  }

  private advanceActiveMissionShips(now: number, elapsedSeconds: number): void {
    if (this.activeMissionShips.size === 0) {
      return;
    }

    for (const ship of this.activeMissionShips.values()) {
      switch (ship.phase.kind) {
        case "outbound":
          this.advanceShipOutbound(ship, now);
          break;
        case "orbiting":
          this.advanceShipOrbit(ship, elapsedSeconds, now);
          break;
        case "returning":
          this.advanceShipReturning(ship, now);
          break;
      }
      // Self-rotation per frame keeps every ship feeling alive regardless
      // of phase. Cheap.
      ship.mesh.rotation.x = elapsedSeconds * 1.4;
      ship.mesh.rotation.y = elapsedSeconds * 0.9;

      this.sampleShipTrail(ship, now);
      this.updateShipTether(ship, elapsedSeconds);
    }

    this.disposeShipsThatHaveReturnedHome();
  }

  private advanceShipOutbound(ship: MissionShipRecord, nowMs: number): void {
    if (ship.phase.kind !== "outbound") {
      return;
    }
    const record = this.getStarRecordForTarget(ship.targetStarId);
    if (record === undefined) {
      // Target dropped mid-flight; turn the ship around.
      ship.phase = {
        kind: "returning",
        startedAtMs: nowMs,
        fromPosition: ship.mesh.position.clone()
      };
      return;
    }
    const elapsed = nowMs - ship.phase.startedAtMs;
    const t = Math.min(1, elapsed / OUTBOUND_DURATION_MS);
    const eased = easeOutCubic(t);
    const start = ship.phase.fromPosition;
    const end = record.star.position;
    ship.mesh.position.set(
      start.x + (end.x - start.x) * eased,
      start.y + (end.y - start.y) * eased,
      start.z + (end.z - start.z) * eased
    );
    if (t >= 1) {
      // Fleet-aware orbit clustering: ships sharing a fleetRunId stack
      // close together (within a small arc) at a fleet-deterministic base
      // angle. Operators can read "which ships belong to this fleet" at
      // a glance. One-off missions (no fleetRunId) keep the legacy
      // spread-around-the-circle behavior.
      const indexAtTarget = this.countShipsForTarget(ship.targetStarId);
      let phaseOffset: number;
      if (ship.fleetRunId !== undefined) {
        const fleetIndex = this.countShipsForFleetCluster(
          ship.targetStarId,
          ship.fleetRunId
        );
        const FLEET_INTRA_CLUSTER_SPREAD = (Math.PI * 2) / 24; // ~15° per sibling
        phaseOffset =
          hashStringToAngle(ship.fleetRunId) +
          fleetIndex * FLEET_INTRA_CLUSTER_SPREAD;
      } else {
        phaseOffset = (indexAtTarget * Math.PI * 2) / 5;
      }
      ship.phase = { kind: "orbiting", indexAtTarget, phaseOffset };
    }
  }

  /**
   * Count how many ships are already orbiting the same target AND in the
   * same fleet (fleetRunId match). Used by the fleet-cluster orbit
   * placement so siblings stack close to each other instead of spreading
   * around the full circle.
   */
  private countShipsForFleetCluster(
    targetStarId: string,
    fleetRunId: string
  ): number {
    let count = 0;
    for (const ship of this.activeMissionShips.values()) {
      if (
        ship.targetStarId === targetStarId &&
        ship.fleetRunId === fleetRunId &&
        ship.phase.kind === "orbiting"
      ) {
        count += 1;
      }
    }
    return count;
  }

  private advanceShipOrbit(ship: MissionShipRecord, elapsedSeconds: number, nowMs: number): void {
    if (ship.phase.kind !== "orbiting") {
      return;
    }
    const record = this.getStarRecordForTarget(ship.targetStarId);
    if (record === undefined) {
      // Target dropped while orbiting — head home.
      ship.phase = {
        kind: "returning",
        startedAtMs: nowMs,
        fromPosition: ship.mesh.position.clone()
      };
      return;
    }
    const baseRadius = record.star.radius > 0 ? record.star.radius : 1;
    const settings = this.decorationSettings;
    const orbitRadius =
      baseRadius * settings.shipOrbitBaseMultiplier +
      settings.shipOrbitIndexStep * ship.phase.indexAtTarget;
    const angularSpeed = 0.7;
    const tilt = (10 * Math.PI) / 180;
    const theta = elapsedSeconds * angularSpeed + ship.phase.phaseOffset;
    ship.mesh.position.set(
      record.star.position.x + Math.cos(theta) * orbitRadius,
      record.star.position.y + Math.sin(theta) * orbitRadius * Math.sin(tilt),
      record.star.position.z + Math.sin(theta) * orbitRadius * Math.cos(tilt)
    );
  }

  private advanceShipReturning(ship: MissionShipRecord, nowMs: number): void {
    if (ship.phase.kind !== "returning") {
      return;
    }
    const elapsed = nowMs - ship.phase.startedAtMs;
    const t = Math.min(1, elapsed / RETURN_DURATION_MS);
    const eased = easeInCubic(t);
    const start = ship.phase.fromPosition;
    ship.mesh.position.set(
      start.x + (HOME_ANCHOR_X - start.x) * eased,
      start.y + (HOME_ANCHOR_Y - start.y) * eased,
      start.z + (HOME_ANCHOR_Z - start.z) * eased
    );
    const dx = ship.mesh.position.x - HOME_ANCHOR_X;
    const dy = ship.mesh.position.y - HOME_ANCHOR_Y;
    const dz = ship.mesh.position.z - HOME_ANCHOR_Z;
    if (t >= 1 || dx * dx + dy * dy + dz * dz < ARRIVAL_EPSILON * ARRIVAL_EPSILON) {
      ship.readyToDespawn = true;
    }
  }

  /**
   * Append the ship's current position to its rolling trail buffer at
   * TRAIL_SAMPLE_INTERVAL_MS cadence. Geometry is updated every sample
   * tick (not every frame) so the cost is bounded regardless of FPS.
   */
  private sampleShipTrail(ship: MissionShipRecord, nowMs: number): void {
    if (nowMs - ship.trailLastSampleAtMs < TRAIL_SAMPLE_INTERVAL_MS) {
      return;
    }
    ship.trailLastSampleAtMs = nowMs;
    const head = ship.trailWriteHead;
    ship.trailPositions[head * 3] = ship.mesh.position.x;
    ship.trailPositions[head * 3 + 1] = ship.mesh.position.y;
    ship.trailPositions[head * 3 + 2] = ship.mesh.position.z;
    ship.trailWriteHead = (head + 1) % ship.trailCapacity;
    ship.trailValidCount = Math.min(ship.trailValidCount + 1, ship.trailCapacity);

    // Reorder oldest-first into a temporary view that the position
    // attribute reads. We mutate the buffer in place using a small swap
    // pattern: copy oldest-first samples into a fresh layout. Because
    // recursion-into-place is messy, we use a simple secondary write.
    // Cheap (≤63 samples), no allocations during steady-state flight.
    if (ship.trailValidCount < ship.trailCapacity) {
      // Buffer not yet full: samples are already in oldest-first order
      // from index 0..trailValidCount-1. No reorder needed; just bound
      // the draw range.
      ship.trailGeometry.setDrawRange(0, ship.trailValidCount);
    } else {
      // Buffer full: oldest sample is at trailWriteHead. Roll the array
      // so position[0] == oldest. After the rotation, the OLDEST sample
      // sits at index 0; the next write should overwrite it. Reset
      // trailWriteHead to 0 to keep the ring-buffer invariant aligned
      // with the rotated layout — without this, subsequent writes
      // overwrite the wrong slot, leaving stale samples (including the
      // home->planet outbound trace) sandwiched into orbital samples.
      // The polyline then visibly jumps back through home position
      // every few ticks once an orbiting agent's buffer fills up.
      const ordered = ship.trailScratchPositions;
      for (let i = 0; i < ship.trailCapacity; i += 1) {
        const src = ((ship.trailWriteHead + i) % ship.trailCapacity) * 3;
        const dst = i * 3;
        ordered[dst] = ship.trailPositions[src] ?? 0;
        ordered[dst + 1] = ship.trailPositions[src + 1] ?? 0;
        ordered[dst + 2] = ship.trailPositions[src + 2] ?? 0;
      }
      ship.trailPositions.set(ordered);
      ship.trailWriteHead = 0;
      ship.trailGeometry.setDrawRange(0, ship.trailCapacity);
    }
    const attr = ship.trailGeometry.getAttribute("position") as BufferAttribute;
    attr.needsUpdate = true;
  }

  /**
   * Update the home -> planet tether line each frame so it tracks the
   * planet's latest world position (which can shift as setStars rerenders
   * with new radii etc.). Also marches the dash offset for the "active"
   * pulse feel.
   */
  private updateShipTether(ship: MissionShipRecord, elapsedSeconds: number): void {
    const record = this.getStarRecordForTarget(ship.targetStarId);
    if (record === undefined) {
      ship.tetherLine.visible = false;
      return;
    }
    // Tether only renders during in-transit phases (outbound + returning).
    // During orbiting we hide it so the eye reads only the trail behind
    // the agent — the home->planet line would otherwise muddle into the
    // bee trail.
    if (ship.phase.kind === "orbiting") {
      ship.tetherLine.visible = false;
      return;
    }
    ship.tetherLine.visible = true;
    ship.tetherPositions[0] = HOME_ANCHOR_X;
    ship.tetherPositions[1] = HOME_ANCHOR_Y;
    ship.tetherPositions[2] = HOME_ANCHOR_Z;
    ship.tetherPositions[3] = record.star.position.x;
    ship.tetherPositions[4] = record.star.position.y;
    ship.tetherPositions[5] = record.star.position.z;
    const attr = ship.tetherGeometry.getAttribute("position") as BufferAttribute;
    attr.needsUpdate = true;
    ship.tetherLine.computeLineDistances();
    // Faster march + bigger swing so the dashes visibly flow toward the
    // destination (planet during outbound, home during returning) — the
    // user wanted "dotted moving" rather than the prior subtle pulse.
    const march = (elapsedSeconds * 1.6) % 1;
    ship.tetherMaterial.dashSize = 1.6 - march * 0.9;
    ship.tetherMaterial.gapSize = 0.9 + march * 0.9;
  }

  private disposeShipsThatHaveReturnedHome(): void {
    let disposedAny = false;
    for (const [missionId, ship] of this.activeMissionShips) {
      if (ship.readyToDespawn) {
        this.disposeMissionShip(ship);
        this.activeMissionShips.delete(missionId);
        disposedAny = true;
      }
    }
    if (disposedAny) {
      this.reconcileVisualObjectDescriptors();
    }
  }

  // ---- Selection halo ----------------------------------------------------
  // Mirrors the active-mission ring code path: setSelectedStarId is the
  // single-slot entry point, repositionSelectionHalo runs from setStars,
  // advanceSelectionHalo runs each frame. Disposes via teardownInternals.

  public setSelectedStarId(starId: string | null): void {
    if (this.scene === null) {
      return;
    }
    if (this.selectedStarId === starId) {
      return;
    }
    if (starId === null) {
      this.selectedStarId = null;
      this.reconcileVisualObjectDescriptors();
      return;
    }
    const record = this.starRecords.get(starId);
    if (record === undefined) {
      // Star not materialized yet (likely dormant). Stay cleared; a later
      // public setSelectedStarId call can select it once the star exists.
      this.selectedStarId = null;
      this.reconcileVisualObjectDescriptors();
      return;
    }
    this.selectedStarId = record.star.catalogEntry.id;
    this.reconcileVisualObjectDescriptors();
  }

  private repositionSelectionHalo(): void {
    const selectedStarId = this.selectedStarId;
    if (selectedStarId === null) {
      return;
    }
    const record = this.starRecords.get(selectedStarId);
    if (record === undefined) {
      // Star removed — drop the halo.
      this.selectedStarId = null;
      this.reconcileVisualObjectDescriptors();
      return;
    }

    const halo = this.currentSelectionHaloHandle();
    if (halo !== null) {
      this.selectionHaloObjectFactory.syncToCurrentStar(halo);
    }
  }

  private advanceSelectionHalo(elapsedSeconds: number): void {
    const halo = this.currentSelectionHaloHandle();
    if (halo === null) {
      return;
    }
    this.selectionHaloObjectFactory.advance(halo, elapsedSeconds);
  }

  public getState(): GalaxySceneState {
    return this.state;
  }

  public sampleDiagnostics(): RendererDiagnostics {
    const renderer = this.renderer;
    const sampledAt = new Date().toISOString();
    const frame = this.frameProfile;
    if (renderer === null) {
      return {
        framesPerSecond: 0,
        lastFrameMs: frame.lastFrameMs,
        averageFrameMs: frame.averageFrameMs,
        frameCount: frame.frameCount,
        drawCalls: 0,
        triangleCount: 0,
        devicePixelRatio: this.effectiveDevicePixelRatio,
        starCount: this.starRecords.size,
        activeShipCount: this.activeMissionShips.size,
        geometryCount: 0,
        textureCount: 0,
        materialCount: 0,
        shaderProgramCount: 0,
        geometryMemoryBytes: 0,
        textureMemoryBytes: 0,
        selectedObjectId: this.selectedStarId,
        sampledAt
      };
    }

    const info = (renderer as unknown as {
      info?: {
        render?: { calls?: number; triangles?: number };
        memory?: { geometries?: number; textures?: number };
        programs?: readonly unknown[] | null;
      };
    }).info;
    const geometryCount = info?.memory?.geometries ?? 0;
    const textureCount = info?.memory?.textures ?? 0;
    const averageFrameMs = frame.averageFrameMs;

    return {
      framesPerSecond: averageFrameMs > 0 ? 1000 / averageFrameMs : 0,
      lastFrameMs: frame.lastFrameMs,
      averageFrameMs,
      frameCount: frame.frameCount,
      drawCalls: info?.render?.calls ?? 0,
      triangleCount: info?.render?.triangles ?? 0,
      devicePixelRatio: this.effectiveDevicePixelRatio,
      starCount: this.starRecords.size,
      activeShipCount: this.activeMissionShips.size,
      geometryCount,
      textureCount,
      materialCount: countSceneMaterials(this.scene),
      shaderProgramCount: info?.programs?.length ?? 0,
      geometryMemoryBytes: geometryCount,
      textureMemoryBytes: textureCount,
      selectedObjectId: this.selectedStarId,
      sampledAt
    };
  }

  private recordFrameProfile(frameStartedAtMs: number): void {
    const frameEndedAtMs = readHighResolutionNow();
    const lastFrameMs = Math.max(0, frameEndedAtMs - frameStartedAtMs);
    const current = this.frameProfile;
    const averageFrameMs =
      current.frameCount === 0
        ? lastFrameMs
        : current.averageFrameMs * 0.9 + lastFrameMs * 0.1;
    this.frameProfile = {
      ...current,
      lastFrameMs,
      averageFrameMs,
      frameCount: current.frameCount + 1
    };
    this.logRendererProfileIfDue(frameEndedAtMs);
  }

  private logRendererProfileIfDue(nowMs: number): void {
    const monitor = this.rendererHealthMonitor;
    if (monitor === null) {
      return;
    }
    if (nowMs - this.frameProfile.lastLoggedAtMs < RENDERER_PROFILE_LOG_INTERVAL_MS) {
      return;
    }
    this.frameProfile = {
      ...this.frameProfile,
      lastLoggedAtMs: nowMs
    };
    for (const issue of monitor.record(this.sampleDiagnostics(), nowMs)) {
      this.logRendererHealthIssue(issue);
    }
  }

  private logRendererHealthIssue(issue: RendererHealthIssue): void {
    if (issue.severity === "critical") {
      console.error("GalaxyScene health issue", issue.id, issue);
      return;
    }
    if (issue.severity === "warning") {
      console.warn("GalaxyScene health issue", issue.id, issue);
      return;
    }
    console.info("GalaxyScene health issue", issue.id, issue);
  }

  private logRendererHealthSummary(): void {
    const monitor = this.rendererHealthMonitor;
    if (monitor === null) {
      return;
    }
    const summary: RendererHealthSessionSummary = monitor.summarize(Date.now());
    if (summary.sampleCount > 0) {
      console.info("GalaxyScene health summary", summary);
    }
    this.rendererHealthMonitor = null;
  }

  private installSkyboxBackdrop(scene: Scene): void {
    const texture = createSkyboxTexture(this.backdropSettings);
    if (texture === null) {
      return;
    }
    const backdrop = createSkyboxMesh(texture);
    scene.add(backdrop.mesh);

    this.skyboxMesh = backdrop.mesh;
    this.skyboxMaterial = backdrop.material;
    this.skyboxGeometry = backdrop.geometry;
    this.skyboxTexture = texture;
    this.skyboxTextureKey = backdropTextureKey(this.backdropSettings);
    this.updateSkyboxRadius();
    this.updateSkyboxTransform();
    this.applySkyboxVisibility();
  }

  private updateSkyboxTexture(previousSettings?: BackdropSettings): void {
    const material = this.skyboxMaterial;
    if (material === null) {
      return;
    }
    const nextKey = backdropTextureKey(this.backdropSettings);
    const previousKey =
      previousSettings === undefined ? this.skyboxTextureKey : backdropTextureKey(previousSettings);
    if (nextKey === previousKey && this.skyboxTexture !== null) {
      this.applySkyboxVisibility();
      return;
    }

    const texture = createSkyboxTexture(this.backdropSettings);
    if (texture === null) {
      this.applySkyboxVisibility();
      return;
    }
    if (this.skyboxTexture !== null) {
      this.skyboxTexture.dispose();
    }
    material.map = texture;
    material.needsUpdate = true;
    this.skyboxTexture = texture;
    this.skyboxTextureKey = nextKey;
    this.applySkyboxVisibility();
  }

  private updateSkyboxRadius(): void {
    const mesh = this.skyboxMesh;
    if (mesh === null) {
      return;
    }
    let furthestProjectDistance = 0;
    for (const record of this.starRecords.values()) {
      const distance = Math.sqrt(
        record.star.position.x * record.star.position.x +
        record.star.position.y * record.star.position.y +
        record.star.position.z * record.star.position.z
      ) + Math.max(0, record.star.radius);
      if (distance > furthestProjectDistance) {
        furthestProjectDistance = distance;
      }
    }
    this.skyboxRadius = calculateSkyboxRadius(
      furthestProjectDistance,
      this.backdropSettings,
      SKYBOX_MAX_RADIUS
    );
    mesh.scale.setScalar(this.skyboxRadius);
  }

  private updateSkyboxTransform(): void {
    const mesh = this.skyboxMesh;
    const camera = this.camera;
    if (mesh === null || camera === null) {
      return;
    }
    mesh.position.copy(camera.position).multiplyScalar(1 - this.backdropSettings.parallaxStrength);
  }

  private applySkyboxVisibility(): void {
    if (this.skyboxMesh !== null) {
      this.skyboxMesh.visible = this.backdropSettings.enabled;
    }
  }

  private disposeSkyboxBackdrop(): void {
    if (this.skyboxMesh !== null) {
      this.skyboxMesh.removeFromParent();
      this.skyboxMesh = null;
    }
    if (this.skyboxGeometry !== null) {
      disposeGeometry(this.skyboxGeometry);
      this.skyboxGeometry = null;
    }
    if (this.skyboxMaterial !== null) {
      disposeMaterial(this.skyboxMaterial);
      this.skyboxMaterial = null;
    }
    if (this.skyboxTexture !== null) {
      this.skyboxTexture.dispose();
      this.skyboxTexture = null;
    }
    this.skyboxTextureKey = null;
    this.skyboxRadius = 0;
  }

  private installAgentHome(scene: Scene): void {
    const coreGeometry = new IcosahedronGeometry(AGENT_HOME_RADIUS, AGENT_HOME_CORE_DETAIL);
    const coreMaterial = createShadedTokenMaterial(materialRecipes.agentHomeCore, {
      rimStrength: 1.52,
      surfaceDepth: 0.74,
      mistStrength: 0.44,
      bandFrequency: 10.5,
      pulseStrength: 0.32
    });
    const core = new Mesh(coreGeometry, coreMaterial);
    core.name = "agent-home-core";
    scene.add(core);

    const haloGeometry = new IcosahedronGeometry(AGENT_HOME_HALO_RADIUS, AGENT_HOME_HALO_DETAIL);
    const haloMaterial = createShadedTokenMaterial(materialRecipes.agentHomeHalo, {
      blending: AdditiveBlending,
      depthWrite: false,
      rimStrength: 1.68,
      surfaceDepth: 0.24,
      mistStrength: 0.66,
      bandFrequency: 5.5,
      pulseStrength: 0.46
    });
    const halo = new Mesh(haloGeometry, haloMaterial);
    halo.name = "agent-home-halo";
    scene.add(halo);

    const mistGeometry = buildAgentHomeMistGeometry();
    const mistMaterial = new PointsMaterial({
      color: new Color(readDesignTokenValue("galaxyRealms.memoryGraphMist")),
      size: 0.82,
      transparent: true,
      opacity: 0.48,
      sizeAttenuation: true,
      depthWrite: false,
      blending: AdditiveBlending
    });
    const mist = new Points(mistGeometry, mistMaterial);
    mist.name = "agent-home-memory-mist";
    scene.add(mist);

    this.agentHomeCore = core;
    this.agentHomeHalo = halo;
    this.agentHomeMist = mist;
    this.agentHomeGroup = [core, halo, mist];
    this.applyAgentHomeScales();
  }

  private installAmbientLighting(scene: Scene): void {
    // Shader-backed planet materials carry their own token-driven light model.
    // Keep this as the future insertion point for measured PBR paths.
    void scene;
  }

  /**
   * Install Three.js OrbitControls so the user can:
   *   - Left-drag to orbit around agent home (rotate camera around target).
   *   - Right-drag (or two-finger drag) to pan.
   *   - Scroll wheel / pinch to dolly (zoom).
   * Damping gives smooth ease-out after release. The controls' `target`
   * stays at the origin (agent home) so orbit is "around home" by default;
   * when the user clicks a star, App.tsx can update target via setOrbitTarget.
   */
  private installOrbitControls(canvas: HTMLCanvasElement, camera: PerspectiveCamera): void {
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = SCROLL_ZOOM_MIN_Z;
    controls.maxDistance = SCROLL_ZOOM_MAX_Z;
    controls.zoomSpeed = 0.9;
    controls.rotateSpeed = 0.7;
    controls.panSpeed = 0.8;
    // Allow full polar rotation — viewing "above" and "below" home is a
    // first-class operation. minPolarAngle defaults to 0; we leave it.
    controls.target.set(0, 0, 0);
    controls.update();
    this.controls = controls;
  }

  /**
   * Install pointer click → raycast → onStarClick. Distinguishes clicks
   * (pointer didn't move much between down + up) from drags (camera orbit)
   * so OrbitControls and click selection coexist on the same canvas.
   */
  private installPointerInteraction(canvas: HTMLCanvasElement): void {
    const CLICK_THRESHOLD_PX = 5;

    const downHandler = (event: PointerEvent): void => {
      // Only track the primary button (left). OrbitControls owns right + wheel.
      if (event.button !== 0) {
        this.pointerDownPosition = null;
        return;
      }
      this.pointerDownPosition = { x: event.clientX, y: event.clientY };
    };

    const upHandler = (event: PointerEvent): void => {
      const start = this.pointerDownPosition;
      this.pointerDownPosition = null;
      if (start === null || event.button !== 0) {
        return;
      }
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance > CLICK_THRESHOLD_PX) {
        // It was a drag (orbit). OrbitControls handled the camera; do not
        // treat it as a click on a star.
        return;
      }
      this.handleCanvasClick(canvas, event);
    };

    canvas.addEventListener("pointerdown", downHandler);
    canvas.addEventListener("pointerup", upHandler);
    this.pointerDownHandler = downHandler;
    this.pointerUpHandler = upHandler;
  }

  private handleCanvasClick(canvas: HTMLCanvasElement, event: PointerEvent): void {
    const camera = this.camera;
    if (camera === null) {
      return;
    }

    // Convert client coords to normalized device coords (-1..1).
    const rect = canvas.getBoundingClientRect();
    const ndcX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((event.clientY - rect.top) / rect.height) * 2 - 1);

    const raycaster = new Raycaster();
    raycaster.setFromCamera(new Vector2(ndcX, ndcY), camera);

    // Test the agent home anchor first. The home is a separate Mesh from
    // the project-star instanced mesh, so it would otherwise never receive
    // clicks. Tested first so home is "in front of" stars when overlapping
    // in screen space.
    const homeMesh = this.agentHomeCore;
    const onHomeClick = this.onHomeClick;
    if (homeMesh !== null && onHomeClick !== null) {
      const homeHits = raycaster.intersectObject(homeMesh, false);
      if (homeHits.length > 0) {
        onHomeClick();
        return;
      }
    }

    const mesh = this.starInstancedMesh;
    const onClick = this.onStarClick;
    if (mesh === null || onClick === null) {
      return;
    }
    const intersections = raycaster.intersectObject(mesh, false);
    if (intersections.length === 0) {
      return;
    }
    const hit = intersections[0];
    if (hit === undefined || hit.instanceId === undefined) {
      return;
    }
    // Reverse-lookup star id by instanceIndex.
    for (const [starId, record] of this.starRecords) {
      if (record.instanceIndex === hit.instanceId) {
        // Auto-focus camera on the clicked star (smooth lerp). Distance
        // normalized so apparent size is constant across radii.
        this.focusOnStar(starId);
        onClick(starId);
        return;
      }
    }
  }

  private advanceShaderUniforms(elapsedSeconds: number): void {
    setShadedTokenMaterialTime(this.starInstanceMaterial, elapsedSeconds);
    setShadedTokenMaterialTime(
      this.agentHomeCore?.material as Material | readonly Material[] | null | undefined,
      elapsedSeconds
    );
    setShadedTokenMaterialTime(
      this.agentHomeHalo?.material as Material | readonly Material[] | null | undefined,
      elapsedSeconds
    );
  }

  private advanceAgentHomePulse(elapsedSeconds: number): void {
    const core = this.agentHomeCore;
    const halo = this.agentHomeHalo;
    if (core === null || halo === null) {
      return;
    }
    const multiplier = this.currentHomePlanetRadiusMultiplier();
    const pulse = this.currentHomePulseScale(elapsedSeconds);
    core.rotation.y = elapsedSeconds * 0.24;
    core.rotation.x = elapsedSeconds * 0.11;
    halo.rotation.y = -elapsedSeconds * 0.08;
    halo.scale.setScalar(multiplier * pulse);

    const mist = this.agentHomeMist;
    if (mist !== null) {
      const mistPulse = 1 + Math.sin(elapsedSeconds * 0.88) * 0.025;
      mist.rotation.y = elapsedSeconds * 0.055;
      mist.rotation.z = Math.sin(elapsedSeconds * 0.18) * 0.08;
      mist.scale.setScalar(multiplier * mistPulse);
    }
  }

  private writeInstanceTransforms(): void {
    const mesh = this.starInstancedMesh;
    if (mesh === null) {
      return;
    }

    const matrix = new Matrix4();
    const position = new Vector3();
    const scale = new Vector3();

    // First, retire stale indices by scaling them to zero.
    for (const retiredIndex of this.retiredInstanceIndices) {
      matrix.makeScale(RETIRED_INSTANCE_SCALE, RETIRED_INSTANCE_SCALE, RETIRED_INSTANCE_SCALE);
      mesh.setMatrixAt(retiredIndex, matrix);
    }

    // Then, write live records.
    for (const record of this.starRecords.values()) {
      position.set(record.star.position.x, record.star.position.y, record.star.position.z);
      const radius = record.star.radius > 0 ? record.star.radius : 1;
      scale.set(radius, radius, radius);
      matrix.identity();
      matrix.makeScale(scale.x, scale.y, scale.z);
      matrix.setPosition(position);
      mesh.setMatrixAt(record.instanceIndex, matrix);
    }

    mesh.count = this.starHighWaterMark;
    mesh.instanceMatrix.needsUpdate = true;
  }

  private retireInstance(instanceIndex: number): void {
    if (this.retiredInstanceIndices.includes(instanceIndex)) {
      return;
    }
    this.retiredInstanceIndices.push(instanceIndex);
  }

  private growStarCapacity(minimumCapacity: number): void {
    const targetCapacity = Math.max(
      STAR_INSTANCE_INITIAL_CAPACITY,
      Math.max(minimumCapacity, this.starCapacity * STAR_INSTANCE_GROWTH_FACTOR)
    );

    const scene = this.scene;
    if (scene === null) {
      // Without a scene we still track records but cannot materialize a mesh.
      this.starCapacity = targetCapacity;
      return;
    }

    if (this.starInstancedMesh === null) {
      const recipe = materialRecipes.selectedProjectStar;
      const created = this.instancedMaterialFactory.createInstanced(
        {
          capacity: targetCapacity,
          recipeId: recipe.id,
          perInstanceColorSlotPolicy: "per-instance"
        },
        recipe
      );
      this.starInstancedMesh = created.mesh;
      this.starInstanceMaterial = created.material;
      scene.add(created.mesh);
      this.starCapacity = targetCapacity;
      return;
    }

    this.instancedMaterialFactory.resize(this.starInstancedMesh, targetCapacity);
    this.starCapacity = targetCapacity;
  }

  private handleResize(entries: readonly ResizeObserverEntry[]): void {
    if (this.renderer === null || this.camera === null) {
      return;
    }
    const entry = entries[0];
    if (entry === undefined) {
      return;
    }
    const contentRect = entry.contentRect;
    const nextWidth = Math.max(1, Math.floor(contentRect.width));
    const nextHeight = Math.max(1, Math.floor(contentRect.height));

    this.renderer.setSize(nextWidth, nextHeight, false);
    this.camera.aspect = nextWidth / nextHeight;
    this.camera.updateProjectionMatrix();
    this.starLabelsDirty = true;
  }

  private renderFrame(): boolean {
    const renderer = this.renderer;
    const scene = this.scene;
    const camera = this.camera;
    if (renderer === null || scene === null || camera === null) {
      return false;
    }

    try {
      renderer.render(scene, camera);
      this.state = {
        ...this.state,
        lastFrameAt: new Date().toISOString(),
        lastError: null
      };
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state = {
        ...this.state,
        status: "errored",
        lastError: message
      };
      console.error("GalaxyScene.renderFrame failed", error);
      this.stopRenderLoop();
      return false;
    }
  }

  private stopRenderLoop(): void {
    if (this.renderer === null || !this.renderLoopStarted) {
      return;
    }
    const renderer = this.renderer;
    this.renderLoopStarted = false;
    renderer.setAnimationLoop(null);
  }

  private async teardownInternals(): Promise<void> {
    this.logRendererHealthSummary();

    if (this.resizeObserver !== null) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    this.visualObjectRegistry.disposeAll();

    if (this.starInstancedMesh !== null) {
      const mesh = this.starInstancedMesh;
      this.starInstancedMesh = null;
      mesh.removeFromParent();
      disposeGeometry(mesh.geometry);
      // Dispose color buffer if installed.
      const colorAttribute = mesh.instanceColor;
      if (colorAttribute !== null && colorAttribute !== undefined) {
        const attr = colorAttribute as unknown as { dispose?: () => void };
        if (typeof attr.dispose === "function") {
          attr.dispose();
        }
      }
    }
    if (this.starInstanceMaterial !== null) {
      disposeMaterial(this.starInstanceMaterial);
      this.starInstanceMaterial = null;
    }
    this.starRecords.clear();
    this.retiredInstanceIndices.length = 0;
    this.starCapacity = 0;
    this.starHighWaterMark = 0;

    if (this.controls !== null) {
      this.controls.dispose();
      this.controls = null;
    }

    for (const ship of this.activeMissionShips.values()) {
      this.disposeMissionShip(ship);
    }
    this.activeMissionShips.clear();

    this.selectedStarId = null;

    if (this.mountedCanvas !== null) {
      if (this.pointerDownHandler !== null) {
        this.mountedCanvas.removeEventListener("pointerdown", this.pointerDownHandler);
      }
      if (this.pointerUpHandler !== null) {
        this.mountedCanvas.removeEventListener("pointerup", this.pointerUpHandler);
      }
    }
    this.pointerDownHandler = null;
    this.pointerUpHandler = null;
    this.pointerDownPosition = null;
    this.onStarClick = null;
    this.onHomeClick = null;
    this.onStarLabelsUpdated = null;
    this.focusAnimation = null;

    this.disposeSkyboxBackdrop();
    for (const realmMesh of this.agentHomeGroup) {
      realmMesh.removeFromParent();
      disposeGeometry(realmMesh.geometry);
      disposeMaterial(realmMesh.material as Material | readonly Material[] | null | undefined);
    }
    this.agentHomeGroup = [];
    this.agentHomeCore = null;
    this.agentHomeHalo = null;
    this.agentHomeMist = null;
    if (this.scene !== null) {
      this.scene.traverse((object) => {
        if (!isMesh(object)) {
          return;
        }
        disposeGeometry(object.geometry);
        disposeMaterial(object.material as Material | readonly Material[] | null | undefined);
      });
      this.scene.clear();
      this.scene = null;
    }

    if (this.renderer !== null) {
      const renderer = this.renderer;
      this.renderer = null;
      try {
        if (this.renderLoopStarted) {
          this.renderLoopStarted = false;
          renderer.setAnimationLoop(null);
        }
        renderer.dispose();
      } catch {
        // dispose failure should not prevent other teardown work; surface via state.lastError above.
      }
    }

    this.camera = null;
    this.mountedCanvas = null;
  }
}

/**
 * Build a minimal synthetic ProjectStar pinned at the agent home anchor.
 * Used by the andromeda-home target branch in `getStarRecordForTarget`.
 * Position + radius are the load-bearing fields for ship placement,
 * tether endpoints, and orbit math; the rest are zero/empty fillers
 * satisfying the ProjectStar shape.
 */
/**
 * Deterministic 0..2π angle from a string. Used to give each fleetRunId
 * a stable orbit-cluster base angle so the same fleet always lands at
 * the same position around its target. Cheap FNV-1a-ish hash; not
 * cryptographic — only needs to be stable + uniform-enough.
 */
function hashStringToAngle(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return ((h >>> 0) / 0xffffffff) * Math.PI * 2;
}

function buildHomeAnchorSyntheticStar(radius: number = AGENT_HOME_RADIUS): ProjectStar {
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : AGENT_HOME_RADIUS;
  return {
    catalogEntry: {
      id: ANDROMEDA_HOME_STAR_ID,
      name: "Agent Home",
      absolutePath: "",
      stack: { languages: [], frameworks: [], packageManagers: [], runtimes: [] },
      gitState: {
        branch: null,
        remoteUrl: null,
        hasUncommittedChanges: false,
        aheadBy: 0,
        behindBy: 0
      },
      metrics: {
        linesOfCode: 0,
        fileCount: 0,
        lastScannedAt: new Date(0).toISOString(),
        linesByLanguage: {}
      },
      readmeSummary: null,
      devActions: [],
      localUrls: [],
      lifecycle: "selected"
    },
    position: { x: HOME_ANCHOR_X, y: HOME_ANCHOR_Y, z: HOME_ANCHOR_Z },
    radius: safeRadius,
    surfaceDensity: 0,
    lodState: "standard",
    overlays: [],
    activeMissionIds: [],
    activeWorkerIds: [],
    collisionZoneIds: [],
    memoryNodeIds: [],
    usageLedgerIds: []
  };
}
