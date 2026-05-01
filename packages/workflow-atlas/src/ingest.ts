import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { pickPrimaryMermaidFence } from "./markdown";
import { createEmptyWorkflowMetadata, WORKFLOW_ATLAS_MANIFEST_FILE } from "./manifest";
import type { WorkflowBundleManifest } from "./types";

export interface IngestMarkdownWorkflowOptions {
  readonly markdown: string;
  readonly outDir: string;
  readonly workflowId: string;
  readonly title: string;
  readonly version: string;
  readonly owner?: string;
  readonly domain?: string;
  readonly createdAt?: string;
}

export async function ingestMarkdownWorkflow(
  options: IngestMarkdownWorkflowOptions
): Promise<WorkflowBundleManifest> {
  const fence = pickPrimaryMermaidFence(options.markdown);
  const versionDir = path.join(options.outDir, "versions", options.version);
  await mkdir(versionDir, { recursive: true });

  const manifest: WorkflowBundleManifest = {
    schemaVersion: 1,
    workflowId: options.workflowId,
    title: options.title,
    owner: options.owner ?? "local",
    domain: options.domain ?? "documentation",
    currentVersion: options.version,
    versions: [
      {
        id: options.version,
        createdAt: options.createdAt ?? new Date().toISOString(),
        status: "current",
        mermaidPath: `versions/${options.version}/flow.mmd`,
        metadataPath: `versions/${options.version}/metadata.json`,
        notes: `Ingested from markdown mermaid fence lines ${fence.startLine}-${fence.endLine}.`
      }
    ]
  };

  await writeFile(path.join(versionDir, "flow.mmd"), `${fence.body.trim()}\n`, "utf8");
  await writeFile(
    path.join(versionDir, "metadata.json"),
    `${JSON.stringify(createEmptyWorkflowMetadata(options.workflowId, options.version), null, 2)}\n`,
    "utf8"
  );
  await writeFile(
    path.join(options.outDir, WORKFLOW_ATLAS_MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );

  return manifest;
}
