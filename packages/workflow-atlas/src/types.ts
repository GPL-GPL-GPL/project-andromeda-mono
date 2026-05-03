export type WorkflowAtlasSchemaVersion = 1;

export type WorkflowVersionStatus = "draft" | "current" | "archived";

export type AtlasFindingSeverity = "error" | "warning" | "info";

export type AtlasNodeLayer =
  | "boundary"
  | "renderer"
  | "preload"
  | "ipc"
  | "domain"
  | "storage"
  | "worktree"
  | "runtime"
  | "event"
  | "prompt"
  | "legacy"
  | "external"
  | "unknown";

export type AtlasEdgeKind =
  | "command"
  | "event"
  | "data"
  | "control"
  | "dependency"
  | "render"
  | "unknown";

export type AtlasRiskLevel = "low" | "medium" | "high";

export type AtlasBlockKind = "node" | "edge" | "subgraph";

export interface AtlasArtifactSource {
  readonly mermaidPath: string;
  readonly metadataPath: string;
}

export interface WorkflowVersionRecord {
  readonly id: string;
  readonly createdAt: string;
  readonly status: WorkflowVersionStatus;
  readonly mermaidPath: string;
  readonly metadataPath: string;
  readonly notes?: string;
}

export interface WorkflowBundleManifest {
  readonly schemaVersion: WorkflowAtlasSchemaVersion;
  readonly workflowId: string;
  readonly title: string;
  readonly owner: string;
  readonly domain: string;
  readonly currentVersion: string;
  readonly versions: readonly WorkflowVersionRecord[];
}

export interface WorkflowNodeMetadata {
  readonly layer?: AtlasNodeLayer;
  readonly atlasRole?: "start" | "task" | "end";
  readonly owner?: string;
  readonly ownedPaths?: readonly string[];
  readonly sourceRefs?: readonly string[];
  readonly promptRefs?: readonly string[];
  readonly liveWired?: boolean;
  readonly sideEffects?: readonly string[];
  readonly notes?: string;
}

export interface WorkflowEdgeMetadata {
  readonly kind?: AtlasEdgeKind;
  readonly risk?: AtlasRiskLevel;
  readonly notes?: string;
}

export interface WorkflowMetadata {
  readonly schemaVersion: WorkflowAtlasSchemaVersion;
  readonly workflowId: string;
  readonly versionId: string;
  readonly nodes: Record<string, WorkflowNodeMetadata>;
  readonly edges: Record<string, WorkflowEdgeMetadata>;
}

export interface AtlasWorkflowNode {
  readonly id: string;
  readonly label: string;
  readonly line: number;
  readonly declared: boolean;
  readonly declarationCount: number;
  readonly subgraphIds: readonly string[];
}

export interface AtlasWorkflowEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly line: number;
  readonly operator: string;
}

export interface AtlasWorkflowSubgraph {
  readonly id: string;
  readonly label: string;
  readonly line: number;
  readonly nodeIds: readonly string[];
}

export interface AtlasWorkflowGraph {
  readonly diagramType: "flowchart" | "graph" | "unknown";
  readonly direction: string;
  readonly nodes: readonly AtlasWorkflowNode[];
  readonly edges: readonly AtlasWorkflowEdge[];
  readonly subgraphs: readonly AtlasWorkflowSubgraph[];
}

export interface AtlasPoint {
  readonly x: number;
  readonly y: number;
}

export interface AtlasBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AtlasLayoutNode {
  readonly id: string;
  readonly label: string;
  readonly line: number;
  readonly layer: AtlasNodeLayer;
  readonly bounds: AtlasBounds;
  readonly subgraphIds: readonly string[];
  readonly findingSeverity?: AtlasFindingSeverity;
}

export interface AtlasLayoutEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly line: number;
  readonly points: readonly AtlasPoint[];
  readonly findingSeverity?: AtlasFindingSeverity;
}

export interface AtlasLayoutGroup {
  readonly id: string;
  readonly label: string;
  readonly bounds: AtlasBounds;
  readonly nodeIds: readonly string[];
}

