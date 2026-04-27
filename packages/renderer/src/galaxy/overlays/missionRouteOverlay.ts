import {
  AdditiveBlending,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  OctahedronGeometry,
  Points,
  PointsMaterial,
  RingGeometry,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector3,
  type Material
} from "three";

import type {
  GalaxyPosition,
  ProjectStarOverlay,
  WorkerRuntime,
  WorkerStatus
} from "@andromeda/shared/domain/types";
import { getColorDesignToken } from "@andromeda/shared/design/tokens";

export interface MissionOverlayPayload {
  readonly overlay: ProjectStarOverlay & { readonly kind: "mission" };
  readonly originPosition: GalaxyPosition;
  readonly destinationPosition: GalaxyPosition;
  readonly routeColorTokenPath: string;
  readonly routeStatus?: "active" | "planning" | "blocked";
  readonly waypoints?: readonly GalaxyPosition[];
}

export interface WorkerOverlayPayload {
  readonly overlay: ProjectStarOverlay & { readonly kind: "worker" };
  readonly anchorPosition: GalaxyPosition;
  readonly runtimeColorTokenPath: string;
  readonly runtime?: WorkerRuntime;
  readonly status?: WorkerStatus;
}

export interface CollisionOverlayPayload {
  readonly overlay: ProjectStarOverlay & { readonly kind: "collision" };
  readonly anchorPosition: GalaxyPosition;
  readonly deniedColorTokenPath: string;
  readonly severityScale?: number;
}

export interface MemoryOverlayPayload {
  readonly overlay: ProjectStarOverlay & { readonly kind: "memory" };
  readonly anchorPosition: GalaxyPosition;
  readonly mistColorTokenPath: string;
  readonly memoryNodeCount?: number;
}

export interface UsageOverlayPayload {
  readonly overlay: ProjectStarOverlay & { readonly kind: "usage" };
  readonly anchorPosition: GalaxyPosition;
  readonly heatColorTokenPath: string;
  readonly heatLevel?: "cool" | "warm" | "hot";
}

export type ReviewState = "draft" | "ready" | "needs-work" | "merge-ready" | "blocked";

export interface ReviewOverlayPayload {
  readonly overlay: ProjectStarOverlay & { readonly kind: "review" };
  readonly anchorPosition: GalaxyPosition;
  readonly reviewColorTokenPath: string;
  readonly reviewState?: ReviewState;
}

export type OverlayRenderInput =
  | { readonly kind: "mission"; readonly payload: MissionOverlayPayload }
  | { readonly kind: "worker"; readonly payload: WorkerOverlayPayload }
  | { readonly kind: "collision"; readonly payload: CollisionOverlayPayload }
  | { readonly kind: "memory"; readonly payload: MemoryOverlayPayload }
  | { readonly kind: "usage"; readonly payload: UsageOverlayPayload }
  | { readonly kind: "review"; readonly payload: ReviewOverlayPayload };

export interface MissionRouteOverlayRenderer {
  render(payload: MissionOverlayPayload): void;
  clear(overlayId: string): void;
}

export interface WorkerOverlayRenderer {
  render(payload: WorkerOverlayPayload): void;
  clear(overlayId: string): void;
}

export interface CollisionOverlayRenderer {
  render(payload: CollisionOverlayPayload): void;
  clear(overlayId: string): void;
}

export interface MemoryOverlayRenderer {
  render(payload: MemoryOverlayPayload): void;
  clear(overlayId: string): void;
}

export interface UsageOverlayRenderer {
  render(payload: UsageOverlayPayload): void;
  clear(overlayId: string): void;
}

export interface ReviewOverlayRenderer {
  render(payload: ReviewOverlayPayload): void;
  clear(overlayId: string): void;
}

// ---------- helpers ----------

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

function colorFromToken(tokenPath: string): Color {
  return new Color(getColorDesignToken(tokenPath).value);
}

function vectorFromPosition(position: GalaxyPosition): Vector3 {
  return new Vector3(position.x, position.y, position.z);
}

interface OverlayEntry {
  readonly object: Object3D;
  readonly geometries: readonly BufferGeometry[];
  readonly materials: readonly Material[];
}

abstract class BaseOverlayRenderer<TPayload extends { readonly overlay: { readonly id: string } }> {
  protected readonly rootGroup: Group;
  protected readonly entries = new Map<string, OverlayEntry>();
  protected disposed = false;

  protected constructor(name: string) {
    this.rootGroup = new Group();
    this.rootGroup.name = name;
  }

