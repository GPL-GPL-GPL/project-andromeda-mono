import type {
  AtlasAuditFinding,
  AtlasBlockKind,
  AtlasLayoutEdge,
  AtlasLayoutGroup,
  AtlasLayoutNode,
  AtlasRendererBlock,
  AtlasWorkflowIndex,
  AtlasWorkflowIndexEntry,
  AtlasWorkflowVersionArtifact,
  AtlasWorkflowVersionIndex,
  WorkflowEdgeMetadata,
  WorkflowNodeMetadata
} from "@andromeda/workflow-atlas";

export interface AtlasSelectedBlock {
  readonly kind: AtlasBlockKind;
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly metadata: WorkflowNodeMetadata | WorkflowEdgeMetadata | undefined;
  readonly findingCount: number;
  readonly findings: readonly AtlasAuditFinding[];
  readonly line: number;
}

type FetchLike = (input: string) => Promise<Pick<Response, "json" | "ok" | "status" | "text">>;

export async function loadWorkflowIndex(fetchImpl: FetchLike = fetch): Promise<AtlasWorkflowIndex> {
  return fetchJson<AtlasWorkflowIndex>(fetchImpl, "/workflow-index.json");
}

export async function loadWorkflowVersionArtifact(
  artifactPath: string,
  fetchImpl: FetchLike = fetch
): Promise<AtlasWorkflowVersionArtifact> {
  return fetchJson<AtlasWorkflowVersionArtifact>(fetchImpl, artifactPath);
}

export async function loadWorkflowSource(
  sourcePath: string,
  fetchImpl: FetchLike = fetch
): Promise<string> {
  const response = await fetchImpl(sourcePath);
  if (!response.ok) {
    throw new Error(`Unable to load ${sourcePath} (${response.status})`);
  }
  return response.text();
}

export function selectDefaultWorkflowEntry(index: AtlasWorkflowIndex): AtlasWorkflowIndexEntry | null {
  return index.workflows[0] ?? null;
}

export function getWorkflowEntry(
  index: AtlasWorkflowIndex,
  workflowId: string
): AtlasWorkflowIndexEntry {
  const workflow = index.workflows.find((candidate) => candidate.workflowId === workflowId);
  if (workflow === undefined) {
    throw new Error(`Workflow not found: ${workflowId}`);
  }
  return workflow;
}

export function getVersionEntry(
  workflow: AtlasWorkflowIndexEntry,
  versionId: string
): AtlasWorkflowVersionIndex {
  const version = workflow.versions.find((candidate) => candidate.id === versionId);
  if (version === undefined) {
    throw new Error(`Workflow version not found: ${workflow.workflowId}@${versionId}`);
  }
  return version;
}

export function selectCurrentVersionEntry(
  workflow: AtlasWorkflowIndexEntry
): AtlasWorkflowVersionIndex | null {
  return (
    workflow.versions.find((candidate) => candidate.id === workflow.currentVersion) ??
    workflow.versions[0] ??
    null
  );
}

export function listRendererBlocks(artifact: AtlasWorkflowVersionArtifact): readonly AtlasRendererBlock[] {
  return [
    ...artifact.layout.groups.map((group) => groupToRendererBlock(artifact, group)),
    ...artifact.layout.nodes.map((node) => nodeToRendererBlock(artifact, node)),
    ...artifact.layout.edges.map((edge) => edgeToRendererBlock(artifact, edge))
  ];
}

export function resolveSelectedBlock(
  artifact: AtlasWorkflowVersionArtifact,
  selectedBlock: { readonly kind: AtlasBlockKind; readonly id: string } | null
): AtlasSelectedBlock | null {
  if (selectedBlock === null) {
    return null;
  }

  if (selectedBlock.kind === "node") {
    const node = artifact.layout.nodes.find((candidate) => candidate.id === selectedBlock.id);
    return node === undefined ? null : assessNode(artifact, node);
  }

  if (selectedBlock.kind === "edge") {
    const edge = artifact.layout.edges.find((candidate) => candidate.id === selectedBlock.id);
    return edge === undefined ? null : assessEdge(artifact, edge);
  }

  const group = artifact.layout.groups.find((candidate) => candidate.id === selectedBlock.id);
  return group === undefined ? null : assessSubgraph(artifact, group);
}

export function assessNode(
  artifact: AtlasWorkflowVersionArtifact,
  node: AtlasLayoutNode
): AtlasSelectedBlock {
  const findings = artifact.findings.filter((finding) => finding.nodeId === node.id);
  return {
    kind: "node",
    id: node.id,
    title: node.label,
    summary: `${node.layer} / line ${node.line}`,
    metadata: artifact.metadata.nodes[node.id],
    findingCount: findings.length,
    findings,
    line: node.line
  };
}

export function assessEdge(
  artifact: AtlasWorkflowVersionArtifact,
  edge: AtlasLayoutEdge
): AtlasSelectedBlock {
  const findings = artifact.findings.filter((finding) => finding.edgeId === edge.id);
  return {
    kind: "edge",
    id: edge.id,
    title: `${edge.from} to ${edge.to}`,
    summary: edge.label || "unlabeled edge",
    metadata: artifact.metadata.edges[edge.id],
    findingCount: findings.length,
    findings,
    line: edge.line
  };
}

export function assessSubgraph(
  artifact: AtlasWorkflowVersionArtifact,
  group: AtlasLayoutGroup
): AtlasSelectedBlock {
  const nodeFindings = artifact.findings.filter(
    (finding) => finding.nodeId !== undefined && group.nodeIds.includes(finding.nodeId)
  );
  return {
    kind: "subgraph",
    id: group.id,
    title: group.label,
    summary: `${group.nodeIds.length} node${group.nodeIds.length === 1 ? "" : "s"}`,
    metadata: undefined,
    findingCount: nodeFindings.length,
    findings: nodeFindings,
    line: 1
  };
}

async function fetchJson<T>(fetchImpl: FetchLike, path: string): Promise<T> {
  const response = await fetchImpl(path);
  if (!response.ok) {
    throw new Error(`Unable to load ${path} (${response.status})`);
  }
  return (await response.json()) as T;
}

function nodeToRendererBlock(
  artifact: AtlasWorkflowVersionArtifact,
  node: AtlasLayoutNode
): AtlasRendererBlock {
  const assessment = assessNode(artifact, node);
  return {
    kind: "node",
    id: node.id,
    title: node.label,
    summary: assessment.summary,
    line: node.line,
    bounds: node.bounds,
    layer: node.layer,
    findingCount: assessment.findingCount,
    ...(node.findingSeverity === undefined ? {} : { findingSeverity: node.findingSeverity })
  };
}

function edgeToRendererBlock(
  artifact: AtlasWorkflowVersionArtifact,
  edge: AtlasLayoutEdge
): AtlasRendererBlock {
  const assessment = assessEdge(artifact, edge);
  return {
    kind: "edge",
    id: edge.id,
    title: assessment.title,
    summary: assessment.summary,
    line: edge.line,
    findingCount: assessment.findingCount,
    ...(edge.findingSeverity === undefined ? {} : { findingSeverity: edge.findingSeverity })
  };
}

function groupToRendererBlock(
  artifact: AtlasWorkflowVersionArtifact,
  group: AtlasLayoutGroup
): AtlasRendererBlock {
  const assessment = assessSubgraph(artifact, group);
  return {
    kind: "subgraph",
    id: group.id,
    title: group.label,
    summary: assessment.summary,
    line: assessment.line,
    bounds: group.bounds,
    findingCount: assessment.findingCount
  };
}
