import {
  BoxGeometry,
  BufferGeometry,
  Color,
  Group,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Material,
  type Object3D
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

import {
  applyWorkflowAtlas3dPositionOverrides,
  buildWorkflowAtlas3dLayout
} from "./layout";
import { screenPointToAtlasDragPlanePosition } from "./interaction";
import type {
  WorkflowAtlas3dLayout,
  WorkflowAtlas3dLayoutMode,
  WorkflowAtlas3dLayoutNode,
  WorkflowAtlas3dNodePosition,
  WorkflowAtlas3dScene,
  WorkflowAtlas3dSceneInput,
  WorkflowAtlas3dSceneMountOptions,
  WorkflowAtlas3dSelection
} from "./types";

const CARD_WIDTH = 180;
const CARD_HEIGHT = 78;
const CARD_DEPTH = 8;
const SUSPENSION_HEIGHT = 96;
const CAMERA_FOV = 52;
const CAMERA_NEAR = 0.1;
const CAMERA_FAR = 8000;

interface NodeVisual {
  readonly nodeId: string;
  readonly mesh: Mesh<BoxGeometry, MeshBasicMaterial>;
  readonly label: HTMLDivElement;
}

interface DragState {
  readonly nodeId: string;
  readonly pointerId: number;
  readonly planePoint: Vector3;
  readonly planeNormal: Vector3;
  readonly offset: Vector3;
  readonly startX: number;
  readonly startY: number;
  moved: boolean;
}

function disposeMaterial(material: Material | readonly Material[] | null | undefined): void {
  if (material === null || material === undefined) return;
  const materials: readonly Material[] = Array.isArray(material) ? material : [material];
  for (const entry of materials) {
    entry.dispose();
  }
}

function disposeObject(object: Object3D): void {
  if (object instanceof Mesh || object instanceof Line) {
    const candidate = object as Object3D & {
      geometry?: { dispose(): void };
      material?: Material | readonly Material[];
    };
    candidate.geometry?.dispose();
    disposeMaterial(candidate.material);
  }
}

export class DefaultWorkflowAtlas3dScene implements WorkflowAtlas3dScene {
  private renderer: WebGLRenderer | null = null;
  private scene: Scene | null = null;
  private camera: PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private overlayRoot: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private input: WorkflowAtlas3dSceneInput | null = null;
  private layoutMode: WorkflowAtlas3dLayoutMode = "spine-ribs";
  private layout: WorkflowAtlas3dLayout | null = null;
  private selectedNodeId: string | null = null;
  private nodeGroup: Group | null = null;
  private lineGroup: Group | null = null;
  private readonly nodeVisuals = new Map<string, NodeVisual>();
  private readonly positionOverrides = new Map<string, WorkflowAtlas3dNodePosition>();
  private dragState: DragState | null = null;
  private onSelect: ((selection: WorkflowAtlas3dSelection | null) => void) | null = null;
  private onPositionsChanged: ((positions: readonly WorkflowAtlas3dNodePosition[]) => void) | null = null;
  private pointerDownHandler: ((event: PointerEvent) => void) | null = null;
  private pointerMoveHandler: ((event: PointerEvent) => void) | null = null;
  private pointerUpHandler: ((event: PointerEvent) => void) | null = null;

  public async mount(options: WorkflowAtlas3dSceneMountOptions): Promise<void> {
    if (this.renderer !== null) {
      throw new Error("WorkflowAtlas3dScene is already mounted.");
    }

    const context = options.canvas.getContext("webgl2");
    if (context === null) {
      throw new Error("WorkflowAtlas3dScene requires WebGL2.");
    }

    this.canvas = options.canvas;
    this.overlayRoot = options.overlayRoot;
    this.onSelect = options.onSelect ?? null;
    this.onPositionsChanged = options.onPositionsChanged ?? null;

    const renderer = new WebGLRenderer({
      canvas: options.canvas,
      antialias: true,
      powerPreference: "high-performance"
    });
    const scene = new Scene();
    scene.background = new Color(readDesignTokenValue("appChrome.shellSurface"));
    const camera = new PerspectiveCamera(CAMERA_FOV, 1, CAMERA_NEAR, CAMERA_FAR);
    camera.position.set(420, 360, 980);
    camera.lookAt(0, 0, 0);

    const controls = new OrbitControls(camera, options.canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 180;
    controls.maxDistance = 3600;
    controls.zoomSpeed = 0.85;
    controls.rotateSpeed = 0.65;
    controls.panSpeed = 0.75;
    controls.target.set(0, 0, 0);
    controls.update();

    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.controls = controls;
    this.nodeGroup = new Group();
    this.lineGroup = new Group();
    scene.add(this.lineGroup);
    scene.add(this.nodeGroup);

    this.installPointerInteraction(options.canvas);
    this.installResizeObserver(options.canvas);
    this.resetCamera();
    this.rebuildScene();
    renderer.setAnimationLoop(() => {
      controls.update();
      this.renderFrame();
    });
  }

  public async unmount(): Promise<void> {
    if (this.renderer !== null) {
      this.renderer.setAnimationLoop(null);
    }
    if (this.resizeObserver !== null) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.canvas !== null) {
      if (this.pointerDownHandler !== null) this.canvas.removeEventListener("pointerdown", this.pointerDownHandler);
      if (this.pointerMoveHandler !== null) this.canvas.removeEventListener("pointermove", this.pointerMoveHandler);
      if (this.pointerUpHandler !== null) this.canvas.removeEventListener("pointerup", this.pointerUpHandler);
      if (this.pointerUpHandler !== null) this.canvas.removeEventListener("pointercancel", this.pointerUpHandler);
    }
    this.pointerDownHandler = null;
    this.pointerMoveHandler = null;
    this.pointerUpHandler = null;
    this.controls?.dispose();
    this.controls = null;
    this.clearVisuals();
    this.overlayRoot?.replaceChildren();
    this.scene?.traverse(disposeObject);
    this.scene?.clear();
    this.renderer?.dispose();
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.canvas = null;
    this.overlayRoot = null;
    this.nodeGroup = null;
    this.lineGroup = null;
    this.dragState = null;
  }

  public setInput(input: WorkflowAtlas3dSceneInput): void {
    this.input = input;
    this.rebuildLayout();
    this.rebuildScene();
  }

  public setLayoutMode(mode: WorkflowAtlas3dLayoutMode): void {
    this.layoutMode = mode;
    this.positionOverrides.clear();
    this.rebuildLayout();
    this.rebuildScene();
    this.resetCamera();
    this.emitPositionsChanged();
  }

  public setNodePositions(overrides: readonly WorkflowAtlas3dNodePosition[]): void {
    this.positionOverrides.clear();
    for (const override of overrides) {
      this.positionOverrides.set(override.nodeId, override);
    }
    this.rebuildLayout();
    this.syncNodeTransforms();
    this.rebuildLines();
  }

  public focusNode(nodeId: string): void {
    const visual = this.nodeVisuals.get(nodeId);
    const camera = this.camera;
    const controls = this.controls;
    if (visual === undefined || camera === null || controls === null) {
      return;
    }

    const target = visual.mesh.position;
    controls.target.copy(target);
    camera.position.set(target.x + 240, target.y + 180, target.z + 520);
    camera.lookAt(target);
    controls.update();
  }

  public resetCamera(): void {
    const camera = this.camera;
    const controls = this.controls;
    if (camera === null || controls === null) {
      return;
    }

    const bounds = this.layout?.bounds;
    const center = bounds === undefined
      ? new Vector3(0, 0, 0)
      : new Vector3(
          (bounds.minX + bounds.maxX) / 2,
          (bounds.minY + bounds.maxY) / 2,
          (bounds.minZ + bounds.maxZ) / 2
        );
    const span = bounds === undefined
      ? 900
      : Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, bounds.maxZ - bounds.minZ, 900);
    controls.target.copy(center);
    camera.position.set(center.x + span * 0.22, center.y + span * 0.18, center.z + span * 0.82);
    camera.lookAt(center);
    controls.update();
  }

  private rebuildLayout(): void {
    if (this.input === null) {
      this.layout = null;
      return;
    }

    const baseLayout = buildWorkflowAtlas3dLayout(this.input, this.layoutMode);
    this.layout = applyWorkflowAtlas3dPositionOverrides(baseLayout, [...this.positionOverrides.values()]);
  }

  private rebuildScene(): void {
    if (this.scene === null || this.nodeGroup === null || this.overlayRoot === null) {
      return;
    }

    this.clearVisuals();
    if (this.layout === null) {
      return;
    }

    const cardGeometry = new BoxGeometry(CARD_WIDTH, CARD_HEIGHT, CARD_DEPTH);
    for (const node of this.layout.nodes) {
      const material = new MeshBasicMaterial({
        color: new Color(this.layerToken(node)),
        transparent: true,
        opacity: 0.92
      });
      const mesh = new Mesh(cardGeometry.clone(), material);
      mesh.name = `workflow-atlas-node:${node.nodeId}`;
      mesh.position.set(node.x, node.y, node.z);
      this.nodeGroup.add(mesh);

      const label = this.createLabel(node);
      this.overlayRoot.append(label);
      this.nodeVisuals.set(node.nodeId, { nodeId: node.nodeId, mesh, label });
    }

    this.rebuildLines();
    this.syncSelectionStyles();
  }

  private clearVisuals(): void {
    for (const visual of this.nodeVisuals.values()) {
      visual.mesh.removeFromParent();
      disposeObject(visual.mesh);
      visual.label.remove();
    }
    this.nodeVisuals.clear();
    if (this.lineGroup !== null) {
      for (const child of [...this.lineGroup.children]) {
        child.removeFromParent();
        disposeObject(child);
      }
    }
  }

  private rebuildLines(): void {
    const group = this.lineGroup;
    if (group === null || this.layout === null) {
      return;
    }

    for (const child of [...group.children]) {
      child.removeFromParent();
      disposeObject(child);
    }

    const edgeMaterial = new LineBasicMaterial({
      color: new Color(readDesignTokenValue("appChrome.textSecondary")),
      transparent: true,
      opacity: 0.5
    });
    const suspensionMaterial = new LineBasicMaterial({
      color: new Color(readDesignTokenValue("appChrome.hairline")),
      transparent: true,
      opacity: 0.34
    });

    for (const node of this.layout.nodes) {
      const visual = this.nodeVisuals.get(node.nodeId);
      if (visual === undefined) continue;
      const p = visual.mesh.position;
      const geometry = new BufferGeometry().setFromPoints([
        new Vector3(p.x, p.y + CARD_HEIGHT / 2, p.z),
        new Vector3(p.x, p.y + CARD_HEIGHT / 2 + SUSPENSION_HEIGHT, p.z)
      ]);
      group.add(new Line(geometry, suspensionMaterial.clone()));
    }

    for (const edge of this.layout.edges) {
      const from = this.nodeVisuals.get(edge.from);
      const to = this.nodeVisuals.get(edge.to);
      if (from === undefined || to === undefined) continue;
      const geometry = new BufferGeometry().setFromPoints([
        from.mesh.position.clone(),
        to.mesh.position.clone()
      ]);
      group.add(new Line(geometry, edgeMaterial.clone()));
    }
  }

  private syncNodeTransforms(): void {
    if (this.layout === null) {
      return;
    }

    for (const node of this.layout.nodes) {
      const visual = this.nodeVisuals.get(node.nodeId);
      if (visual !== undefined) {
        visual.mesh.position.set(node.x, node.y, node.z);
      }
    }
  }

  private renderFrame(): void {
    const renderer = this.renderer;
    const scene = this.scene;
    const camera = this.camera;
    if (renderer === null || scene === null || camera === null) {
      return;
    }

    renderer.render(scene, camera);
    this.syncLabels();
  }

  private syncLabels(): void {
    const camera = this.camera;
    const canvas = this.canvas;
    if (camera === null || canvas === null) {
      return;
    }

    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    for (const visual of this.nodeVisuals.values()) {
      const projected = visual.mesh.position.clone().project(camera);
      const visible = projected.z > -1 && projected.z < 1;
      const x = (projected.x * 0.5 + 0.5) * width;
      const y = (-projected.y * 0.5 + 0.5) * height;
      visual.label.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
      visual.label.style.display = visible ? "grid" : "none";
    }
  }

  private createLabel(node: WorkflowAtlas3dLayoutNode): HTMLDivElement {
    const label = document.createElement("div");
    label.dataset["workflowAtlasNodeId"] = node.nodeId;
    label.style.position = "absolute";
    label.style.left = "0";
    label.style.top = "0";
    label.style.width = `${CARD_WIDTH}px`;
    label.style.minHeight = `${CARD_HEIGHT}px`;
    label.style.pointerEvents = "none";
    label.style.display = "grid";
    label.style.alignContent = "center";
    label.style.gap = "4px";
    label.style.padding = "10px 12px";
    label.style.border = `1px solid ${readDesignTokenValue("appChrome.panelBorder")}`;
    label.style.borderRadius = "8px";
    label.style.backgroundColor = readDesignTokenValue("appChrome.controlSurface");
    label.style.color = readDesignTokenValue("appChrome.textPrimary");
    label.style.fontFamily = readDesignTokenValue("appTypography.bodyFamily");
    label.style.boxShadow = `0 0 24px ${readDesignTokenValue("appChrome.shellSurface")}`;
    const meta = document.createElement("span");
    meta.textContent = `${node.nodeId} / ${node.line}`;
    meta.style.color = readDesignTokenValue("appChrome.textSecondary");
    meta.style.fontFamily = readDesignTokenValue("appTypography.monoFamily");
    meta.style.fontSize = "0.66rem";

    const title = document.createElement("strong");
    title.textContent = node.label;
    title.style.fontSize = "0.78rem";
    title.style.overflowWrap = "anywhere";

    label.append(meta, title);
    return label;
  }

  private installResizeObserver(canvas: HTMLCanvasElement): void {
    const updateSize = (): void => {
      const renderer = this.renderer;
      const camera = this.camera;
      if (renderer === null || camera === null) {
        return;
      }
      const width = Math.max(1, canvas.clientWidth);
      const height = Math.max(1, canvas.clientHeight);
      renderer.setSize(width, height, false);
      renderer.setPixelRatio(window.devicePixelRatio || 1);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(canvas);
    this.resizeObserver = observer;
  }

  private installPointerInteraction(canvas: HTMLCanvasElement): void {
    const pointerDown = (event: PointerEvent): void => {
      if (event.button !== 0) return;
      const hit = this.hitTestNode(event);
      if (hit === null || this.camera === null) {
        this.selectNode(null);
        return;
      }
      canvas.setPointerCapture(event.pointerId);
      this.selectNode(hit.nodeId);
      const planeNormal = this.camera.getWorldDirection(new Vector3()).normalize();
      const planePoint = hit.mesh.position.clone();
      const intersection = this.pointerToPlane(event, planePoint, planeNormal);
      if (intersection === null) return;
      if (this.controls !== null) {
        this.controls.enabled = false;
      }
      this.dragState = {
        nodeId: hit.nodeId,
        pointerId: event.pointerId,
        planePoint,
        planeNormal,
        offset: hit.mesh.position.clone().sub(intersection),
        startX: event.clientX,
        startY: event.clientY,
        moved: false
      };
    };

    const pointerMove = (event: PointerEvent): void => {
      const drag = this.dragState;
      if (drag === null || drag.pointerId !== event.pointerId) return;
      const next = this.pointerToPlane(event, drag.planePoint, drag.planeNormal);
      if (next === null) return;
      const visual = this.nodeVisuals.get(drag.nodeId);
      if (visual === undefined) return;
      drag.moved = drag.moved || Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 2;
      visual.mesh.position.copy(next.add(drag.offset));
      this.positionOverrides.set(drag.nodeId, {
        nodeId: drag.nodeId,
        x: visual.mesh.position.x,
        y: visual.mesh.position.y,
        z: visual.mesh.position.z
      });
      this.rebuildLines();
      this.emitPositionsChanged();
    };

    const pointerUp = (event: PointerEvent): void => {
      const drag = this.dragState;
      if (drag === null || drag.pointerId !== event.pointerId) return;
      this.dragState = null;
      if (this.controls !== null) {
        this.controls.enabled = true;
      }
    };

    canvas.addEventListener("pointerdown", pointerDown);
    canvas.addEventListener("pointermove", pointerMove);
    canvas.addEventListener("pointerup", pointerUp);
    canvas.addEventListener("pointercancel", pointerUp);
    this.pointerDownHandler = pointerDown;
    this.pointerMoveHandler = pointerMove;
    this.pointerUpHandler = pointerUp;
  }

  private pointerToPlane(event: PointerEvent, planePoint: Vector3, planeNormal: Vector3): Vector3 | null {
    const canvas = this.canvas;
    const camera = this.camera;
    if (canvas === null || camera === null) {
      return null;
    }
    const rect = canvas.getBoundingClientRect();
    return screenPointToAtlasDragPlanePosition(
      camera,
      rect,
      { x: event.clientX, y: event.clientY },
      planePoint,
      planeNormal
    );
  }

  private hitTestNode(event: PointerEvent): { readonly nodeId: string; readonly mesh: Mesh } | null {
    const canvas = this.canvas;
    const camera = this.camera;
    if (canvas === null || camera === null) {
      return null;
    }
    const rect = canvas.getBoundingClientRect();
    const ndc = new Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -(((event.clientY - rect.top) / rect.height) * 2 - 1)
    );
    const raycaster = new Raycaster();
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects([...this.nodeVisuals.values()].map((visual) => visual.mesh), false);
    const hit = hits[0];
    if (hit === undefined || !(hit.object instanceof Mesh)) {
      return null;
    }
    for (const visual of this.nodeVisuals.values()) {
      if (visual.mesh === hit.object) {
        return { nodeId: visual.nodeId, mesh: visual.mesh };
      }
    }
    return null;
  }

  private selectNode(nodeId: string | null): void {
    this.selectedNodeId = nodeId;
    this.syncSelectionStyles();
    this.onSelect?.(nodeId === null ? null : { kind: "node", id: nodeId });
  }

  private syncSelectionStyles(): void {
    for (const visual of this.nodeVisuals.values()) {
      const selected = visual.nodeId === this.selectedNodeId;
      visual.mesh.material.color = new Color(
        selected ? readDesignTokenValue("appChrome.focusRing") : this.layerTokenByNodeId(visual.nodeId)
      );
      visual.label.style.borderColor = selected
        ? readDesignTokenValue("appChrome.focusRing")
        : readDesignTokenValue("appChrome.panelBorder");
    }
  }

  private emitPositionsChanged(): void {
    this.onPositionsChanged?.([...this.positionOverrides.values()]);
  }

  private layerToken(node: WorkflowAtlas3dLayoutNode): string {
    return this.layerTokenByNodeId(node.nodeId);
  }

  private layerTokenByNodeId(nodeId: string): string {
    const layer = this.input?.metadata.nodes[nodeId]?.layer ?? "unknown";
    const tokenPath = {
      renderer: "workflowAtlas.layerRenderer",
      preload: "workflowAtlas.layerPreload",
      ipc: "workflowAtlas.layerIpc",
      domain: "workflowAtlas.layerDomain",
      storage: "workflowAtlas.layerDomain",
      worktree: "workflowAtlas.layerWorktree",
      runtime: "workflowAtlas.layerRuntime",
      event: "workflowAtlas.layerEvent",
      prompt: "workflowAtlas.layerPrompt",
      legacy: "workflowAtlas.layerLegacy",
      external: "workflowAtlas.layerRuntime",
      unknown: "appChrome.textSecondary"
    }[layer];
    return readDesignTokenValue(tokenPath);
  }
}
