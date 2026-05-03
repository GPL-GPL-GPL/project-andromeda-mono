import type {
  AtlasAuditFinding,
  AtlasWorkflowGraph,
  AtlasNodeLayer,
  WorkflowMetadata
} from "@andromeda/workflow-atlas";

export type WorkflowAtlas3dLayoutMode = "spine-ribs" | "layered-wall" | "free-cloud";

export interface WorkflowAtlas3dNodePosition {
  readonly nodeId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface WorkflowAtlas3dNodeRotation {
  readonly rotationX: number;
  readonly rotationY: number;
  readonly rotationZ: number;
}

export type WorkflowAtlas3dNodeRole = "start" | "task" | "end";

export interface WorkflowAtlas3dSelection {
  readonly kind: "node";
  readonly id: string;
}

export interface WorkflowAtlas3dSceneInput {
  readonly workflowId: string;
  readonly versionId: string;
  readonly graph: AtlasWorkflowGraph;
  readonly metadata: WorkflowMetadata;
  readonly findings: readonly AtlasAuditFinding[];
}

export interface WorkflowAtlas3dLayoutNode extends WorkflowAtlas3dNodePosition, WorkflowAtlas3dNodeRotation {
  readonly label: string;
  readonly line: number;
  readonly layer: AtlasNodeLayer;
  readonly atlasRole: WorkflowAtlas3dNodeRole;
  readonly status?: string;
  readonly subgraphIds: readonly string[];
}

export interface WorkflowAtlas3dLayoutEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
}

export interface WorkflowAtlas3dBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface WorkflowAtlas3dLayout {
  readonly mode: WorkflowAtlas3dLayoutMode;
  readonly nodes: readonly WorkflowAtlas3dLayoutNode[];
  readonly edges: readonly WorkflowAtlas3dLayoutEdge[];
  readonly bounds: WorkflowAtlas3dBounds;
}

export interface WorkflowAtlas3dSceneMountOptions {
  readonly canvas: HTMLCanvasElement;
  readonly overlayRoot: HTMLElement;
  readonly onSelect?: (selection: WorkflowAtlas3dSelection | null) => void;
  readonly onPositionsChanged?: (positions: readonly WorkflowAtlas3dNodePosition[]) => void;
}

export interface WorkflowAtlas3dScene {
  mount(options: WorkflowAtlas3dSceneMountOptions): Promise<void>;
  unmount(): Promise<void>;
  setInput(input: WorkflowAtlas3dSceneInput): void;
  setLayoutMode(mode: WorkflowAtlas3dLayoutMode): void;
  setNodePositions(overrides: readonly WorkflowAtlas3dNodePosition[]): void;
  focusNode(nodeId: string): void;
  resetCamera(): void;
}