  public render(payload: TPayload): void {
    if (this.disposed) {
      throw new Error(`${this.rootGroup.name}.render: renderer has been disposed.`);
    }
    this.clear(payload.overlay.id);
    const entry = this.build(payload);
    this.rootGroup.add(entry.object);
    this.entries.set(payload.overlay.id, entry);
  }

  public clear(overlayId: string): void {
    const entry = this.entries.get(overlayId);
    if (entry === undefined) {
      return;
    }
    this.rootGroup.remove(entry.object);
    for (const geometry of entry.geometries) {
      disposeGeometry(geometry);
    }
    for (const material of entry.materials) {
      disposeMaterial(material);
    }
    this.entries.delete(overlayId);
  }

  public attach(parent: object): void {
    if (this.disposed) {
      throw new Error(`${this.rootGroup.name}.attach: renderer has been disposed.`);
    }
    if (!(parent instanceof Object3D)) {
      throw new Error(`${this.rootGroup.name}.attach: parent must be a THREE.Object3D.`);
    }
    parent.add(this.rootGroup);
  }

  public detach(): void {
    const parent = this.rootGroup.parent;
    if (parent !== null) {
      parent.remove(this.rootGroup);
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    for (const overlayId of Array.from(this.entries.keys())) {
      this.clear(overlayId);
    }
    this.detach();
    this.disposed = true;
  }

  public getGroup(): Group {
    return this.rootGroup;
  }

  protected abstract build(payload: TPayload): OverlayEntry;
}

// ---------- mission route ----------

const MISSION_ROUTE_TUBE_RADIAL_SEGMENTS = 8;
const MISSION_ROUTE_TUBE_TUBULAR_SEGMENTS = 64;
const MISSION_ROUTE_TUBE_RADIUS = 0.35;

export class DefaultMissionRouteOverlayRenderer
  extends BaseOverlayRenderer<MissionOverlayPayload>
  implements MissionRouteOverlayRenderer
{
  public constructor() {
    super("mission-route-overlays");
  }

  protected build(payload: MissionOverlayPayload): OverlayEntry {
    const origin = vectorFromPosition(payload.originPosition);
    const destination = vectorFromPosition(payload.destinationPosition);
    const waypoints = (payload.waypoints ?? []).map(vectorFromPosition);

    const points: Vector3[] = [origin];
    if (waypoints.length === 0) {
      // Synthesize a gentle bezier arch by lifting the midpoint.
      const mid = origin.clone().add(destination).multiplyScalar(0.5);
      const perpendicular = new Vector3()
        .subVectors(destination, origin)
        .cross(new Vector3(0, 1, 0))
        .normalize();
      const arch = perpendicular.multiplyScalar(origin.distanceTo(destination) * 0.18);
      mid.add(arch);
      points.push(mid);
    } else {
      points.push(...waypoints);
    }
    points.push(destination);

    const curve = new CatmullRomCurve3(points, false, "catmullrom", 0.4);

    const tubeGeometry = new TubeGeometry(
      curve,
      MISSION_ROUTE_TUBE_TUBULAR_SEGMENTS,
      MISSION_ROUTE_TUBE_RADIUS,
      MISSION_ROUTE_TUBE_RADIAL_SEGMENTS,
      false
    );
    const routeColor = colorFromToken(payload.routeColorTokenPath);
    const tubeMaterial = new MeshBasicMaterial({
      color: routeColor,
      transparent: true,
      opacity: payload.routeStatus === "blocked" ? 0.4 : 0.85
    });
    (tubeMaterial as unknown as { blending?: number }).blending = AdditiveBlending;
    tubeMaterial.depthWrite = false;
    const tube = new Mesh(tubeGeometry, tubeMaterial);
    tube.name = `mission-route:${payload.overlay.id}`;

    // Add a thin guide line that traces the same curve for distant viewing.
    const sampled = curve.getSpacedPoints(MISSION_ROUTE_TUBE_TUBULAR_SEGMENTS);
    const lineGeometry = new BufferGeometry().setFromPoints(sampled);
    const lineMaterial = new LineBasicMaterial({
      color: routeColor,
      transparent: true,
      opacity: 0.5
    });
    const line = new Line(lineGeometry, lineMaterial);
    line.name = `mission-route-line:${payload.overlay.id}`;

    const group = new Group();
    group.name = `mission-route-overlay:${payload.overlay.id}`;
    group.add(tube);
    group.add(line);

    return {
      object: group,
      geometries: [tubeGeometry, lineGeometry],
      materials: [tubeMaterial, lineMaterial]
    };
  }
}

// ---------- worker ----------

const WORKER_GLYPH_BASE_RADIUS = 0.9;

export class DefaultWorkerOverlayRenderer
  extends BaseOverlayRenderer<WorkerOverlayPayload>
  implements WorkerOverlayRenderer
{
  public constructor() {
    super("worker-overlays");
  }

  protected build(payload: WorkerOverlayPayload): OverlayEntry {
    const status: WorkerStatus = payload.status ?? "idle";
    const { geometry, opacity } = this.geometryForStatus(status);
    const color = colorFromToken(payload.runtimeColorTokenPath);
    const material = new MeshBasicMaterial({
      color,
      transparent: opacity < 1,
      opacity
    });
    (material as unknown as { blending?: number }).blending = AdditiveBlending;
    material.depthWrite = false;
    const mesh = new Mesh(geometry, material);
    mesh.name = `worker-overlay:${payload.overlay.id}`;
    mesh.position.set(
      payload.anchorPosition.x,
      payload.anchorPosition.y + WORKER_GLYPH_BASE_RADIUS * 1.6,
      payload.anchorPosition.z
    );
    return {
      object: mesh,
      geometries: [geometry],
      materials: [material]
    };
  }

  private geometryForStatus(status: WorkerStatus): { readonly geometry: BufferGeometry; readonly opacity: number } {
    switch (status) {
      case "running":
        return { geometry: new ConeGeometry(WORKER_GLYPH_BASE_RADIUS, WORKER_GLYPH_BASE_RADIUS * 2, 12), opacity: 1 };
      case "planning":
        return { geometry: new OctahedronGeometry(WORKER_GLYPH_BASE_RADIUS, 0), opacity: 0.95 };
      case "blocked":
        return { geometry: new IcosahedronGeometry(WORKER_GLYPH_BASE_RADIUS, 0), opacity: 0.8 };
      case "complete":
        return { geometry: new SphereGeometry(WORKER_GLYPH_BASE_RADIUS, 16, 12), opacity: 0.9 };
      case "stopped":
        return {
          geometry: new CylinderGeometry(WORKER_GLYPH_BASE_RADIUS, WORKER_GLYPH_BASE_RADIUS, 0.4, 12),
          opacity: 0.5
        };
      case "idle":
      default:
        return {
          geometry: new SphereGeometry(WORKER_GLYPH_BASE_RADIUS * 0.85, 12, 8),
          opacity: 0.7
        };
    }
  }
}

// ---------- collision ----------

const COLLISION_BASE_RADIUS = 4;

export class DefaultCollisionOverlayRenderer
  extends BaseOverlayRenderer<CollisionOverlayPayload>
  implements CollisionOverlayRenderer
{
  public constructor() {
    super("collision-overlays");
  }

  protected build(payload: CollisionOverlayPayload): OverlayEntry {
    const severity = Math.max(0.25, Math.min(3, payload.severityScale ?? 1));
    const radius = COLLISION_BASE_RADIUS * severity;
    const geometry = new SphereGeometry(radius, 24, 16);
    const color = colorFromToken(payload.deniedColorTokenPath);
    const material = new MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.18 + severity * 0.05
    });
    material.depthWrite = false;
    const mesh = new Mesh(geometry, material);
    mesh.name = `collision-overlay:${payload.overlay.id}`;
    mesh.position.set(payload.anchorPosition.x, payload.anchorPosition.y, payload.anchorPosition.z);
    return {
      object: mesh,
      geometries: [geometry],
      materials: [material]
    };
  }
}

