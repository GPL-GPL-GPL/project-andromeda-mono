import type {
  Mission,
  MissionAuditEntry,
  MissionStatus,
  WorkerRole,
  WorkerRuntime,
  WorkerUnit
} from "@andromeda/shared/domain/types";

/**
 * Channel name constants for the Phase 3 mission IPC surface. The string values
 * are stable contracts shared between main and renderer; never reuse one of
 * these names for an unrelated channel.
 */
export const missionIpcChannels = {
  create: "andromeda:mission:create",
  start: "andromeda:mission:start",
  stop: "andromeda:mission:stop",
  list: "andromeda:mission:list",
  transition: "andromeda:mission:transition",
  // Guided git-init affordance: when a project is not yet a git repo, the
  // renderer first calls previewGitInit to show the user what would be
  // committed, then initializeGit once the user confirms.
  previewGitInit: "andromeda:mission:previewGitInit",
  initializeGit: "andromeda:mission:initializeGit",
  revealWorktree: "andromeda:mission:revealWorktree",
  summarizeWorktreeDiff: "andromeda:mission:summarizeWorktreeDiff",
  mergeWorktree: "andromeda:mission:mergeWorktree",
  discardWorktree: "andromeda:mission:discardWorktree",
  // Andromeda Agent SDK runtime affordances: send a follow-up turn to a
  // session that's parked in `awaiting`, or mark the mission complete to
  // close the session and bring the orbiting ship home.
  followUp: "andromeda:mission:followUp",
  complete: "andromeda:mission:complete",
  // Per-mission audit log query. Returns the audit trail keyed by
  // missionId, optionally filtered to entries strictly newer than
  // sinceIso. Used by the renderer's MissionDetailView to render a live
  // activity feed (tool calls, model text, turn boundaries).
  queryAudit: "andromeda:mission:queryAudit"
} as const;

export type MissionIpcChannel = (typeof missionIpcChannels)[keyof typeof missionIpcChannels];

// ---------------------------------------------------------------------------
// Request payloads
// ---------------------------------------------------------------------------

export interface MissionCreateRequestPayload {
  readonly targetStarId: string;
  readonly prompt: string;
  readonly runtime: WorkerRuntime;
  readonly role: WorkerRole;
  readonly sandboxMode: Mission["sandboxMode"];
  readonly worktreePath?: string | null;
  readonly contextPolicyId?: string;
  readonly memoryLinkIds?: readonly string[];
}

export interface MissionStartRequestPayload {
  readonly missionId: string;
}

export interface MissionStopRequestPayload {
  readonly missionId: string;
  readonly workerId: string;
}

export interface MissionListRequestPayload {
  readonly status?: MissionStatus;
  readonly runtime?: WorkerRuntime;
  readonly targetStarId?: string;
}

export interface MissionTransitionRequestPayload {
  readonly missionId: string;
  readonly nextStatus: MissionStatus;
}

export interface MissionPreviewGitInitRequestPayload {
  readonly projectId: string;
  /**
   * Caller-supplied gitignore content to evaluate. Set this so the preview
   * accurately reflects the file list under the patterns the user will
   * actually commit. The renderer typically derives this from
   * `suggestGitignore` keyed on the project's detected stack.
   */
  readonly gitignoreContent: string;
  readonly maxFiles?: number;
}

export interface MissionInitializeGitRequestPayload {
  readonly projectId: string;
  readonly gitignoreContent: string;
  readonly commitMessage?: string;
}

export interface MissionRevealWorktreeRequestPayload {
  readonly missionId: string;
}

export interface MissionSummarizeWorktreeDiffRequestPayload {
  readonly missionId: string;
}

export interface MissionMergeWorktreeRequestPayload {
  readonly missionId: string;
}

export interface MissionDiscardWorktreeRequestPayload {
  readonly missionId: string;
}

export interface MissionDiffSummaryFile {
  readonly path: string;
  readonly change: "added" | "modified" | "deleted" | "renamed";
}

// ---------------------------------------------------------------------------
// Response payloads
// ---------------------------------------------------------------------------

export interface MissionCreateResponsePayload {
  readonly mission: Mission;
}

export interface MissionStartResponsePayload {
  readonly mission: Mission;
  readonly worker: WorkerUnit;
  readonly worktreePath: string;
  readonly auditEntries: readonly MissionAuditEntry[];
}

export interface MissionStopResponsePayload {
  readonly mission: Mission;
  readonly auditEntries: readonly MissionAuditEntry[];
}

export interface MissionFollowUpRequestPayload {
  readonly missionId: string;
  readonly prompt: string;
}

