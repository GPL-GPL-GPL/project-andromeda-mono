import { PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import {
  screenPointToAtlasDragPlanePosition,
  shouldStartWorkflowAtlasNodeDrag
} from "./interaction";

describe("Workflow Atlas 3D drag math", () => {
  it("projects a screen point onto a stable drag plane", () => {
    const camera = new PerspectiveCamera(50, 1, 0.1, 1000);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();

    const point = screenPointToAtlasDragPlanePosition(
      camera,
      { left: 0, top: 0, width: 100, height: 100 },
      { x: 50, y: 50 },
      new Vector3(0, 0, 0),
      new Vector3(0, 0, 1)
    );

    expect(point?.x).toBeCloseTo(0, 4);
    expect(point?.y).toBeCloseTo(0, 4);
    expect(point?.z).toBeCloseTo(0, 4);
  });

  it("requires Ctrl-left-drag on a hit card before moving atlas nodes", () => {
    expect(shouldStartWorkflowAtlasNodeDrag({ button: 0, ctrlKey: true }, "task-a")).toBe(true);
    expect(shouldStartWorkflowAtlasNodeDrag({ button: 0, ctrlKey: false }, "task-a")).toBe(false);
    expect(shouldStartWorkflowAtlasNodeDrag({ button: 1, ctrlKey: true }, "task-a")).toBe(false);
    expect(shouldStartWorkflowAtlasNodeDrag({ button: 0, ctrlKey: true }, null)).toBe(false);
  });
});
