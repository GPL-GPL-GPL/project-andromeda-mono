import type {
  AtlasAuditFinding,
  AtlasWorkflowGraph,
  WorkflowBundleManifest,
  WorkflowMetadata,
  WorkflowVersionRecord
} from "./types";

export interface RunAtlasAuditsInput {
  readonly manifest: WorkflowBundleManifest;
  readonly version: WorkflowVersionRecord;
  readonly metadata: WorkflowMetadata;
  readonly graph: AtlasWorkflowGraph;
  readonly syntaxError?: string;
}

export function runAtlasAudits(input: RunAtlasAuditsInput): readonly AtlasAuditFinding[] {
  const findings: AtlasAuditFinding[] = [];
  const context = {
    workflowId: input.manifest.workflowId,
    versionId: input.version.id
  };

  if (input.syntaxError !== undefined) {
    findings.push({
      id: findingId(context.workflowId, context.versionId, "syntax"),
      severity: "error",
      message: `Mermaid syntax validation failed: ${input.syntaxError}`,
      ...context
    });
  }

  if (input.metadata.workflowId !== input.manifest.workflowId) {
    findings.push({
      id: findingId(context.workflowId, context.versionId, "metadata-workflow"),
      severity: "error",
      message: "Metadata workflowId does not match the workflow manifest.",
      ...context
    });
  }

  if (input.metadata.versionId !== input.version.id) {
    findings.push({
      id: findingId(context.workflowId, context.versionId, "metadata-version"),
      severity: "error",
      message: "Metadata versionId does not match the selected workflow version.",
      ...context
    });
  }

  for (const node of input.graph.nodes) {
    if (node.declarationCount > 1) {
      findings.push({
        id: findingId(context.workflowId, context.versionId, `duplicate-node-${node.id}`),
        severity: "warning",
        message: `Node ${node.id} is declared ${node.declarationCount} times.`,
        nodeId: node.id,
        line: node.line,
        ...context
      });
    }

    const metadata = input.metadata.nodes[node.id];
    const searchable = `${node.id} ${node.label}`.toLowerCase();

    if (metadata === undefined && shouldRequireNodeMetadata(searchable)) {
      findings.push({
        id: findingId(context.workflowId, context.versionId, `missing-node-metadata-${node.id}`),
        severity: "warning",
        message: `Node ${node.id} looks operationally important but has no metadata.`,
        nodeId: node.id,
        line: node.line,
        ...context
      });
    }

    if (metadata !== undefined && shouldRequireOwnership(metadata.layer, searchable)) {
      const hasOwnership =
        (metadata.owner !== undefined && metadata.owner.trim().length > 0) ||
        (metadata.ownedPaths !== undefined && metadata.ownedPaths.length > 0) ||
        (metadata.sourceRefs !== undefined && metadata.sourceRefs.length > 0);

      if (!hasOwnership) {
        findings.push({
          id: findingId(context.workflowId, context.versionId, `missing-ownership-${node.id}`),
          severity: "warning",
          message: `Node ${node.id} lacks ownership/source metadata for swarm handoff.`,
          nodeId: node.id,
          line: node.line,
          ...context
        });
      }
    }

    if (metadata !== undefined && shouldRequirePromptBoundary(metadata.layer, searchable)) {
      if (metadata.promptRefs === undefined || metadata.promptRefs.length === 0) {
        findings.push({
          id: findingId(context.workflowId, context.versionId, `missing-prompt-boundary-${node.id}`),
          severity: "warning",
          message: `Node ${node.id} participates in prompt construction or model execution but does not declare promptRefs.`,
          nodeId: node.id,
          line: node.line,
          ...context
        });
      }
    }

    if (metadata !== undefined && shouldRequireSideEffects(metadata.layer, searchable)) {
      if (metadata.sideEffects === undefined || metadata.sideEffects.length === 0) {
        findings.push({
          id: findingId(context.workflowId, context.versionId, `missing-side-effects-${node.id}`),
          severity: "warning",
          message: `Node ${node.id} can affect runtime, worktree, audit, or usage state but does not declare sideEffects.`,
          nodeId: node.id,
          line: node.line,
          ...context
        });
      }
    }

    if (
      metadata !== undefined &&
      metadata.liveWired === undefined &&
      (searchable.includes("legacy") || searchable.includes("template"))
    ) {
      findings.push({
        id: findingId(context.workflowId, context.versionId, `live-wired-${node.id}`),
        severity: "warning",
        message: `Node ${node.id} mentions legacy/template behavior but does not declare liveWired.`,
        nodeId: node.id,
        line: node.line,
        ...context
      });
    }
  }

  for (const edge of input.graph.edges) {
    const from = input.graph.nodes.find((node) => node.id === edge.from);
    const to = input.graph.nodes.find((node) => node.id === edge.to);

    if (from === undefined || !from.declared) {
      findings.push({
        id: findingId(context.workflowId, context.versionId, `undefined-from-${edge.id}`),
        severity: "warning",
        message: `Edge ${edge.id} references source node ${edge.from} without a node declaration.`,
        edgeId: edge.id,
        nodeId: edge.from,
        line: edge.line,
        ...context
      });
    }

    if (to === undefined || !to.declared) {
      findings.push({
        id: findingId(context.workflowId, context.versionId, `undefined-to-${edge.id}`),
        severity: "warning",
        message: `Edge ${edge.id} references target node ${edge.to} without a node declaration.`,
        edgeId: edge.id,
        nodeId: edge.to,
        line: edge.line,
        ...context
      });
    }

    const edgeMetadata = input.metadata.edges[edge.id];
    if (edge.label.length === 0 && isHighImportanceEdge(input, edge.id, edge.from, edge.to)) {
      findings.push({
        id: findingId(context.workflowId, context.versionId, `unlabeled-edge-${edge.id}`),
        severity: edgeMetadata?.risk === "high" ? "warning" : "info",
        message: `High-importance edge ${edge.id} has no label.`,
        edgeId: edge.id,
        line: edge.line,
        ...context
      });
    }
  }

  if (input.graph.nodes.length > 40 || input.graph.edges.length > 60) {
    findings.push({
      id: findingId(context.workflowId, context.versionId, "oversized-diagram"),
      severity: "warning",
      message: `Diagram has ${input.graph.nodes.length} nodes and ${input.graph.edges.length} edges; split into concern views before it becomes unreadable.`,
      ...context
    });
  }

  for (const subgraph of input.graph.subgraphs) {
    if (subgraph.nodeIds.length > 12) {
      findings.push({
        id: findingId(context.workflowId, context.versionId, `oversized-subgraph-${subgraph.id}`),
        severity: "info",
        message: `Subgraph ${subgraph.id} contains ${subgraph.nodeIds.length} nodes; consider a separate atlas view.`,
        line: subgraph.line,
        ...context
      });
    }
  }

  return findings;
}