// ---------- memory ----------

const MEMORY_BASE_PARTICLES = 60;

export class DefaultMemoryOverlayRenderer
  extends BaseOverlayRenderer<MemoryOverlayPayload>
  implements MemoryOverlayRenderer
{
  public constructor() {
    super("memory-overlays");
  }

  protected build(payload: MemoryOverlayPayload): OverlayEntry {
    const nodeCount = payload.memoryNodeCount ?? 0;
    const particleCount = Math.max(8, MEMORY_BASE_PARTICLES + Math.min(240, nodeCount * 4));
    const ringRadius = 5 + Math.min(12, Math.sqrt(Math.max(0, nodeCount)) * 0.6);
    const positions = new Float32Array(particleCount * 3);
    const phi = (Math.sqrt(5) - 1) * 0.5;
    for (let index = 0; index < particleCount; index += 1) {
      const angle = (index / particleCount) * Math.PI * 2;
      const radial = ringRadius + Math.sin(index * phi * Math.PI * 2) * 0.6;
      const verticalJitter = Math.sin(index * 1.7) * 0.45;
      positions[index * 3] = Math.cos(angle) * radial;
      positions[index * 3 + 1] = verticalJitter;
      positions[index * 3 + 2] = Math.sin(angle) * radial;
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    const color = colorFromToken(payload.mistColorTokenPath);
    const material = new PointsMaterial({
      color,
      size: 0.55,
      transparent: true,
      opacity: 0.65,
      sizeAttenuation: true,
      depthWrite: false
    });
    (material as unknown as { blending?: number }).blending = AdditiveBlending;
    const points = new Points(geometry, material);
    points.name = `memory-overlay:${payload.overlay.id}`;
    points.position.set(payload.anchorPosition.x, payload.anchorPosition.y, payload.anchorPosition.z);
    return {
      object: points,
      geometries: [geometry],
      materials: [material]
    };
  }
}

// ---------- usage ----------

const USAGE_RING_INNER = 5;
const USAGE_RING_OUTER = 7;

export class DefaultUsageOverlayRenderer
  extends BaseOverlayRenderer<UsageOverlayPayload>
  implements UsageOverlayRenderer
{
  public constructor() {
    super("usage-overlays");
  }

  protected build(payload: UsageOverlayPayload): OverlayEntry {
    const heat: "cool" | "warm" | "hot" = payload.heatLevel ?? this.heatFromTokenPath(payload.heatColorTokenPath);
    const opacity = heat === "hot" ? 0.85 : heat === "warm" ? 0.6 : 0.4;
    const geometry = new RingGeometry(USAGE_RING_INNER, USAGE_RING_OUTER, 48);
    const color = colorFromToken(payload.heatColorTokenPath);
    const material = new MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      side: 2 // DoubleSide
    });
    (material as unknown as { blending?: number }).blending = AdditiveBlending;
    material.depthWrite = false;
    const mesh = new Mesh(geometry, material);
    mesh.name = `usage-overlay:${payload.overlay.id}`;
    mesh.rotation.x = Math.PI / 2;
    mesh.position.set(payload.anchorPosition.x, payload.anchorPosition.y, payload.anchorPosition.z);
    return {
      object: mesh,
      geometries: [geometry],
      materials: [material]
    };
  }

  private heatFromTokenPath(tokenPath: string): "cool" | "warm" | "hot" {
    if (tokenPath.endsWith("hotTrace")) {
      return "hot";
    }
    if (tokenPath.endsWith("warmTrace")) {
      return "warm";
    }
    return "cool";
  }
}

