import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

import type {
  ReviewBundle,
  ReviewChangedFile,
  ReviewComparison,
  ReviewDiffSummary,
  ReviewFileStatus,
  ReviewLogReference,
  ReviewState
} from "@andromeda/shared/review/types";

import type { MissionAuditLog, MissionStore } from "../missions";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 30_000;

/**
 * Real-data constant: lifecycle transitions for `ReviewState`. Mirrors the
 * shape of `validMissionTransitions` in `missionStore` so the renderer can
 * reuse the legality-check pattern.
 *
 * - `draft` → `ready` once the worktree has no in-flight worker writes.
 * - `ready` ⇄ `needs-work` for reviewer rework cycles.
 * - `ready` → `merge-ready` once the reviewer signs off.
 * - `merge-ready` is treated as terminal here; merging into the project repo
 *   removes the bundle from active review surfaces.
 * - Any state can escalate to `blocked` (failed tests, collision, policy denial).
 * - `blocked` recovers to `needs-work` after the blocker clears.
 */
export const validReviewTransitions = {
  draft: ["ready", "blocked"],
  ready: ["needs-work", "merge-ready", "blocked"],
  "needs-work": ["draft", "ready", "blocked"],
  "merge-ready": ["blocked"],
  blocked: ["needs-work"]
} as const satisfies Readonly<Record<ReviewState, readonly ReviewState[]>>;

export function isValidReviewTransition(from: ReviewState, to: ReviewState): boolean {
  const allowed = validReviewTransitions[from];
  return (allowed as readonly ReviewState[]).includes(to);
}

export interface ReviewBundleStore {
  assemble(missionId: string): Promise<ReviewBundle>;
  get(bundleId: string): Promise<ReviewBundle | null>;
  transition(bundleId: string, nextState: ReviewState): Promise<ReviewBundle>;
  compare(bundleAId: string, bundleBId: string): Promise<ReviewComparison>;
}

/**
 * Minimal indirection so tests don't have to spawn `git`. Production passes
 * an executor that shells out to `child_process.execFile`.
 */
export interface GitDiffExecutor {
  nameStatus(cwd: string): Promise<string>;
  numStat(cwd: string): Promise<string>;
}

