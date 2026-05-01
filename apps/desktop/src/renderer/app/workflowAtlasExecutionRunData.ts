import { parseFlowchartMermaid } from "@andromeda/workflow-atlas/flowchartParser";
import { runAtlasAudits } from "@andromeda/workflow-atlas/audit";
import type {
  WorkflowBundleManifest,
  WorkflowMetadata,
  WorkflowVersionRecord
} from "@andromeda/workflow-atlas";
import type { WorkflowAtlas3dSceneInput } from "@andromeda/renderer";

import executionRunFlow from "../../../../../docs/workflows/execution-run/versions/2026-05-01/flow.mmd?raw";
import executionRunMetadata from "../../../../../docs/workflows/execution-run/versions/2026-05-01/metadata.json";
import executionRunManifest from "../../../../../docs/workflows/execution-run/workflow.atlas.json";

const manifest = executionRunManifest as WorkflowBundleManifest;
const metadata = executionRunMetadata as WorkflowMetadata;
const version = selectCurrentVersion(manifest);
const graph = parseFlowchartMermaid(executionRunFlow);

export const executionRunWorkflowAtlas3dInput: WorkflowAtlas3dSceneInput = {
  workflowId: manifest.workflowId,
  versionId: version.id,
  graph,
  metadata,
  findings: runAtlasAudits({
    manifest,
    version,
    metadata,
    graph
  })
};

function selectCurrentVersion(manifestInput: WorkflowBundleManifest): WorkflowVersionRecord {
  const current =
    manifestInput.versions.find((candidate) => candidate.id === manifestInput.currentVersion) ??
    manifestInput.versions[0];

  if (current === undefined) {
    throw new Error(`Workflow atlas bundle ${manifestInput.workflowId} has no versions.`);
  }

  return current;
}
