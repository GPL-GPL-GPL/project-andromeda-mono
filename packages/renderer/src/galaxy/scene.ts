import {
  BufferAttribute,
  BufferGeometry as ThreeBufferGeometry,
  Color,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  OctahedronGeometry,
  PerspectiveCamera,
  Points,
  PointsMaterial,
  Raycaster,
  RingGeometry,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
  type BufferGeometry,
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
const BACKGROUND_STAR_COUNT = 2400;
const BACKGROUND_FAR_RADIUS = 1800;
const BACKGROUND_NEAR_RADIUS = 600;
const AGENT_HOME_RADIUS = 18;
const AGENT_HOME_HALO_RADIUS = 36;
const SCROLL_ZOOM_STEP = 18;
const SCROLL_ZOOM_MIN_Z = 80;
const SCROLL_ZOOM_MAX_Z = 900;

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

interface StarInstanceRecord {
  readonly instanceIndex: number;
  star: ProjectStar;
}

interface MissionShipRecord {
  readonly targetStarId: string;
  readonly runtime: WorkerRuntime;
  readonly indexAtTarget: number;
  readonly phaseOffset: number;
  readonly mesh: Mesh;
  readonly material: MeshBasicMaterial;
}

/**
 * Map a `WorkerRuntime` to the design-token path that paints its agent
 * ship. Both API runtimes (`openai-api` / `anthropic-api`) share the
 * `apiWorker` token — that's a documented existing limitation in the
 * runtimeIdentity tree (HANDOFF #9).
 */
function runtimeIdentityTokenPath(runtime: WorkerRuntime): string {
  switch (runtime) {
    case "codex-cli":
      return "runtimeIdentity.codexWorker";
    case "claude-code-cli":
      return "runtimeIdentity.claudeWorker";
    case "openai-api":
    case "anthropic-api":
      return "runtimeIdentity.apiWorker";
  }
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

  private readonly instancedMaterialFactory: InstancedRecipeMaterialFactory;
  private starInstancedMesh: InstancedMesh | null = null;
  private starInstanceMaterial: Material | null = null;
  private readonly starRecords = new Map<string, StarInstanceRecord>();
  private readonly retiredInstanceIndices: number[] = [];
  private starCapacity = 0;
  private starHighWaterMark = 0;

  private backgroundStars: Points | null = null;
  private backgroundStarMaterial: PointsMaterial | null = null;
  private backgroundStarGeometry: ThreeBufferGeometry | null = null;
  private agentHomeCore: Mesh | null = null;
  private agentHomeHalo: Mesh | null = null;
  private agentHomeGroup: Mesh[] = [];
  /**
   * One ship mesh per active mission. Map keyed by missionId so two
   * missions on the same target each get their own glyph.
   */
  private readonly activeMissionShips = new Map<string, MissionShipRecord>();
  private selectedStarHalo: {
    starId: string;
    shellMesh: Mesh;
    shellMaterial: MeshBasicMaterial;
    ringMesh: Mesh;
    ringMaterial: MeshBasicMaterial;
  } | null = null;
  private controls: OrbitControls | null = null;
  private pointerDownPosition: { x: number; y: number } | null = null;
  private pointerDownHandler: ((event: PointerEvent) => void) | null = null;
  private pointerUpHandler: ((event: PointerEvent) => void) | null = null;
  private onStarClick: ((starId: string) => void) | null = null;
  private onStarLabelsUpdated: ((labels: readonly StarLabelPosition[]) => void) | null = null;
  private focusAnimation: { targetEnd: Vector3; cameraEnd: Vector3 } | null = null;

  public constructor(
    instancedMaterialFactory: InstancedRecipeMaterialFactory = new DefaultInstancedRecipeMaterialFactory()
  ) {
    this.instancedMaterialFactory = instancedMaterialFactory;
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
          ? (globalThis as { devicePixelRatio: number }).devicePixelRatio
          : 1;
      renderer.setPixelRatio(devicePixelRatioValue);
      renderer.setSize(initialWidth, initialHeight, false);

      const scene = new Scene();
      const sceneBackground = new Color(readDesignTokenValue("appChrome.shellSurface"));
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

      this.installBackgroundStarfield(scene);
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
      // Static camera by user request — animation loop only renders frames and
      // applies a slow pulse on agent home so the scene doesn't feel frozen.
      // Camera position stays at the user's last scroll-zoom value.
      renderer.setAnimationLoop(() => {
        this.advanceAgentHomePulse();
        this.advanceActiveMissionShips();
        this.advanceSelectionHalo();
        this.advanceFocusAnimation();
        if (this.controls !== null) {
          this.controls.update();
        }
        this.renderFrame();
        this.publishStarLabels();
      });
      this.renderLoopStarted = true;
      if (!this.renderFrame()) {
        throw new Error(this.state.lastError ?? "Galaxy scene initial render failed.");
      }

      this.state = {
        status: "mounted",
        mountedCanvasId: canvasId,
        lastFrameAt: new Date().toISOString(),
        instancedStarCount: 0,
        activeRealms: ["agent-home", "background-starfield"],
        lastError: null
      };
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

    this.state = {
      ...this.state,
      instancedStarCount: this.starRecords.size,
      lastFrameAt: new Date().toISOString()
    };

    // Stars moved or arrived — re-sync any active mission rings to the
    // updated positions. Cheap (touches only rings already in the map).
    this.repositionActiveMissionShips();
    this.repositionSelectionHalo();

    // If a star was selected before it had been materialized (dormant ->
    // selected lifecycle change between renders), instate the halo now
    // that the record exists.
    if (this.selectedStarHalo === null) {
      // intentional: selectedStarId is internal, not exposed; a re-call to
      // setSelectedStarId from the App on lifecycle change is the public
      // contract. No dormant-star halo upgrade here.
    }
  }

  public setActiveMissions(missions: readonly ActiveMissionDescriptor[]): void {
    const scene = this.scene;
    if (scene === null) {
      return;
    }

    // Build the next set of ids and a lookup for descriptors so we can
    // diff by missionId.
    const incoming = new Map<string, ActiveMissionDescriptor>();
    for (const mission of missions) {
      incoming.set(mission.missionId, mission);
    }

    // Remove ships whose mission is no longer active.
    for (const [missionId, ship] of this.activeMissionShips) {
      if (!incoming.has(missionId)) {
        this.disposeMissionShip(ship);
        this.activeMissionShips.delete(missionId);
      }
    }

    // Add ships for missions that just entered the active set, choosing
    // a stable per-target index so two ships on the same star don't stack.
    for (const mission of missions) {
      if (this.activeMissionShips.has(mission.missionId)) {
        continue;
      }
      const record = this.starRecords.get(mission.targetStarId);
      if (record === undefined) {
        // Star not materialized — skip; reposition pass will catch it
        // when setStars runs.
        continue;
      }
      const indexAtTarget = this.countShipsForTarget(mission.targetStarId);
      const phaseOffset = (indexAtTarget * Math.PI * 2) / 5; // up to 5 evenly-spaced ships before we wrap
      const ship = this.createMissionShip(record.star, mission.runtime, indexAtTarget, phaseOffset);
      scene.add(ship.mesh);
      this.activeMissionShips.set(mission.missionId, {
        targetStarId: mission.targetStarId,
        runtime: mission.runtime,
        indexAtTarget,
        phaseOffset,
        mesh: ship.mesh,
        material: ship.material
      });
    }
  }

  private countShipsForTarget(targetStarId: string): number {
    let count = 0;
    for (const ship of this.activeMissionShips.values()) {
      if (ship.targetStarId === targetStarId) {
        count += 1;
      }
    }
    return count;
  }

  private createMissionShip(
    star: ProjectStar,
    runtime: WorkerRuntime,
    indexAtTarget: number,
    phaseOffset: number
  ): { mesh: Mesh; material: MeshBasicMaterial } {
    const baseRadius = star.radius > 0 ? star.radius : 1;
    const shipRadius = Math.max(0.6, baseRadius * 0.18);
    const geometry = new OctahedronGeometry(shipRadius, 0);
    const material = new MeshBasicMaterial({
      color: new Color(readDesignTokenValue(runtimeIdentityTokenPath(runtime))),
      transparent: true,
      opacity: 0.92
    });
    const mesh = new Mesh(geometry, material);
    // Initial position so the ship doesn't pop in at the planet's center
    // before the first frame computes orbit. Use phase offset for variety.
    const orbitRadius = baseRadius * 2.2 + 0.4 * indexAtTarget;
    mesh.position.set(
      star.position.x + Math.cos(phaseOffset) * orbitRadius,
      star.position.y,
      star.position.z + Math.sin(phaseOffset) * orbitRadius
    );
    return { mesh, material };
  }

  private repositionActiveMissionShips(): void {
    // Setting target position on each ship's record happens implicitly:
    // the orbit math reads the latest record.star.position every frame in
    // advanceActiveMissionShips. So this pass only needs to drop ships
    // whose target star has been removed from the scene entirely.
    for (const [missionId, ship] of this.activeMissionShips) {
      if (!this.starRecords.has(ship.targetStarId)) {
        this.disposeMissionShip(ship);
        this.activeMissionShips.delete(missionId);
      }
    }
  }

  private disposeMissionShip(ship: MissionShipRecord): void {
    ship.mesh.removeFromParent();
    disposeGeometry(ship.mesh.geometry);
    disposeMaterial(ship.material);
  }

  /**
   * Apparent angular size = radius / distance. Holding this ratio constant
   * across stars makes every focused planet occupy the same fraction of
   * viewport regardless of its world radius. 0.18 puts the planet at ~36%
   * of viewport height with the current 55-deg FOV — prominent but with
   * enough framing that surface detail and the active-mission ring fit.
   */
  private static readonly FOCUS_TARGET_RADIUS_RATIO = 0.18;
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
    const desired = radius / DefaultGalaxyScene.FOCUS_TARGET_RADIUS_RATIO;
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
  }

  private advanceFocusAnimation(): void {
    const focus = this.focusAnimation;
    const camera = this.camera;
    const controls = this.controls;
    if (focus === null || camera === null || controls === null) {
      return;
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
  }

  private publishStarLabels(): void {
    const callback = this.onStarLabelsUpdated;
    const camera = this.camera;
    const canvas = this.mountedCanvas;
    if (callback === null || camera === null || canvas === null) {
      return;
    }
    if (this.starRecords.size === 0) {
      callback([]);
      return;
    }
    const width = canvas.clientWidth || canvas.width || 1;
    const height = canvas.clientHeight || canvas.height || 1;
    const projected = new Vector3();
    const labels: StarLabelPosition[] = [];
    for (const [starId, record] of this.starRecords) {
      const { position, radius } = record.star;
      // Anchor the label slightly above the star (along +Y in world space).
      const offset = (radius > 0 ? radius : 1) * 1.4;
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
  }

  private advanceActiveMissionShips(): void {
    if (this.activeMissionShips.size === 0) {
      return;
    }
    const elapsedSeconds = Math.max(0, (Date.now() - this.mountedAtMs) / 1000);
    const angularSpeed = 0.7; // radians per second
    const tilt = (10 * Math.PI) / 180; // 10 degrees off equatorial for visual interest

    for (const ship of this.activeMissionShips.values()) {
      const record = this.starRecords.get(ship.targetStarId);
      if (record === undefined) {
        continue;
      }
      const baseRadius = record.star.radius > 0 ? record.star.radius : 1;
      const orbitRadius = baseRadius * 2.2 + 0.4 * ship.indexAtTarget;
      const theta = elapsedSeconds * angularSpeed + ship.phaseOffset;
      // Parametric orbit on a tilted plane.
      const x = record.star.position.x + Math.cos(theta) * orbitRadius;
      const y = record.star.position.y + Math.sin(theta) * orbitRadius * Math.sin(tilt);
      const z = record.star.position.z + Math.sin(theta) * orbitRadius * Math.cos(tilt);
      ship.mesh.position.set(x, y, z);
      // Slight self-rotation makes the octahedron read as "alive" rather
      // than a static blob.
      ship.mesh.rotation.x = elapsedSeconds * 1.4;
      ship.mesh.rotation.y = elapsedSeconds * 0.9;
    }
  }

  // ---- Selection halo ----------------------------------------------------
  // Mirrors the active-mission ring code path: setSelectedStarId is the
  // single-slot entry point, repositionSelectionHalo runs from setStars,
  // advanceSelectionHalo runs each frame. Disposes via teardownInternals.

  public setSelectedStarId(starId: string | null): void {
    const scene = this.scene;
    if (scene === null) {
      return;
    }
    const current = this.selectedStarHalo;
    if (current !== null && current.starId === starId) {
      return;
    }
    if (current !== null) {
      this.disposeSelectionHalo(current);
      this.selectedStarHalo = null;
    }
    if (starId === null) {
      return;
    }
    const record = this.starRecords.get(starId);
    if (record === undefined) {
      // Star not materialized yet (likely dormant). Stay cleared; the next
      // setStars call will pull this up via repositionSelectionHalo (which
      // also covers create-on-arrival).
      return;
    }
    const halo = this.createSelectionHalo(record.star);
    scene.add(halo.shellMesh);
    scene.add(halo.ringMesh);
    this.selectedStarHalo = { starId, ...halo };
  }

  private createSelectionHalo(star: ProjectStar): {
    shellMesh: Mesh;
    shellMaterial: MeshBasicMaterial;
    ringMesh: Mesh;
    ringMaterial: MeshBasicMaterial;
  } {
    const baseRadius = star.radius > 0 ? star.radius : 1;

    // Layer 1: soft outer atmosphere shell. Subtle but present —
    // signals "this planet is selected" with a low-frequency breath.
    const shellGeometry = new IcosahedronGeometry(baseRadius * 1.55, 2);
    const shellMaterial = new MeshBasicMaterial({
      color: new Color(readDesignTokenValue("mechanicalWorlds.selectedProjectAtmosphere")),
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
      side: 1 // BackSide
    });
    const shellMesh = new Mesh(shellGeometry, shellMaterial);
    shellMesh.position.set(star.position.x, star.position.y, star.position.z);

    // Layer 2: bold flat ring driven by missionRoutes.activePath. Same
    // construction the active-mission ring used so the visual the user
    // already liked maps onto selection.
    const ringInner = baseRadius * 1.7;
    const ringOuter = baseRadius * 2.05;
    const ringGeometry = new RingGeometry(ringInner, ringOuter, 64);
    const ringMaterial = new MeshBasicMaterial({
      color: new Color(readDesignTokenValue("missionRoutes.activePath")),
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      side: 2 // DoubleSide so the ring is visible from either pole.
    });
    const ringMesh = new Mesh(ringGeometry, ringMaterial);
    ringMesh.position.set(star.position.x, star.position.y, star.position.z);

    return { shellMesh, shellMaterial, ringMesh, ringMaterial };
  }

  private disposeSelectionHalo(halo: NonNullable<typeof this.selectedStarHalo>): void {
    halo.shellMesh.removeFromParent();
    disposeGeometry(halo.shellMesh.geometry);
    disposeMaterial(halo.shellMaterial);
    halo.ringMesh.removeFromParent();
    disposeGeometry(halo.ringMesh.geometry);
    disposeMaterial(halo.ringMaterial);
  }

  private repositionSelectionHalo(): void {
    const halo = this.selectedStarHalo;
    if (halo === null) {
      return;
    }
    const record = this.starRecords.get(halo.starId);
    if (record === undefined) {
      // Star removed — drop the halo.
      this.disposeSelectionHalo(halo);
      this.selectedStarHalo = null;
      return;
    }
    halo.shellMesh.position.set(record.star.position.x, record.star.position.y, record.star.position.z);
    halo.ringMesh.position.set(record.star.position.x, record.star.position.y, record.star.position.z);
  }

  private advanceSelectionHalo(): void {
    const halo = this.selectedStarHalo;
    if (halo === null) {
      return;
    }
    const elapsedSeconds = Math.max(0, (Date.now() - this.mountedAtMs) / 1000);
    // Shell: slow opacity breath between 0.25 and 0.42 + slow Y spin.
    halo.shellMaterial.opacity = 0.335 + Math.sin(elapsedSeconds * 1.2) * 0.085;
    halo.shellMesh.rotation.y = elapsedSeconds * 0.06;
    // Ring: matches the (former) active-mission ring rotation + breath
    // pattern so the selection visual feels lively without going frantic.
    halo.ringMesh.rotation.z = elapsedSeconds * 0.6;
    halo.ringMesh.scale.setScalar(1 + Math.sin(elapsedSeconds * 2.4) * 0.06);
  }

  public getState(): GalaxySceneState {
    return this.state;
  }

  public sampleDiagnostics(): RendererDiagnostics {
    const renderer = this.renderer;
    const sampledAt = new Date().toISOString();
    if (renderer === null) {
      return {
        framesPerSecond: 0,
        drawCalls: 0,
        triangleCount: 0,
        geometryMemoryBytes: 0,
        textureMemoryBytes: 0,
        selectedObjectId: null,
        sampledAt
      };
    }

    const info = (renderer as unknown as {
      info?: {
        render?: { calls?: number; triangles?: number };
        memory?: { geometries?: number; textures?: number };
      };
    }).info;

    return {
      framesPerSecond: 0,
      drawCalls: info?.render?.calls ?? 0,
      triangleCount: info?.render?.triangles ?? 0,
      geometryMemoryBytes: info?.memory?.geometries ?? 0,
      textureMemoryBytes: info?.memory?.textures ?? 0,
      selectedObjectId: null,
      sampledAt
    };
  }

  private installBackgroundStarfield(scene: Scene): void {
    const positions = new Float32Array(BACKGROUND_STAR_COUNT * 3);
    const colors = new Float32Array(BACKGROUND_STAR_COUNT * 3);
    const cool = new Color(readDesignTokenValue("galaxyRealms.backgroundNebula"));
    const warm = new Color(readDesignTokenValue("galaxyRealms.agentHomeHalo"));

    for (let i = 0; i < BACKGROUND_STAR_COUNT; i += 1) {
      // Random point in a spherical shell between near and far radii (uniform-ish).
      const u = Math.random();
      const v = Math.random();
      const theta = 2 * Math.PI * u;
      const phi = Math.acos(2 * v - 1);
      const radius = BACKGROUND_NEAR_RADIUS + Math.random() * (BACKGROUND_FAR_RADIUS - BACKGROUND_NEAR_RADIUS);

      const x = radius * Math.sin(phi) * Math.cos(theta);
      const y = radius * Math.sin(phi) * Math.sin(theta);
      const z = radius * Math.cos(phi);

      const offset = i * 3;
      positions[offset] = x;
      positions[offset + 1] = y;
      positions[offset + 2] = z;

      // Blend between two tokenized hues so the field doesn't feel monochrome.
      const blend = Math.random();
      const r = cool.r + (warm.r - cool.r) * blend;
      const g = cool.g + (warm.g - cool.g) * blend;
      const b = cool.b + (warm.b - cool.b) * blend;
      const intensity = 0.4 + Math.random() * 0.6;
      colors[offset] = r * intensity;
      colors[offset + 1] = g * intensity;
      colors[offset + 2] = b * intensity;
    }

    const geometry = new ThreeBufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setAttribute("color", new BufferAttribute(colors, 3));

    const material = new PointsMaterial({
      size: 1.1,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false
    });

    const points = new Points(geometry, material);
    scene.add(points);

    this.backgroundStars = points;
    this.backgroundStarMaterial = material;
    this.backgroundStarGeometry = geometry;
  }

  private installAgentHome(scene: Scene): void {
    const coreColor = new Color(readDesignTokenValue("galaxyRealms.agentHomeCore"));
    const haloColor = new Color(readDesignTokenValue("galaxyRealms.agentHomeHalo"));

    // Using MeshBasicMaterial here intentionally: it routes through a no-lighting
    // flat path that always compiles under WebGL2, while MeshStandardMaterial
    // requires a populated light list to avoid washed-out output. The agent
    // home doesn't need PBR shading to read as a glowing core.
    const coreGeometry = new IcosahedronGeometry(AGENT_HOME_RADIUS, 1);
    const coreMaterial = new MeshBasicMaterial({
      color: coreColor,
      transparent: false
    });
    const core = new Mesh(coreGeometry, coreMaterial);
    scene.add(core);

    const haloGeometry = new IcosahedronGeometry(AGENT_HOME_HALO_RADIUS, 2);
    const haloMaterial = new MeshBasicMaterial({
      color: haloColor,
      transparent: true,
      opacity: 0.18,
      depthWrite: false
    });
    const halo = new Mesh(haloGeometry, haloMaterial);
    scene.add(halo);

    this.agentHomeCore = core;
    this.agentHomeHalo = halo;
    this.agentHomeGroup = [core, halo];
  }

  private installAmbientLighting(scene: Scene): void {
    // No-op for now: project star instanced material and agent home both use
    // MeshBasicMaterial which ignores lights. Keeping this method as a stable
    // insertion point for future PBR upgrades once the realm-level
    // MeshStandardMaterial paths are wired into the main scene.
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
    const mesh = this.starInstancedMesh;
    const onClick = this.onStarClick;
    if (camera === null || mesh === null || onClick === null) {
      return;
    }

    // Convert client coords to normalized device coords (-1..1).
    const rect = canvas.getBoundingClientRect();
    const ndcX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((event.clientY - rect.top) / rect.height) * 2 - 1);

    const raycaster = new Raycaster();
    raycaster.setFromCamera(new Vector2(ndcX, ndcY), camera);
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

  private advanceAgentHomePulse(): void {
    const core = this.agentHomeCore;
    const halo = this.agentHomeHalo;
    if (core === null || halo === null) {
      return;
    }
    const elapsedSeconds = Math.max(0, (Date.now() - this.mountedAtMs) / 1000);
    const pulse = 1 + Math.sin(elapsedSeconds * 1.4) * 0.04;
    core.rotation.y = elapsedSeconds * 0.24;
    core.rotation.x = elapsedSeconds * 0.11;
    halo.rotation.y = -elapsedSeconds * 0.08;
    halo.scale.setScalar(pulse);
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
    if (this.resizeObserver !== null) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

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

    if (this.selectedStarHalo !== null) {
      this.disposeSelectionHalo(this.selectedStarHalo);
      this.selectedStarHalo = null;
    }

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
    this.onStarLabelsUpdated = null;
    this.focusAnimation = null;

    if (this.backgroundStars !== null) {
      this.backgroundStars.removeFromParent();
      this.backgroundStars = null;
    }
    if (this.backgroundStarGeometry !== null) {
      disposeGeometry(this.backgroundStarGeometry);
      this.backgroundStarGeometry = null;
    }
    if (this.backgroundStarMaterial !== null) {
      disposeMaterial(this.backgroundStarMaterial);
      this.backgroundStarMaterial = null;
    }
    for (const realmMesh of this.agentHomeGroup) {
      realmMesh.removeFromParent();
      disposeGeometry(realmMesh.geometry);
      disposeMaterial(realmMesh.material as Material | readonly Material[] | null | undefined);
    }
    this.agentHomeGroup = [];
    this.agentHomeCore = null;
    this.agentHomeHalo = null;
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