export interface MissionFollowUpResponsePayload {
  readonly mission: Mission;
  readonly auditEntries: readonly MissionAuditEntry[];
}

export interface MissionCompleteRequestPayload {
  readonly missionId: string;
}

export interface MissionCompleteResponsePayload {
  readonly mission: Mission;
  readonly auditEntries: readonly MissionAuditEntry[];
}

export interface MissionQueryAuditRequestPayload {
  readonly missionId: string;
  /** ISO timestamp; if set, only entries with `occurredAt > sinceIso` are returned. */
  readonly sinceIso?: string;
  /** Cap on returned entries (chronological, oldest first). Default 500. */
  readonly limit?: number;
}

export interface MissionQueryAuditResponsePayload {
  readonly missionId: string;
  readonly entries: readonly MissionAuditEntry[];
}

export interface MissionListResponsePayload {
  readonly missions: readonly Mission[];
}

export interface MissionTransitionResponsePayload {
  readonly mission: Mission;
}

export interface MissionPreviewGitInitResponsePayload {
  readonly projectId: string;
  readonly absolutePath: string;
  readonly suggestedGitignore: string;
  readonly filesToCommit: readonly string[];
  readonly totalBytes: number;
  readonly truncated: boolean;
}

export interface MissionInitializeGitResponsePayload {
  readonly projectId: string;
  readonly absolutePath: string;
  readonly initialCommitSha: string;
}

export interface MissionRevealWorktreeResponsePayload {
  readonly missionId: string;
  readonly revealedPath: string;
}

export interface MissionSummarizeWorktreeDiffResponsePayload {
  readonly missionId: string;
  readonly projectRepoPath: string;
  readonly projectBranch: string;
  readonly missionBranch: string;
  readonly baseCommitSha: string;
  readonly headCommitSha: string;
  readonly insertions: number;
  readonly deletions: number;
  readonly changedFiles: readonly MissionDiffSummaryFile[];
  readonly pendingWorktreeFiles: readonly MissionDiffSummaryFile[];
  /**
   * Project's main checkout has uncommitted edits. Merge would risk
   * colliding with the user's in-flight work; the renderer disables the
   * merge button when this is true.
   */
  readonly projectHasUncommittedChanges: boolean;
  /**
   * Agent's worktree has uncommitted edits the per-turn auto-commit
   * didn't capture. The renderer surfaces this as a separate banner so
   * the user knows what state they'd be merging.
   */
  readonly worktreeHasUncommittedChanges: boolean;
}

export interface MissionMergeWorktreeResponsePayload {
  readonly missionId: string;
  readonly projectRepoPath: string;
  readonly projectBranch: string;
  readonly missionBranch: string;
  readonly mergedCommitSha: string;
  readonly removedWorktree: boolean;
}

export interface MissionDiscardWorktreeResponsePayload {
  readonly missionId: string;
  readonly projectRepoPath: string;
  readonly missionBranch: string;
  readonly removedWorktree: boolean;
  readonly removedBranch: boolean;
}

// ---------------------------------------------------------------------------
// Discriminated request/response unions keyed on `channel`
// ---------------------------------------------------------------------------

export type MissionIpcRequest =
  | { readonly channel: typeof missionIpcChannels.create; readonly payload: MissionCreateRequestPayload }
  | { readonly channel: typeof missionIpcChannels.start; readonly payload: MissionStartRequestPayload }
  | { readonly channel: typeof missionIpcChannels.stop; readonly payload: MissionStopRequestPayload }
  | { readonly channel: typeof missionIpcChannels.list; readonly payload: MissionListRequestPayload }
  | {
      readonly channel: typeof missionIpcChannels.transition;
      readonly payload: MissionTransitionRequestPayload;
    }
  | {
      readonly channel: typeof missionIpcChannels.previewGitInit;
      readonly payload: MissionPreviewGitInitRequestPayload;
    }
  | {
      readonly channel: typeof missionIpcChannels.initializeGit;
      readonly payload: MissionInitializeGitRequestPayload;
    }
  | {
      readonly channel: typeof missionIpcChannels.revealWorktree;
      readonly payload: MissionRevealWorktreeRequestPayload;
    }
  | {
      readonly channel: typeof missionIpcChannels.summarizeWorktreeDiff;
      readonly payload: MissionSummarizeWorktreeDiffRequestPayload;
    }
  | {
      readonly channel: typeof missionIpcChannels.mergeWorktree;
      readonly payload: MissionMergeWorktreeRequestPayload;
    }
  | {
      readonly channel: typeof missionIpcChannels.discardWorktree;
      readonly payload: MissionDiscardWorktreeRequestPayload;
    }
  | {
      readonly channel: typeof missionIpcChannels.followUp;
      readonly payload: MissionFollowUpRequestPayload;
    }
  | {
      readonly channel: typeof missionIpcChannels.complete;
      readonly payload: MissionCompleteRequestPayload;
    }
  | {
      readonly channel: typeof missionIpcChannels.queryAudit;
      readonly payload: MissionQueryAuditRequestPayload;
    };

