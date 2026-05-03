import { Plane, Raycaster, Vector2, Vector3, type Camera } from "three";

export interface WorkflowAtlas3dScreenPoint {
  readonly x: number;
  readonly y: number;
}

export interface WorkflowAtlas3dViewportRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface WorkflowAtlas3dPointerDragIntent {
  readonly button: number;
  readonly ctrlKey: boolean;
}

export function shouldStartWorkflowAtlasNodeDrag(
  event: WorkflowAtlas3dPointerDragIntent,
  hitNodeId: string | null
): boolean {
  return event.button === 0 && event.ctrlKey && hitNodeId !== null;
}

export function screenPointToAtlasDragPlanePosition(
  camera: Camera,
  viewport: WorkflowAtlas3dViewportRect,
  point: WorkflowAtlas3dScreenPoint,
  planePoint: Vector3,
  planeNormal = new Vector3(0, 0, 1)
): Vector3 | null {
  if (viewport.width <= 0 || viewport.height <= 0) {
    return null;
  }

  const ndc = new Vector2(
    ((point.x - viewport.left) / viewport.width) * 2 - 1,
    -(((point.y - viewport.top) / viewport.height) * 2 - 1)
  );
  const raycaster = new Raycaster();
  raycaster.setFromCamera(ndc, camera);
  const plane = new Plane().setFromNormalAndCoplanarPoint(planeNormal.clone().normalize(), planePoint);
  const intersection = new Vector3();
  return raycaster.ray.intersectPlane(plane, intersection) ?? null;
}