export const defaultGitDiffExecutor: GitDiffExecutor = {
  async nameStatus(cwd: string): Promise<string> {
    const { stdout } = await execFileAsync(
      "git",
      ["diff", "--name-status", "HEAD"],
      { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
    );
    return stdout;
  },
  async numStat(cwd: string): Promise<string> {
    const { stdout } = await execFileAsync(
      "git",
      ["diff", "--numstat", "HEAD"],
      { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
    );
    return stdout;
  }
};

export interface ReviewBundleStoreDependencies {
  readonly missionStore: MissionStore;
  readonly auditLog: MissionAuditLog;
  readonly gitExecutor?: GitDiffExecutor;
}

export class InMemoryReviewBundleStore implements ReviewBundleStore {
  private readonly bundles = new Map<string, ReviewBundle>();
  private readonly missionStore: MissionStore;
  private readonly auditLog: MissionAuditLog;
  private readonly gitExecutor: GitDiffExecutor;

  public constructor(deps: ReviewBundleStoreDependencies) {
    this.missionStore = deps.missionStore;
    this.auditLog = deps.auditLog;
    this.gitExecutor = deps.gitExecutor ?? defaultGitDiffExecutor;
  }

  public async assemble(missionId: string): Promise<ReviewBundle> {
    const mission = await this.missionStore.get(missionId);
    if (mission === null) {
      throw new Error(`ReviewBundleStore.assemble: mission "${missionId}" not found`);
    }
    if (mission.worktreePath === null) {
      throw new Error(
        `ReviewBundleStore.assemble: mission "${missionId}" has no worktree path; cannot diff`
      );
    }

    const cwd = mission.worktreePath;
    const [nameStatus, numStat] = await Promise.all([
      this.safeExec(() => this.gitExecutor.nameStatus(cwd), missionId, "nameStatus"),
      this.safeExec(() => this.gitExecutor.numStat(cwd), missionId, "numStat")
    ]);

    const fileStatuses = parseNameStatus(nameStatus);
    const lineCounts = parseNumStat(numStat);
    const changedFiles = mergeChangedFiles(fileStatuses, lineCounts);
    const diffSummary = summarizeDiff(changedFiles);

    const logs = await this.collectLogReferences(missionId);

    const now = new Date().toISOString();
    const bundle: ReviewBundle = {
      id: randomUUID(),
      missionId,
      state: "draft",
      diffSummary,
      changedFiles,
      logs,
      artifactPaths: [],
      screenshotPaths: [],
      testOutputRef: null,
      createdAt: now,
      updatedAt: now
    };
    this.bundles.set(bundle.id, bundle);
    return bundle;
  }

  public async get(bundleId: string): Promise<ReviewBundle | null> {
    return this.bundles.get(bundleId) ?? null;
  }

  public async transition(bundleId: string, nextState: ReviewState): Promise<ReviewBundle> {
    const existing = this.bundles.get(bundleId);
    if (existing === undefined) {
      throw new Error(`ReviewBundleStore.transition: bundle "${bundleId}" not found`);
    }
    if (existing.state === nextState) return existing;
    if (!isValidReviewTransition(existing.state, nextState)) {
      throw new Error(
        `ReviewBundleStore.transition: illegal transition "${existing.state}" -> "${nextState}" for bundle "${bundleId}"`
      );
    }
    const updated: ReviewBundle = {
      ...existing,
      state: nextState,
      updatedAt: new Date().toISOString()
    };
    this.bundles.set(bundleId, updated);
    return updated;
  }

  public async compare(bundleAId: string, bundleBId: string): Promise<ReviewComparison> {
    const a = this.bundles.get(bundleAId);
    const b = this.bundles.get(bundleBId);
    if (a === undefined) {
      throw new Error(`ReviewBundleStore.compare: bundle "${bundleAId}" not found`);
    }
    if (b === undefined) {
      throw new Error(`ReviewBundleStore.compare: bundle "${bundleBId}" not found`);
    }
    const aPaths = new Set(a.changedFiles.map((f) => f.path));
    const bPaths = new Set(b.changedFiles.map((f) => f.path));
    const common: string[] = [];
    const divergent: string[] = [];
    for (const p of aPaths) {
      if (bPaths.has(p)) common.push(p);
      else divergent.push(p);
    }
    for (const p of bPaths) {
      if (!aPaths.has(p)) divergent.push(p);
    }
    return {
      bundleAId,
      bundleAState: a.state,
      bundleBId,
      bundleBState: b.state,
      commonFiles: common.sort(),
      divergentFiles: divergent.sort(),
      verdict: null
    };
  }

  private async collectLogReferences(missionId: string): Promise<readonly ReviewLogReference[]> {
    const out: ReviewLogReference[] = [];
    try {
      for await (const entry of this.auditLog.query({ missionId })) {
        if (entry.workerId === null) continue;
        out.push({ workerId: entry.workerId, ref: entry.id });
      }
    } catch (error) {
      console.error(
        `[reviewBundleStore] collectLogReferences for mission ${missionId} failed`,
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
    }
    return out;
  }

  private async safeExec(
    fn: () => Promise<string>,
    missionId: string,
    label: string
  ): Promise<string> {
    try {
      return await fn();
    } catch (error) {
      console.error(`[reviewBundleStore] git ${label} failed for mission ${missionId}`, error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      return "";
    }
  }
}

// -- pure parsers (exported for tests) ---------------------------------------

export function parseNameStatus(raw: string): readonly { path: string; status: ReviewFileStatus }[] {
  const out: { path: string; status: ReviewFileStatus }[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.length === 0) continue;
    const parts = line.split(/\t/);
    const code = parts[0] ?? "";
    const path = parts[1] ?? "";
    if (path === "") continue;
    let status: ReviewFileStatus;
    if (code.startsWith("A")) status = "added";
    else if (code.startsWith("D")) status = "deleted";
    else status = "modified";
    out.push({ path, status });
  }
  return out;
}

export function parseNumStat(raw: string): Map<string, { added: number; removed: number }> {
  const out = new Map<string, { added: number; removed: number }>();
  for (const line of raw.split(/\r?\n/)) {
    if (line.length === 0) continue;
    const parts = line.split(/\t/);
    const addedRaw = parts[0] ?? "";
    const removedRaw = parts[1] ?? "";
    const path = parts[2] ?? "";
    if (path === "") continue;
    // `-` means binary; treat as 0 lines.
    const added = addedRaw === "-" ? 0 : Number.parseInt(addedRaw, 10);
    const removed = removedRaw === "-" ? 0 : Number.parseInt(removedRaw, 10);
    out.set(path, {
      added: Number.isFinite(added) ? added : 0,
      removed: Number.isFinite(removed) ? removed : 0
    });
  }
  return out;
}

function mergeChangedFiles(
  statuses: readonly { path: string; status: ReviewFileStatus }[],
  lineCounts: Map<string, { added: number; removed: number }>
): readonly ReviewChangedFile[] {
  return statuses.map((s): ReviewChangedFile => {
    const counts = lineCounts.get(s.path) ?? { added: 0, removed: 0 };
    return {
      path: s.path,
      status: s.status,
      linesAdded: counts.added,
      linesRemoved: counts.removed
    };
  });
}

function summarizeDiff(files: readonly ReviewChangedFile[]): ReviewDiffSummary {
  let filesAdded = 0;
  let filesChanged = 0;
  let filesDeleted = 0;
  let linesAddedTotal = 0;
  let linesRemovedTotal = 0;
  for (const f of files) {
    if (f.status === "added") filesAdded += 1;
    else if (f.status === "deleted") filesDeleted += 1;
    else filesChanged += 1;
    linesAddedTotal += f.linesAdded;
    linesRemovedTotal += f.linesRemoved;
  }
  return { filesAdded, filesChanged, filesDeleted, linesAddedTotal, linesRemovedTotal };
}