// ---------- review ----------

const REVIEW_FLAG_HEIGHT = 4;
const REVIEW_FLAG_BANNER_RADIUS = 1.4;

export class DefaultReviewOverlayRenderer
  extends BaseOverlayRenderer<ReviewOverlayPayload>
  implements ReviewOverlayRenderer
{
  public constructor() {
    super("review-overlays");
  }

  protected build(payload: ReviewOverlayPayload): OverlayEntry {
    const state: ReviewState = payload.reviewState ?? "draft";
    const color = colorFromToken(payload.reviewColorTokenPath);

    const group = new Group();
    group.name = `review-overlay:${payload.overlay.id}`;

    // Pole.
    const poleGeometry = new CylinderGeometry(0.08, 0.08, REVIEW_FLAG_HEIGHT, 8);
    const poleMaterial = new MeshBasicMaterial({ color, transparent: true, opacity: 0.85 });
    const pole = new Mesh(poleGeometry, poleMaterial);
    pole.position.y = REVIEW_FLAG_HEIGHT / 2;
    group.add(pole);

    // Banner — torus segment, scaled differently per state.
    const bannerScale = this.bannerScaleForState(state);
    const bannerGeometry = new TorusGeometry(REVIEW_FLAG_BANNER_RADIUS, 0.18, 8, 24, Math.PI);
    const bannerMaterial = new MeshBasicMaterial({
      color,
      transparent: true,
      opacity: state === "blocked" ? 0.55 : 0.9
    });
    (bannerMaterial as unknown as { blending?: number }).blending = AdditiveBlending;
    bannerMaterial.depthWrite = false;
    const banner = new Mesh(bannerGeometry, bannerMaterial);
    banner.position.y = REVIEW_FLAG_HEIGHT - 0.6;
    banner.rotation.z = Math.PI / 2;
    banner.scale.setScalar(bannerScale);
    group.add(banner);

    group.position.set(
      payload.anchorPosition.x,
      payload.anchorPosition.y + 0.5,
      payload.anchorPosition.z
    );

    return {
      object: group,
      geometries: [poleGeometry, bannerGeometry],
      materials: [poleMaterial, bannerMaterial]
    };
  }

  private bannerScaleForState(state: ReviewState): number {
    switch (state) {
      case "merge-ready":
        return 1.4;
      case "ready":
        return 1.2;
      case "needs-work":
        return 1.05;
      case "blocked":
        return 0.95;
      case "draft":
      default:
        return 1;
    }
  }
}
