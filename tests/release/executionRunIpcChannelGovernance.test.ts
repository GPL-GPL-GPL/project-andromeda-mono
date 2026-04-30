import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

type ChannelEntries = ReadonlyMap<string, string>;

const repoRoot = path.resolve(__dirname, "..", "..");

const legacyCompatibilityChannels = {
  missionIpcChannels: {
    create: "andromeda:mission:create",
    start: "andromeda:mission:start",
    stop: "andromeda:mission:stop",
    list: "andromeda:mission:list",
    transition: "andromeda:mission:transition",
    previewGitInit: "andromeda:mission:previewGitInit",
    initializeGit: "andromeda:mission:initializeGit",
    revealWorktree: "andromeda:mission:revealWorktree",
    summarizeWorktreeDiff: "andromeda:mission:summarizeWorktreeDiff",
    mergeWorktree: "andromeda:mission:mergeWorktree",
    discardWorktree: "andromeda:mission:discardWorktree",
    followUp: "andromeda:mission:followUp",
    complete: "andromeda:mission:complete",
    queryAudit: "andromeda:mission:queryAudit"
  },
  fleetIpcChannels: {
    start: "andromeda:fleet:start",
    list: "andromeda:fleet:list",
    get: "andromeda:fleet:get",
    abortLane: "andromeda:fleet:abortLane",
    abortRun: "andromeda:fleet:abortRun",
    compile: "andromeda:fleet:compile",
    parseSpec: "andromeda:fleet:parseSpec"
  }
} as const;

const canonicalExecutionRunCommandChannels = {
  createRun: "andromeda:executionRun:createRun",
  createSingleRun: "andromeda:executionRun:createSingleRun",
  createFleetRun: "andromeda:executionRun:createFleetRun",
  createFleetRunFromPlan: "andromeda:executionRun:createFleetRunFromPlan",
  createNode: "andromeda:executionRun:createNode",
  getRun: "andromeda:executionRun:getRun",
  listRuns: "andromeda:executionRun:listRuns",
  previewGitInit: "andromeda:executionRun:previewGitInit",
  initializeGit: "andromeda:executionRun:initializeGit",
  compileFleetPlan: "andromeda:executionRun:compileFleetPlan",
  parseFleetPlan: "andromeda:executionRun:parseFleetPlan",
  startNode: "andromeda:executionRun:startNode",
  followUpNode: "andromeda:executionRun:followUpNode",
  completeNode: "andromeda:executionRun:completeNode",
  abortNode: "andromeda:executionRun:abortNode",
  abortRun: "andromeda:executionRun:abortRun",
  revealWorktree: "andromeda:executionRun:revealWorktree",
  summarizeWorktreeDiff: "andromeda:executionRun:summarizeWorktreeDiff",
  mergeWorktree: "andromeda:executionRun:mergeWorktree",
  discardWorktree: "andromeda:executionRun:discardWorktree",
  inspectAudit: "andromeda:executionRun:inspectAudit"
} as const;

function readRepoFile(repoRelativePath: string): string {
  return readFileSync(path.join(repoRoot, repoRelativePath), "utf8");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function extractConstObjectBody(sourceText: string, exportName: string): string {
  const objectPattern = new RegExp(
    `export\\s+const\\s+${escapeRegExp(exportName)}\\s*=\\s*\\{([\\s\\S]*?)\\}\\s+as\\s+const`,
    "u"
  );
  const match = objectPattern.exec(sourceText);

  if (match === null) {
    throw new Error(`Missing exported const object: ${exportName}`);
  }

  const body = match[1];
  if (body === undefined) {
    throw new Error(`Missing exported const object body: ${exportName}`);
  }
  return body;
}

function extractStringChannelEntries(sourceText: string, exportName: string): ChannelEntries {
  const objectBody = extractConstObjectBody(sourceText, exportName);
  const entries = new Map<string, string>();
  const propertyPattern = /\b([A-Za-z_$][\w$]*)\s*:\s*"([^"]+)"/gu;

  for (const match of objectBody.matchAll(propertyPattern)) {
    const key = match[1];
    const value = match[2];
    if (key === undefined || value === undefined) {
      continue;
    }
    entries.set(key, value);
  }

  return entries;
}

function expectExactChannels(
  actualEntries: ChannelEntries,
  expectedEntries: Record<string, string>,
  surfaceName: string
): void {
  const actual = Object.fromEntries(actualEntries);

  expect(actual, `${surfaceName} channel keys changed; update governance before expanding legacy IPC`).toEqual(
    expectedEntries
  );
}

function expectRequiredChannels(
  actualEntries: ChannelEntries,
  expectedEntries: Record<string, string>,
  surfaceName: string
): void {
  for (const [key, value] of Object.entries(expectedEntries)) {
    expect(actualEntries.get(key), `${surfaceName} is missing required channel ${key}`).toBe(value);
  }
}

describe("ExecutionRun IPC channel governance", () => {
  it("freezes legacy mission compatibility IPC channels", () => {
    const sourceText = readRepoFile("packages/shared/src/ipc/missionChannels.ts");
    const actualEntries = extractStringChannelEntries(sourceText, "missionIpcChannels");

    expectExactChannels(
      actualEntries,
      legacyCompatibilityChannels.missionIpcChannels,
      "mission"
    );
  });

  it("freezes legacy fleet compatibility IPC channels", () => {
    const sourceText = readRepoFile("packages/shared/src/ipc/fleetChannels.ts");
    const actualEntries = extractStringChannelEntries(sourceText, "fleetIpcChannels");

    expectExactChannels(actualEntries, legacyCompatibilityChannels.fleetIpcChannels, "fleet");
  });

  it("keeps the canonical ExecutionRun command IPC surface available", () => {
    const sourceText = readRepoFile("packages/shared/src/ipc/executionRunChannels.ts");
    const actualEntries = extractStringChannelEntries(sourceText, "executionRunIpcChannels");

    expectRequiredChannels(
      actualEntries,
      canonicalExecutionRunCommandChannels,
      "ExecutionRun command IPC"
    );
  });
});