export type MissionIpcSuccess<TChannel extends MissionIpcChannel, TData> = {
  readonly ok: true;
  readonly channel: TChannel;
  readonly data: TData;
};

export type MissionIpcFailure<TChannel extends MissionIpcChannel> = {
  readonly ok: false;
  readonly channel: TChannel;
  readonly error: string;
};

export type MissionIpcResponse =
  | MissionIpcSuccess<typeof missionIpcChannels.create, MissionCreateResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.create>
  | MissionIpcSuccess<typeof missionIpcChannels.start, MissionStartResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.start>
  | MissionIpcSuccess<typeof missionIpcChannels.stop, MissionStopResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.stop>
  | MissionIpcSuccess<typeof missionIpcChannels.list, MissionListResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.list>
  | MissionIpcSuccess<typeof missionIpcChannels.transition, MissionTransitionResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.transition>
  | MissionIpcSuccess<typeof missionIpcChannels.previewGitInit, MissionPreviewGitInitResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.previewGitInit>
  | MissionIpcSuccess<typeof missionIpcChannels.initializeGit, MissionInitializeGitResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.initializeGit>
  | MissionIpcSuccess<typeof missionIpcChannels.revealWorktree, MissionRevealWorktreeResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.revealWorktree>
  | MissionIpcSuccess<typeof missionIpcChannels.summarizeWorktreeDiff, MissionSummarizeWorktreeDiffResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.summarizeWorktreeDiff>
  | MissionIpcSuccess<typeof missionIpcChannels.mergeWorktree, MissionMergeWorktreeResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.mergeWorktree>
  | MissionIpcSuccess<typeof missionIpcChannels.discardWorktree, MissionDiscardWorktreeResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.discardWorktree>
  | MissionIpcSuccess<typeof missionIpcChannels.followUp, MissionFollowUpResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.followUp>
  | MissionIpcSuccess<typeof missionIpcChannels.complete, MissionCompleteResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.complete>
  | MissionIpcSuccess<typeof missionIpcChannels.queryAudit, MissionQueryAuditResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.queryAudit>;

// ---------------------------------------------------------------------------
// Preload-facing API surface (typed for renderer consumption)
// ---------------------------------------------------------------------------

export interface MissionPreloadApi {
  create(
    payload: MissionCreateRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.create, MissionCreateResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.create>
  >;
  start(
    payload: MissionStartRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.start, MissionStartResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.start>
  >;
  stop(
    payload: MissionStopRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.stop, MissionStopResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.stop>
  >;
  list(
    payload?: MissionListRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.list, MissionListResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.list>
  >;
  transition(
    payload: MissionTransitionRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.transition, MissionTransitionResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.transition>
  >;
  previewGitInit(
    payload: MissionPreviewGitInitRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.previewGitInit, MissionPreviewGitInitResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.previewGitInit>
  >;
  initializeGit(
    payload: MissionInitializeGitRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.initializeGit, MissionInitializeGitResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.initializeGit>
  >;
  revealWorktree(
    payload: MissionRevealWorktreeRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.revealWorktree, MissionRevealWorktreeResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.revealWorktree>
  >;
  summarizeWorktreeDiff(
    payload: MissionSummarizeWorktreeDiffRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.summarizeWorktreeDiff, MissionSummarizeWorktreeDiffResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.summarizeWorktreeDiff>
  >;
  mergeWorktree(
    payload: MissionMergeWorktreeRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.mergeWorktree, MissionMergeWorktreeResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.mergeWorktree>
  >;
  discardWorktree(
    payload: MissionDiscardWorktreeRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.discardWorktree, MissionDiscardWorktreeResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.discardWorktree>
  >;
  followUp(
    payload: MissionFollowUpRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.followUp, MissionFollowUpResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.followUp>
  >;
  complete(
    payload: MissionCompleteRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.complete, MissionCompleteResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.complete>
  >;
  queryAudit(
    payload: MissionQueryAuditRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.queryAudit, MissionQueryAuditResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.queryAudit>
  >;
}
