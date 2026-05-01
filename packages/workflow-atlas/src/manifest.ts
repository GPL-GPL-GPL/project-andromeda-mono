import { readFile } from "node:fs/promises";
import path from "node:path";

import type {
  WorkflowBundleManifest,
  WorkflowMetadata,
  WorkflowVersionRecord
} from "./types";

export const WORKFLOW_ATLAS_MANIFEST_FILE = "workflow.atlas.json";

export function createEmptyWorkflowMetadata(
  workflowId: string,
  versionId: string
): WorkflowMetadata {
  return {
    schemaVersion: 1,
    workflowId,
    versionId,
    nodes: {},
    edges: {}
  };
}

export async function readWorkflowBundleManifest(
  workflowDir: string
): Promise<WorkflowBundleManifest> {
  const manifestPath = path.join(workflowDir, WORKFLOW_ATLAS_MANIFEST_FILE);
  return validateWorkflowBundleManifest(
    JSON.parse(await readFile(manifestPath, "utf8")) as unknown,
    manifestPath
  );
}

export async function readWorkflowMetadata(metadataPath: string): Promise<WorkflowMetadata> {
  return validateWorkflowMetadata(
    JSON.parse(await readFile(metadataPath, "utf8")) as unknown,
    metadataPath
  );
}

export function validateWorkflowBundleManifest(
  value: unknown,
  source = "workflow manifest"
): WorkflowBundleManifest {
  const manifest = expectRecord(value, source);
  const versions = manifest["versions"];

  if (!Array.isArray(versions)) {
    throw new Error(`${source}: versions must be an array.`);
  }

  const parsed: WorkflowBundleManifest = {
    schemaVersion: expectLiteralOne(manifest["schemaVersion"], source, "schemaVersion"),
    workflowId: expectNonEmptyString(manifest["workflowId"], source, "workflowId"),
    title: expectNonEmptyString(manifest["title"], source, "title"),
    owner: expectNonEmptyString(manifest["owner"], source, "owner"),
    domain: expectNonEmptyString(manifest["domain"], source, "domain"),
    currentVersion: expectNonEmptyString(manifest["currentVersion"], source, "currentVersion"),
    versions: versions.map((version, index) =>
      validateWorkflowVersionRecord(version, `${source}: versions[${index}]`)
    )
  };

  if (!parsed.versions.some((version) => version.id === parsed.currentVersion)) {
    throw new Error(`${source}: currentVersion must match one versions[].id.`);
  }

  return parsed;
}

export function validateWorkflowMetadata(value: unknown, source = "workflow metadata"): WorkflowMetadata {
  const metadata = expectRecord(value, source);
  return {
    schemaVersion: expectLiteralOne(metadata["schemaVersion"], source, "schemaVersion"),
    workflowId: expectNonEmptyString(metadata["workflowId"], source, "workflowId"),
    versionId: expectNonEmptyString(metadata["versionId"], source, "versionId"),
    nodes: validateRecordMap(metadata["nodes"], source, "nodes"),
    edges: validateRecordMap(metadata["edges"], source, "edges")
  };
}

function validateWorkflowVersionRecord(value: unknown, source: string): WorkflowVersionRecord {
  const record = expectRecord(value, source);
  const status = expectNonEmptyString(record["status"], source, "status");
  if (!["draft", "current", "archived"].includes(status)) {
    throw new Error(`${source}: status must be draft, current, or archived.`);
  }

  return {
    id: expectNonEmptyString(record["id"], source, "id"),
    createdAt: expectNonEmptyString(record["createdAt"], source, "createdAt"),
    status: status as WorkflowVersionRecord["status"],
    mermaidPath: expectNonEmptyString(record["mermaidPath"], source, "mermaidPath"),
    metadataPath: expectNonEmptyString(record["metadataPath"], source, "metadataPath"),
    ...(typeof record["notes"] === "string" && record["notes"].trim().length > 0
      ? { notes: record["notes"] }
      : {})
  };
}

function validateRecordMap(value: unknown, source: string, field: string): Record<string, object> {
  const record = expectRecord(value, `${source}: ${field}`);
  for (const [key, entry] of Object.entries(record)) {
    expectRecord(entry, `${source}: ${field}.${key}`);
  }
  return record as Record<string, object>;
}

function expectRecord(value: unknown, source: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${source} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function expectNonEmptyString(value: unknown, source: string, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${source}: ${field} must be a non-empty string.`);
  }
  return value;
}

function expectLiteralOne(value: unknown, source: string, field: string): 1 {
  if (value !== 1) {
    throw new Error(`${source}: ${field} must be 1.`);
  }
  return 1;
}