export interface AtlasLayoutArtifact {
  readonly engine: "elk" | "deterministic-fallback";
  readonly direction: string;
  readonly bounds: AtlasBounds;
  readonly nodes: readonly AtlasLayoutNode[];
  readonly edges: readonly AtlasLayoutEdge[];
  readonly groups: readonly AtlasLayoutGroup[];
}

export interface AtlasAuditFinding {
  readonly id: string;
  readonly severity: AtlasFindingSeverity;
  readonly message: string;
  readonly workflowId: string;
  readonly versionId: string;
  readonly nodeId?: string;
  readonly edgeId?: string;
  readonly line?: number;
}

export interface AtlasWorkflowVersionAssessment {
  readonly workflowId: string;
  readonly versionId: string;
  readonly manifest: WorkflowBundleManifest;
  readonly version: WorkflowVersionRecord;
  readonly source: AtlasArtifactSource;
  readonly metadata: WorkflowMetadata;
  readonly mermaid: string;
  readonly graph: AtlasWorkflowGraph;
  readonly layout: AtlasLayoutArtifact;
  readonly findings: readonly AtlasAuditFinding[];
}

export interface AtlasWorkflowVersionArtifact {
  readonly schemaVersion: WorkflowAtlasSchemaVersion;
  readonly workflowId: string;
  readonly versionId: string;
  readonly source: AtlasArtifactSource;
  readonly mermaid: string;
  readonly metadata: WorkflowMetadata;
  readonly graph: AtlasWorkflowGraph;
  readonly layout: AtlasLayoutArtifact;
  readonly findings: readonly AtlasAuditFinding[];
}

export interface AtlasWorkflowVersionIndex {
  readonly id: string;
  readonly status: WorkflowVersionStatus;
  readonly createdAt: string;
  readonly artifactPath: string;
  readonly mermaidPath: string;
  readonly metadataPath: string;
}

export interface AtlasWorkflowIndexEntry {
  readonly workflowId: string;
  readonly title: string;
  readonly owner: string;
  readonly domain: string;
  readonly currentVersion: string;
  readonly versions: readonly AtlasWorkflowVersionIndex[];
}

export interface AtlasWorkflowIndex {
  readonly schemaVersion: WorkflowAtlasSchemaVersion;
  readonly generatedAt: string;
  readonly workflows: readonly AtlasWorkflowIndexEntry[];
}

export interface AtlasRendererBlock {
  readonly kind: AtlasBlockKind;
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly line: number;
  readonly bounds?: AtlasBounds;
  readonly layer?: AtlasNodeLayer;
  readonly findingCount: number;
  readonly findingSeverity?: AtlasFindingSeverity;
}

export interface AtlasCorpusWorkflowVersion {
  readonly id: string;
  readonly status: WorkflowVersionStatus;
  readonly createdAt: string;
  readonly mermaid: string;
  readonly metadata: WorkflowMetadata;
  readonly graph: AtlasWorkflowGraph;
  readonly layout?: AtlasLayoutArtifact;
  readonly findings: readonly AtlasAuditFinding[];
}

export interface AtlasCorpusWorkflow {
  readonly workflowId: string;
  readonly title: string;
  readonly owner: string;
  readonly domain: string;
  readonly currentVersion: string;
  readonly versions: readonly AtlasCorpusWorkflowVersion[];
}

export interface AtlasCorpus {
  readonly schemaVersion: WorkflowAtlasSchemaVersion;
  readonly generatedAt: string;
  readonly workflows: readonly AtlasCorpusWorkflow[];
}

export interface AtlasSwarmLaneInput {
  readonly id: string;
  readonly title: string;
  readonly dependsOn: readonly string[];
  readonly softDeps?: readonly string[];
  readonly ownedPaths: readonly string[];
  readonly agentBrief: string;
  readonly sideEffects?: readonly string[];
  readonly status?: string;
  readonly liveWired?: boolean;
}

export interface AtlasSwarmWaveInput {
  readonly index: number;
  readonly laneIds: readonly string[];
}

export interface AtlasExecutionNodeInput {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly prompt?: string;
  readonly dependsOn?: readonly string[];
  readonly ownedPaths?: readonly string[];
  readonly sideEffects?: readonly string[];
  readonly liveWired?: boolean;
}