function shouldRequireNodeMetadata(searchable: string): boolean {
  return [
    "prompt",
    "compiler",
    "sdk",
    "worktree",
    "merge",
    "discard",
    "audit",
    "usage",
    "legacy",
    "template"
  ].some((term) => searchable.includes(term));
}

function shouldRequireOwnership(layer: string | undefined, searchable: string): boolean {
  return (
    ["domain", "prompt", "runtime", "worktree"].includes(layer ?? "") ||
    ["compiler", "adapter", "driver", "worktree", "fleet", "planner"].some((term) =>
      searchable.includes(term)
    )
  );
}

function shouldRequirePromptBoundary(layer: string | undefined, searchable: string): boolean {
  return (
    layer === "prompt" ||
    ["prompt", "compiler", "agentbrief", "adapter", "sdk"].some((term) =>
      searchable.includes(term)
    )
  );
}

function shouldRequireSideEffects(layer: string | undefined, searchable: string): boolean {
  return (
    ["external", "runtime", "worktree"].includes(layer ?? "") ||
    ["worktree", "merge", "discard", "commit", "usage", "audit", "sdk"].some((term) =>
      searchable.includes(term)
    )
  );
}

function isHighImportanceEdge(
  input: RunAtlasAuditsInput,
  edgeId: string,
  fromId: string,
  toId: string
): boolean {
  const edgeMetadata = input.metadata.edges[edgeId];
  if (edgeMetadata?.risk === "high") {
    return true;
  }

  const fromLayer = input.metadata.nodes[fromId]?.layer;
  const toLayer = input.metadata.nodes[toId]?.layer;
  return [fromLayer, toLayer].some((layer) =>
    ["prompt", "worktree", "runtime", "external"].includes(layer ?? "")
  );
}

function findingId(workflowId: string, versionId: string, suffix: string): string {
  return `${workflowId}:${versionId}:${suffix}`.replace(/[^A-Za-z0-9:_-]+/g, "-");
}
