import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { runAtlasAudits } from "./audit";
import { parseFlowchartMermaid } from "./flowchartParser";
import { buildAtlasLayoutArtifact } from "./layout";
import {
  readWorkflowBundleManifest,
  readWorkflowMetadata,
  WORKFLOW_ATLAS_MANIFEST_FILE
} from "./manifest";
import { validateMermaidSyntax } from "./mermaid";
import type {
  AtlasCorpus,
  AtlasCorpusWorkflow,
  AtlasWorkflowIndex,
  AtlasWorkflowIndexEntry,
  AtlasWorkflowVersionArtifact,
  AtlasWorkflowVersionAssessment,
  WorkflowBundleManifest
} from "./types";

export interface WriteAtlasArtifactsResult {
  readonly index: AtlasWorkflowIndex;
  readonly artifactPaths: readonly string[];
}

export async function buildAtlasCorpus(workflowRoot: string): Promise<AtlasCorpus> {
  const workflowDirs = await discoverWorkflowDirs(workflowRoot);
  const workflows: AtlasCorpusWorkflow[] = [];

  for (const workflowDir of workflowDirs) {
    const manifest = await readWorkflowBundleManifest(workflowDir);
    const versions = await Promise.all(
      manifest.versions.map(async (version) => {
        const assessment = await assessWorkflowVersion(workflowDir, manifest, version.id);
        return {
          id: assessment.version.id,
          status: assessment.version.status,
          createdAt: assessment.version.createdAt,
          mermaid: assessment.mermaid,
          metadata: assessment.metadata,
          graph: assessment.graph,
          layout: assessment.layout,
          findings: assessment.findings
        };
      })
    );

    workflows.push({
      workflowId: manifest.workflowId,
      title: manifest.title,
      owner: manifest.owner,
      domain: manifest.domain,
      currentVersion: manifest.currentVersion,
      versions
    });
  }

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    workflows: workflows.sort((a, b) => a.workflowId.localeCompare(b.workflowId))
  };
}

export async function writeAtlasArtifacts(
  workflowRoot: string,
  outDir: string
): Promise<WriteAtlasArtifactsResult> {
  const workflowDirs = await discoverWorkflowDirs(workflowRoot);
  const generatedAt = new Date().toISOString();
  const workflows: AtlasWorkflowIndexEntry[] = [];
  const artifactPaths: string[] = [];

  for (const workflowDir of workflowDirs) {
    const manifest = await readWorkflowBundleManifest(workflowDir);
    const versions = [];

    for (const version of manifest.versions) {
      const assessment = await assessWorkflowVersion(workflowDir, manifest, version.id);
      const artifact = toWorkflowVersionArtifact(assessment);
      const publicVersionDir = path.posix.join(
        "workflows",
        manifest.workflowId,
        "versions",
        version.id
      );
      const outputVersionDir = path.join(outDir, ...publicVersionDir.split("/"));
      const artifactPath = path.posix.join(publicVersionDir, "artifact.json");
      const mermaidPath = path.posix.join(publicVersionDir, "flow.mmd");
      const metadataPath = path.posix.join(publicVersionDir, "metadata.json");

      await mkdir(outputVersionDir, { recursive: true });
      await writeFile(
        path.join(outputVersionDir, "artifact.json"),
        `${JSON.stringify(artifact, null, 2)}\n`,
        "utf8"
      );
      await copyFile(path.resolve(workflowDir, version.mermaidPath), path.join(outputVersionDir, "flow.mmd"));
      await copyFile(
        path.resolve(workflowDir, version.metadataPath),
        path.join(outputVersionDir, "metadata.json")
      );

      artifactPaths.push(path.join(outputVersionDir, "artifact.json"));
      versions.push({
        id: version.id,
        status: version.status,
        createdAt: version.createdAt,
        artifactPath: toPublicPath(artifactPath),
        mermaidPath: toPublicPath(mermaidPath),
        metadataPath: toPublicPath(metadataPath)
      });
    }

    workflows.push({
      workflowId: manifest.workflowId,
      title: manifest.title,
      owner: manifest.owner,
      domain: manifest.domain,
      currentVersion: manifest.currentVersion,
      versions
    });
  }

  const index: AtlasWorkflowIndex = {
    schemaVersion: 1,
    generatedAt,
    workflows: workflows.sort((a, b) => a.workflowId.localeCompare(b.workflowId))
  };

  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "workflow-index.json"), `${JSON.stringify(index, null, 2)}\n`, "utf8");
  return { index, artifactPaths };
}

export function toWorkflowVersionArtifact(
  assessment: AtlasWorkflowVersionAssessment
): AtlasWorkflowVersionArtifact {
  return {
    schemaVersion: 1,
    workflowId: assessment.workflowId,
    versionId: assessment.versionId,
    source: assessment.source,
    mermaid: assessment.mermaid,
    metadata: assessment.metadata,
    graph: assessment.graph,
    layout: assessment.layout,
    findings: assessment.findings
  };
}

export async function assessWorkflowVersion(
  workflowDir: string,
  manifestOrVersionId?: WorkflowBundleManifest | string,
  maybeVersionId?: string
): Promise<AtlasWorkflowVersionAssessment> {
  const manifest =
    typeof manifestOrVersionId === "object"
      ? manifestOrVersionId
      : await readWorkflowBundleManifest(workflowDir);
  const versionId =
    typeof manifestOrVersionId === "string"
      ? manifestOrVersionId
      : maybeVersionId ?? manifest.currentVersion;
  const version = manifest.versions.find((candidate) => candidate.id === versionId);

  if (version === undefined) {
    throw new Error(`Workflow ${manifest.workflowId} does not define version ${versionId}.`);
  }

  const mermaidPath = path.resolve(workflowDir, version.mermaidPath);
  const metadataPath = path.resolve(workflowDir, version.metadataPath);
  const mermaid = await readFile(mermaidPath, "utf8");
  const metadata = await readWorkflowMetadata(metadataPath);
  const graph = parseFlowchartMermaid(mermaid);
  const syntax = await validateMermaidSyntax(mermaid);
  const auditInput = {
    manifest,
    version,
    metadata,
    graph,
    ...(!syntax.ok ? { syntaxError: syntax.message ?? "Unknown Mermaid parse error." } : {})
  };
  const findings = runAtlasAudits(auditInput);
  const layout = await buildAtlasLayoutArtifact(graph, metadata, findings);

  return {
    workflowId: manifest.workflowId,
    versionId: version.id,
    manifest,
    version,
    source: {
      mermaidPath: version.mermaidPath,
      metadataPath: version.metadataPath
    },
    metadata,
    mermaid,
    graph,
    layout,
    findings
  };
}

export async function discoverWorkflowDirs(workflowRoot: string): Promise<readonly string[]> {
  const rootManifest = path.join(workflowRoot, WORKFLOW_ATLAS_MANIFEST_FILE);
  try {
    await readFile(rootManifest, "utf8");
    return [workflowRoot];
  } catch {
    // The root is a corpus directory. Inspect direct children for manifests.
  }

  const entries = await readdir(workflowRoot, { withFileTypes: true });
  const workflowDirs: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const candidate = path.join(workflowRoot, entry.name);
    try {
      await readFile(path.join(candidate, WORKFLOW_ATLAS_MANIFEST_FILE), "utf8");
      workflowDirs.push(candidate);
    } catch {
      // Ignore non-workflow child directories such as generated public output.
    }
  }

  return workflowDirs.sort();
}

function toPublicPath(relativePath: string): string {
  return `/${relativePath.split(path.sep).join("/")}`;
}
