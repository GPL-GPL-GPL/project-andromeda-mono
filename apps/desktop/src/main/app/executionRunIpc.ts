import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { BrowserWindow, ipcMain, shell } from "electron";

import {
  buildFleetExecutionRunCommand,
  buildFleetExecutionRunCommandFromPlan,
  buildSingleExecutionRunCommand,
  executionRunNodeWorktreeKey,
  parseSpec,
  suggestGitignore
} from "@andromeda/runtime";
import { SpecParseError } from "@andromeda/runtime";
import type {
  CreateExecutionRunCommand,
  ExecutionRunFilter,
  ExecutionRunService,
  ExecutionRunWithNodes,
  ExecutionSessionDriver,
  FleetCompiler,
  GitInitializer,
  MissionAuditLog,
  WorktreeManager,
  WorktreeMerger
} from "@andromeda/runtime";
import type { ProjectScanner } from "@andromeda/catalog";
import type { CatalogRepository } from "@andromeda/shared/db";
import type {
  ExecutionRun,
  ExecutionRunNode,
  FleetTarget,
  MissionAuditEntry,
  ProjectCatalogEntry
} from "@andromeda/shared/domain/types";
import {
  EXECUTION_RUN_EVENT_CHANNEL,
  executionRunIpcChannels,
  type ExecutionRunAbortRunRequestPayload,
  type ExecutionRunAbortRunResponsePayload,
  type ExecutionRunCreateFleetRunFromPlanRequestPayload,
  type ExecutionRunCreateFleetRunRequestPayload,
  type ExecutionRunCreateNodeRequestPayload,
  type ExecutionRunCreateRunRequestPayload,
  type ExecutionRunCreateSingleRunRequestPayload,
  type ExecutionRunEventPayload,
  type ExecutionRunFleetCompileLanePreview,
  type ExecutionRunFleetCompileRequestPayload,
  type ExecutionRunFleetCompileResponsePayload,
  type ExecutionRunFleetParseSpecRequestPayload,
  type ExecutionRunFleetParseSpecResponsePayload,
  type ExecutionRunFollowUpNodeRequestPayload,
  type ExecutionRunGetRunRequestPayload,
  type ExecutionRunInitializeGitRequestPayload,
  type ExecutionRunInitializeGitResponsePayload,
  type ExecutionRunInspectAuditRequestPayload,
  type ExecutionRunInspectAuditResponsePayload,
  type ExecutionRunIpcChannel,
  type ExecutionRunIpcFailure,
  type ExecutionRunIpcSuccess,
  type ExecutionRunListRunsRequestPayload,
  type ExecutionRunPreviewGitInitRequestPayload,
  type ExecutionRunPreviewGitInitResponsePayload,
  type ExecutionRunDiscardWorktreeResponsePayload,
  type ExecutionRunMergeWorktreeResponsePayload,
  type ExecutionRunNodeCommandRequestPayload,
  type ExecutionRunNodeCommandResponsePayload,
  type ExecutionRunNodeWorktreeRequestPayload,
  type ExecutionRunRevealWorktreeResponsePayload,
  type ExecutionRunSummarizeWorktreeDiffResponsePayload
} from "@andromeda/shared/ipc/executionRunChannels";

export interface ExecutionRunIpcDependencies {
  readonly executionRunService: ExecutionRunService;
  readonly auditLog: MissionAuditLog;
  readonly executionSessionDriver?: ExecutionRunSessionDriver;
  readonly worktreeManager?: WorktreeManager;
  readonly worktreeMerger?: WorktreeMerger;
  readonly catalogRepository?: CatalogRepository;
  readonly projectScanner?: ProjectScanner;
  readonly gitInitializer?: GitInitializer;
  readonly fleetCompiler?: Pick<FleetCompiler, "compile">;
  readonly persistDatabase?: () => Promise<void> | void;
  readonly idFactory?: () => string;
  readonly now?: () => string;
}

type ExecutionRunSessionDriver = Pick<
  ExecutionSessionDriver,
  "abortNode" | "abortRun" | "completeNode" | "followUpNode" | "startNode"
>;

type ExecutionRunCreateChannel =
  | typeof executionRunIpcChannels.createRun
  | typeof executionRunIpcChannels.createSingleRun
  | typeof executionRunIpcChannels.createFleetRun
  | typeof executionRunIpcChannels.createFleetRunFromPlan;

interface AuditLegacyFilters {
  readonly legacyMissionIds: ReadonlySet<string>;
  readonly legacyFleetRunIds: ReadonlySet<string>;
}

/**
 * Main-process bridge for the enterprise Execution Command API. This is the
 * replacement surface for split mission/fleet IPC. Durable mutations remain
 * on ExecutionRunService; live node sessions can be delegated to an injected
 * ExecutionSessionDriver.
 */
export class ExecutionRunIpc {
  public constructor(private readonly deps: ExecutionRunIpcDependencies) {}

  public register(): void {
    ipcMain.handle(
      executionRunIpcChannels.createRun,
      async (_e, payload: ExecutionRunCreateRunRequestPayload) => this.handleCreateRun(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.createSingleRun,
      async (_e, payload: ExecutionRunCreateSingleRunRequestPayload) =>
        this.handleCreateSingleRun(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.createFleetRun,
      async (_e, payload: ExecutionRunCreateFleetRunRequestPayload) =>
        this.handleCreateFleetRun(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.createFleetRunFromPlan,
      async (_e, payload: ExecutionRunCreateFleetRunFromPlanRequestPayload) =>
        this.handleCreateFleetRunFromPlan(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.createNode,
      async (_e, payload: ExecutionRunCreateNodeRequestPayload) => this.handleCreateNode(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.getRun,
      async (_e, payload: ExecutionRunGetRunRequestPayload) => this.handleGetRun(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.listRuns,
      async (_e, payload?: ExecutionRunListRunsRequestPayload) => this.handleListRuns(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.previewGitInit,
      async (_e, payload: ExecutionRunPreviewGitInitRequestPayload) =>
        this.handlePreviewGitInit(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.initializeGit,
      async (_e, payload: ExecutionRunInitializeGitRequestPayload) =>
        this.handleInitializeGit(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.compileFleetPlan,
      async (_e, payload: ExecutionRunFleetCompileRequestPayload) =>
        this.handleCompileFleetPlan(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.parseFleetPlan,
      async (_e, payload: ExecutionRunFleetParseSpecRequestPayload) =>
        this.handleParseFleetPlan(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.startNode,
      async (_e, payload: ExecutionRunNodeCommandRequestPayload) =>
        this.handleStartNode(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.followUpNode,
      async (_e, payload: ExecutionRunFollowUpNodeRequestPayload) =>
        this.handleFollowUpNode(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.completeNode,
      async (_e, payload: ExecutionRunNodeCommandRequestPayload) =>
        this.handleCompleteNode(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.abortNode,
      async (_e, payload: ExecutionRunNodeCommandRequestPayload) =>
        this.handleAbortNode(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.abortRun,
      async (_e, payload: ExecutionRunAbortRunRequestPayload) => this.handleAbortRun(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.revealWorktree,
      async (_e, payload: ExecutionRunNodeWorktreeRequestPayload) =>
        this.handleRevealWorktree(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.summarizeWorktreeDiff,
      async (_e, payload: ExecutionRunNodeWorktreeRequestPayload) =>
        this.handleSummarizeWorktreeDiff(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.mergeWorktree,
      async (_e, payload: ExecutionRunNodeWorktreeRequestPayload) =>
        this.handleMergeWorktree(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.discardWorktree,
      async (_e, payload: ExecutionRunNodeWorktreeRequestPayload) =>
        this.handleDiscardWorktree(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.inspectAudit,
      async (_e, payload: ExecutionRunInspectAuditRequestPayload) =>
        this.handleInspectAudit(payload)
    );
  }

  private async handleCreateRun(
    payload: ExecutionRunCreateRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.createRun, ExecutionRunWithNodes>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createRun>
  > {
    return this.createExecutionRun(executionRunIpcChannels.createRun, () => ({
      run: payload.input
    }));
  }

  private async handleCreateSingleRun(
    payload: ExecutionRunCreateSingleRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.createSingleRun,
        ExecutionRunWithNodes
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createSingleRun>
  > {
    try {
      const preparedPayload = await this.prepareRunTargetPayload(payload);
      return this.createExecutionRun(
        executionRunIpcChannels.createSingleRun,
        () => buildSingleExecutionRunCommand(preparedPayload)
      );
    } catch (error) {
      return this.failure(executionRunIpcChannels.createSingleRun, error);
    }
  }

  private async handleCreateFleetRun(
    payload: ExecutionRunCreateFleetRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.createFleetRun,
        ExecutionRunWithNodes
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createFleetRun>
  > {
    try {
      const preparedPayload = await this.prepareRunTargetPayload(payload);
      return this.createExecutionRun(
        executionRunIpcChannels.createFleetRun,
        () => buildFleetExecutionRunCommand(preparedPayload)
      );
    } catch (error) {
      return this.failure(executionRunIpcChannels.createFleetRun, error);
    }
  }

  private async handleCreateFleetRunFromPlan(
    payload: ExecutionRunCreateFleetRunFromPlanRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.createFleetRunFromPlan,
        ExecutionRunWithNodes
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createFleetRunFromPlan>
  > {
    try {
      const preparedPayload = await this.prepareRunTargetPayload(payload);
      return this.createExecutionRun(
        executionRunIpcChannels.createFleetRunFromPlan,
        () => buildFleetExecutionRunCommandFromPlan(preparedPayload)
      );
    } catch (error) {
      return this.failure(executionRunIpcChannels.createFleetRunFromPlan, error);
    }
  }

  private async handleCreateNode(
    payload: ExecutionRunCreateNodeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.createNode,
        ExecutionRunNodeCommandResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createNode>
  > {
    try {
      const before = await this.deps.executionRunService.get(payload.input.executionRunId);
      const result = await this.deps.executionRunService.createNode(payload.input);
      const node = result.nodes[result.nodes.length - 1];
      if (node === undefined) {
        throw new Error("executionRunIpc: createNode returned no node.");
      }
      this.broadcastStateChanges(before, result);
      return {
        ok: true,
        channel: executionRunIpcChannels.createNode,
        data: { run: result.run, node }
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.createNode, error);
    }
  }

  private async handleGetRun(
    payload: ExecutionRunGetRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.getRun, ExecutionRunWithNodes | null>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.getRun>
  > {
    try {
      return {
        ok: true,
        channel: executionRunIpcChannels.getRun,
        data: await this.deps.executionRunService.get(payload.executionRunId)
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.getRun, error);
    }
  }

  private async handleListRuns(
    payload: ExecutionRunListRunsRequestPayload = {}
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.listRuns,
        { readonly runs: readonly ExecutionRunWithNodes["run"][] }
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.listRuns>
  > {
    try {
      const filter: ExecutionRunFilter = {
        ...(payload.kind !== undefined ? { kind: payload.kind } : {}),
        ...(payload.status !== undefined ? { status: payload.status } : {}),
        ...(payload.legacyMissionId !== undefined
          ? { legacyMissionId: payload.legacyMissionId }
          : {}),
        ...(payload.legacyFleetRunId !== undefined
          ? { legacyFleetRunId: payload.legacyFleetRunId }
          : {})
      };
      return {
        ok: true,
        channel: executionRunIpcChannels.listRuns,
        data: { runs: await this.deps.executionRunService.list(filter) }
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.listRuns, error);
    }
  }

  private async handlePreviewGitInit(
    payload: ExecutionRunPreviewGitInitRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.previewGitInit,
        ExecutionRunPreviewGitInitResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.previewGitInit>
  > {
    try {
      const initializer = this.requireGitInitializer("previewGitInit");
      const project = await this.resolveProjectById(payload.projectId);
      const suggestedGitignore =
        payload.gitignoreContent.length > 0
          ? payload.gitignoreContent
          : suggestGitignore({ stack: project.stack });
      const preview = await initializer.previewGitInit({
        projectPath: project.absolutePath,
        gitignoreContent: suggestedGitignore,
        ...(payload.maxFiles !== undefined ? { maxFiles: payload.maxFiles } : {})
      });
      return {
        ok: true,
        channel: executionRunIpcChannels.previewGitInit,
        data: {
          projectId: project.id,
          absolutePath: project.absolutePath,
          suggestedGitignore,
          filesToCommit: preview.filesToCommit,
          totalBytes: preview.totalBytes,
          truncated: preview.truncated
        }
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.previewGitInit, error);
    }
  }

  private async handleInitializeGit(
    payload: ExecutionRunInitializeGitRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.initializeGit,
        ExecutionRunInitializeGitResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.initializeGit>
  > {
    try {
      const initializer = this.requireGitInitializer("initializeGit");
      const project = await this.resolveProjectById(payload.projectId);
      const commitMessage =
        payload.commitMessage !== undefined && payload.commitMessage.length > 0
          ? payload.commitMessage
          : "Andromeda baseline (auto-init)";
      const result = await initializer.initializeAsGitRepository({
        projectPath: project.absolutePath,
        gitignoreContent: payload.gitignoreContent,
        commitMessage,
        authorName: "Andromeda",
        authorEmail: "andromeda@local"
      });
      return {
        ok: true,
        channel: executionRunIpcChannels.initializeGit,
        data: {
          projectId: project.id,
          absolutePath: project.absolutePath,
          initialCommitSha: result.initialCommitSha
        }
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.initializeGit, error);
    }
  }

  private async handleParseFleetPlan(
    payload: ExecutionRunFleetParseSpecRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.parseFleetPlan,
        ExecutionRunFleetParseSpecResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.parseFleetPlan>
  > {
    if (typeof payload.specMarkdown !== "string" || payload.specMarkdown.trim().length === 0) {
      return {
        ok: false,
        channel: executionRunIpcChannels.parseFleetPlan,
        error: "executionRun:parseFleetPlan requires non-empty specMarkdown."
      };
    }
    try {
      const lanes = parseSpec(payload.specMarkdown);
      return {
        ok: true,
        channel: executionRunIpcChannels.parseFleetPlan,
        data: { ok: true, lanesPreview: lanes.map(toFleetLanePreview) }
      };
    } catch (error) {
      const data: ExecutionRunFleetParseSpecResponsePayload =
        error instanceof SpecParseError
          ? { ok: false, error: error.message, parseErrorLine: error.line }
          : { ok: false, error: error instanceof Error ? error.message : String(error) };
      return {
        ok: true,
        channel: executionRunIpcChannels.parseFleetPlan,
        data
      };
    }
  }

  private async handleCompileFleetPlan(
    payload: ExecutionRunFleetCompileRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.compileFleetPlan,
        ExecutionRunFleetCompileResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.compileFleetPlan>
  > {
    if (typeof payload.prose !== "string" || payload.prose.trim().length === 0) {
      return {
        ok: false,
        channel: executionRunIpcChannels.compileFleetPlan,
        error: "executionRun:compileFleetPlan requires non-empty prose."
      };
    }
    try {
      const result = await this.requireFleetCompiler().compile({
        prose: payload.prose,
        ...(payload.model !== undefined ? { model: payload.model } : {})
      });
      const data: ExecutionRunFleetCompileResponsePayload = result.ok
        ? {
            ok: true,
            specMarkdown: result.specMarkdown,
            specPath: result.specPath,
            promptVersion: result.promptVersion,
            lanesPreview: result.lanes.map(toFleetLanePreview)
          }
        : {
            ok: false,
            error: result.error,
            specMarkdown: result.specMarkdown,
            promptVersion: result.promptVersion,
            ...(result.parseErrorLine !== undefined
              ? { parseErrorLine: result.parseErrorLine }
              : {})
          };
      return {
        ok: true,
        channel: executionRunIpcChannels.compileFleetPlan,
        data
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.compileFleetPlan, error);
    }
  }

  private async handleStartNode(
    payload: ExecutionRunNodeCommandRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.startNode,
        ExecutionRunNodeCommandResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.startNode>
  > {
    const driver = this.deps.executionSessionDriver;
    if (driver !== undefined) {
      let allocatedWorktreeKey: string | null = null;
      try {
        const before = await this.deps.executionRunService.get(payload.executionRunId);
        allocatedWorktreeKey = await this.ensureNodeWorktree(payload);
        const started = await driver.startNode({
          executionRunId: payload.executionRunId,
          executionNodeId: payload.executionNodeId
        });
        this.broadcastStateChanges(before, started.state);
        return {
          ok: true,
          channel: executionRunIpcChannels.startNode,
          data: { run: started.state.run, node: started.node }
        };
      } catch (error) {
        if (allocatedWorktreeKey !== null) {
          await this.releaseFailedStartWorktree(payload, allocatedWorktreeKey);
        }
        return this.failure(executionRunIpcChannels.startNode, error);
      }
    }

    return this.nodeCommand(executionRunIpcChannels.startNode, payload, () =>
      this.deps.executionRunService.startNode(payload.executionRunId, payload.executionNodeId)
    );
  }

  private async handleFollowUpNode(
    payload: ExecutionRunFollowUpNodeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.followUpNode,
        ExecutionRunNodeCommandResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.followUpNode>
  > {
    const driver = this.deps.executionSessionDriver;
    if (driver !== undefined) {
      return this.nodeCommand(executionRunIpcChannels.followUpNode, payload, () =>
        driver.followUpNode({
          executionRunId: payload.executionRunId,
          executionNodeId: payload.executionNodeId,
          prompt: payload.prompt
        })
      );
    }

    return this.nodeCommand(executionRunIpcChannels.followUpNode, payload, () =>
      this.deps.executionRunService.followUpNode(
        payload.executionRunId,
        payload.executionNodeId
      )
    );
  }

  private async handleCompleteNode(
    payload: ExecutionRunNodeCommandRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.completeNode,
        ExecutionRunNodeCommandResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.completeNode>
  > {
    const driver = this.deps.executionSessionDriver;
    if (driver !== undefined) {
      return this.nodeCommand(executionRunIpcChannels.completeNode, payload, () =>
        driver.completeNode({
          executionRunId: payload.executionRunId,
          executionNodeId: payload.executionNodeId
        })
      );
    }

    return this.nodeCommand(executionRunIpcChannels.completeNode, payload, () =>
      this.deps.executionRunService.completeNode(payload.executionRunId, payload.executionNodeId)
    );
  }

  private async handleAbortNode(
    payload: ExecutionRunNodeCommandRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.abortNode,
        ExecutionRunNodeCommandResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.abortNode>
  > {
    const driver = this.deps.executionSessionDriver;
    if (driver !== undefined) {
      return this.nodeCommand(executionRunIpcChannels.abortNode, payload, () =>
        driver.abortNode({
          executionRunId: payload.executionRunId,
          executionNodeId: payload.executionNodeId
        })
      );
    }

    return this.nodeCommand(executionRunIpcChannels.abortNode, payload, () =>
      this.deps.executionRunService.abortNode(payload.executionRunId, payload.executionNodeId)
    );
  }

  private async handleAbortRun(
    payload: ExecutionRunAbortRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.abortRun,
        ExecutionRunAbortRunResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.abortRun>
  > {
    try {
      const before = await this.deps.executionRunService.get(payload.executionRunId);
      const driver = this.deps.executionSessionDriver;
      const result =
        driver === undefined
          ? await this.deps.executionRunService.abortRun(payload.executionRunId)
          : await driver.abortRun({ executionRunId: payload.executionRunId });
      const beforeActiveIds = new Set(
        (before?.nodes ?? [])
          .filter((node) => node.status !== "aborted" && node.status !== "cancelled")
          .map((node) => node.id)
      );
      const response = {
        ok: true,
        channel: executionRunIpcChannels.abortRun,
        data: {
          run: result.run,
          abortedNodeIds: result.nodes
            .filter((node) => beforeActiveIds.has(node.id))
            .filter((node) => node.status === "aborted" || node.status === "cancelled")
            .map((node) => node.id)
        }
      } satisfies ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.abortRun,
        ExecutionRunAbortRunResponsePayload
      >;
      this.broadcastStateChanges(before, result);
      await this.recordExecutionAudit(result.run, "executionRun.aborted", {
        executionRunId: result.run.id,
        abortedNodeIds: response.data.abortedNodeIds
      });
      return response;
    } catch (error) {
      return this.failure(executionRunIpcChannels.abortRun, error);
    }
  }

  private async handleRevealWorktree(
    payload: ExecutionRunNodeWorktreeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.revealWorktree,
        ExecutionRunRevealWorktreeResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.revealWorktree>
  > {
    try {
      const { node } = await this.requireRunWithNode(payload);
      if (node.worktreePath === null) {
        throw new Error(
          `ExecutionRun node "${payload.executionNodeId}" has no worktree allocated yet.`
        );
      }
      const failureMessage = await shell.openPath(node.worktreePath);
      if (failureMessage.length > 0) {
        throw new Error(`shell.openPath failed: ${failureMessage}`);
      }
      return {
        ok: true,
        channel: executionRunIpcChannels.revealWorktree,
        data: {
          executionRunId: payload.executionRunId,
          executionNodeId: payload.executionNodeId,
          revealedPath: node.worktreePath
        }
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.revealWorktree, error);
    }
  }

  private async handleSummarizeWorktreeDiff(
    payload: ExecutionRunNodeWorktreeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.summarizeWorktreeDiff,
        ExecutionRunSummarizeWorktreeDiffResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.summarizeWorktreeDiff>
  > {
    try {
      const merger = this.requireWorktreeMerger();
      const { node } = await this.requireRunWithNode(payload);
      const worktreeKey = worktreeIdentityForNode(node);
      const summary = await merger.summarizeDiff(worktreeKey);
      return {
        ok: true,
        channel: executionRunIpcChannels.summarizeWorktreeDiff,
        data: {
          executionRunId: payload.executionRunId,
          executionNodeId: payload.executionNodeId,
          worktreeKey,
          ...(node.legacyMissionId !== undefined ? { legacyMissionId: node.legacyMissionId } : {}),
          projectRepoPath: summary.projectRepoPath,
          projectBranch: summary.projectBranch,
          missionBranch: summary.missionBranch,
          baseCommitSha: summary.baseCommitSha,
          headCommitSha: summary.headCommitSha,
          insertions: summary.insertions,
          deletions: summary.deletions,
          changedFiles: summary.changedFiles,
          pendingWorktreeFiles: summary.pendingWorktreeFiles,
          projectHasUncommittedChanges: summary.projectHasUncommittedChanges,
          worktreeHasUncommittedChanges: summary.worktreeHasUncommittedChanges
        }
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.summarizeWorktreeDiff, error);
    }
  }

  private async handleMergeWorktree(
    payload: ExecutionRunNodeWorktreeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.mergeWorktree,
        ExecutionRunMergeWorktreeResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.mergeWorktree>
  > {
    try {
      const merger = this.requireWorktreeMerger();
      const before = await this.requireRunWithNode(payload);
      const worktreeKey = worktreeIdentityForNode(before.node);
      const result = await merger.mergeIntoProject(worktreeKey);
      const state = await this.deps.executionRunService.completeNode(
        payload.executionRunId,
        payload.executionNodeId
      );
      this.broadcastStateChanges(before.state, state);
      await this.recordExecutionAudit(state.run, "executionRun.worktree.merged", {
        executionRunId: state.run.id,
        executionNodeId: payload.executionNodeId,
        worktreeKey,
        ...(before.node.legacyMissionId !== undefined
          ? { legacyMissionId: before.node.legacyMissionId }
          : {}),
        projectBranch: result.projectBranch,
        missionBranch: result.missionBranch,
        mergedCommitSha: result.mergedCommitSha
      }, state.nodes.find((node) => node.id === payload.executionNodeId));
      return {
        ok: true,
        channel: executionRunIpcChannels.mergeWorktree,
        data: {
          executionRunId: payload.executionRunId,
          executionNodeId: payload.executionNodeId,
          worktreeKey,
          ...(before.node.legacyMissionId !== undefined
            ? { legacyMissionId: before.node.legacyMissionId }
            : {}),
          projectRepoPath: result.projectRepoPath,
          projectBranch: result.projectBranch,
          missionBranch: result.missionBranch,
          mergedCommitSha: result.mergedCommitSha,
          removedWorktree: result.removedWorktree
        }
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.mergeWorktree, error);
    }
  }

  private async handleDiscardWorktree(
    payload: ExecutionRunNodeWorktreeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.discardWorktree,
        ExecutionRunDiscardWorktreeResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.discardWorktree>
  > {
    try {
      const merger = this.requireWorktreeMerger();
      const before = await this.requireRunWithNode(payload);
      const worktreeKey = worktreeIdentityForNode(before.node);
      const result = await merger.discard(worktreeKey);
      const state = await this.deps.executionRunService.abortNode(
        payload.executionRunId,
        payload.executionNodeId
      );
      this.broadcastStateChanges(before.state, state);
      await this.recordExecutionAudit(state.run, "executionRun.worktree.discarded", {
        executionRunId: state.run.id,
        executionNodeId: payload.executionNodeId,
        worktreeKey,
        ...(before.node.legacyMissionId !== undefined
          ? { legacyMissionId: before.node.legacyMissionId }
          : {}),
        missionBranch: result.missionBranch,
        removedBranch: result.removedBranch
      }, state.nodes.find((node) => node.id === payload.executionNodeId));
      return {
        ok: true,
        channel: executionRunIpcChannels.discardWorktree,
        data: {
          executionRunId: payload.executionRunId,
          executionNodeId: payload.executionNodeId,
          worktreeKey,
          ...(before.node.legacyMissionId !== undefined
            ? { legacyMissionId: before.node.legacyMissionId }
            : {}),
          projectRepoPath: result.projectRepoPath,
          missionBranch: result.missionBranch,
          removedWorktree: result.removedWorktree,
          removedBranch: result.removedBranch
        }
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.discardWorktree, error);
    }
  }

  private async handleInspectAudit(
    payload: ExecutionRunInspectAuditRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.inspectAudit,
        ExecutionRunInspectAuditResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.inspectAudit>
  > {
    try {
      const legacyFilters = await this.resolveAuditLegacyFilters(payload);
      const entries: MissionAuditEntry[] = [];
      for await (const entry of this.deps.auditLog.query({
        ...(payload.sinceIso !== undefined ? { since: payload.sinceIso } : {})
      })) {
        if (!this.matchesInspectAuditFilter(entry, payload, legacyFilters)) continue;
        entries.push(entry);
        if (payload.limit !== undefined && entries.length >= payload.limit) {
          break;
        }
      }
      return {
        ok: true,
        channel: executionRunIpcChannels.inspectAudit,
        data: { entries }
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.inspectAudit, error);
    }
  }

  private async nodeCommand<TChannel extends ExecutionRunIpcChannel>(
    channel: TChannel,
    payload: ExecutionRunNodeCommandRequestPayload,
    fn: () => Promise<ExecutionRunWithNodes>
  ): Promise<
    | ExecutionRunIpcSuccess<TChannel, ExecutionRunNodeCommandResponsePayload>
    | ExecutionRunIpcFailure<TChannel>
  > {
    try {
      const before = await this.deps.executionRunService.get(payload.executionRunId);
      const result = await fn();
      const node = result.nodes.find((entry) => entry.id === payload.executionNodeId);
      if (node === undefined) {
        throw new Error(`executionRunIpc: node "${payload.executionNodeId}" missing after command.`);
      }
      this.broadcastStateChanges(before, result);
      if (channel === executionRunIpcChannels.abortNode) {
        await this.recordExecutionAudit(result.run, "executionRun.node.aborted", {
          executionRunId: result.run.id,
          executionNodeId: node.id,
          nodeStatus: node.status
        }, node);
      }
      return {
        ok: true,
        channel,
        data: { run: result.run, node }
      };
    } catch (error) {
      return this.failure(channel, error);
    }
  }

  private async prepareRunTargetPayload<
    TPayload extends { readonly target: FleetTarget; readonly targetStarId?: string }
  >(payload: TPayload): Promise<TPayload> {
    if (payload.target.kind !== "newProject") {
      return payload;
    }
    const project = await this.provisionNewProject(payload.target);
    return {
      ...payload,
      target: { kind: "project", starId: project.id },
      targetStarId: project.id
    } as TPayload;
  }

  private async provisionNewProject(
    target: Extract<FleetTarget, { readonly kind: "newProject" }>
  ): Promise<ProjectCatalogEntry> {
    const dependencies = this.requireNewProjectProvisioningDependencies();
    const name = normalizeNewProjectName(target.name);
    const parentPath = normalizeNewProjectParentPath(target.repoLocation);
    const projectPath = resolveNewProjectDirectory(parentPath, name);

    await mkdir(projectPath, { recursive: false });

    const scannedEntry = await this.scanProjectAtPath(
      dependencies.projectScanner,
      parentPath,
      projectPath
    );
    await this.persistSelectedCatalogEntry(dependencies.catalogRepository, scannedEntry);

    const gitignoreContent = suggestGitignore({ stack: scannedEntry.stack });
    await dependencies.gitInitializer.initializeAsGitRepository({
      projectPath,
      gitignoreContent,
      commitMessage: "Andromeda baseline (auto-init)",
      authorName: "Andromeda",
      authorEmail: "andromeda@local"
    });

    const refreshedEntry = await this.scanProjectAtPath(
      dependencies.projectScanner,
      parentPath,
      projectPath
    );
    await this.persistSelectedCatalogEntry(dependencies.catalogRepository, refreshedEntry);
    return { ...refreshedEntry, lifecycle: "selected" };
  }

  private requireNewProjectProvisioningDependencies(): {
    readonly catalogRepository: CatalogRepository;
    readonly projectScanner: ProjectScanner;
    readonly gitInitializer: GitInitializer;
  } {
    if (this.deps.catalogRepository === undefined) {
      throw new Error(
        "executionRunIpc: catalogRepository is required to create a new project target."
      );
    }
    if (this.deps.projectScanner === undefined) {
      throw new Error(
        "executionRunIpc: projectScanner is required to create a new project target."
      );
    }
    const gitInitializer = this.resolveGitInitializer();
    if (gitInitializer === null) {
      throw new Error(
        "executionRunIpc: GitInitializer is required to create and initialize a new project target."
      );
    }
    return {
      catalogRepository: this.deps.catalogRepository,
      projectScanner: this.deps.projectScanner,
      gitInitializer
    };
  }

  private async scanProjectAtPath(
    projectScanner: ProjectScanner,
    parentPath: string,
    projectPath: string
  ): Promise<ProjectCatalogEntry> {
    const entries = await projectScanner.scan(parentPath);
    const normalizedProjectPath = normalizePathForComparison(projectPath);
    const entry = entries.find(
      (candidate) => normalizePathForComparison(candidate.absolutePath) === normalizedProjectPath
    );
    if (entry === undefined) {
      throw new Error(
        `executionRunIpc: scanner did not return a catalog entry for new project "${projectPath}".`
      );
    }
    return entry;
  }

  private async persistSelectedCatalogEntry(
    catalogRepository: CatalogRepository,
    entry: ProjectCatalogEntry
  ): Promise<void> {
    await catalogRepository.upsert({ ...entry, lifecycle: "selected" });
    await catalogRepository.setLifecycle(entry.id, "selected");
    await this.deps.persistDatabase?.();
  }

  private resolveGitInitializer(): GitInitializer | null {
    if (this.deps.gitInitializer !== undefined) {
      return this.deps.gitInitializer;
    }
    const wm = this.deps.worktreeManager as unknown as Partial<GitInitializer>;
    if (
      typeof wm.previewGitInit === "function" &&
      typeof wm.initializeAsGitRepository === "function"
    ) {
      return wm as GitInitializer;
    }
    return null;
  }

  private requireGitInitializer(commandName: string): GitInitializer {
    const initializer = this.resolveGitInitializer();
    if (initializer === null) {
      throw new Error(
        `executionRunIpc.${commandName}: no GitInitializer available for ExecutionRun git setup.`
      );
    }
    return initializer;
  }

  private requireFleetCompiler(): Pick<FleetCompiler, "compile"> {
    if (this.deps.fleetCompiler === undefined) {
      throw new Error("executionRunIpc: no FleetCompiler available for ExecutionRun fleet planning.");
    }
    return this.deps.fleetCompiler;
  }

  private async resolveProjectById(projectId: string): Promise<ProjectCatalogEntry> {
    if (this.deps.catalogRepository === undefined) {
      throw new Error("executionRunIpc: catalogRepository is required to resolve a project.");
    }
    const project = await this.deps.catalogRepository.getById(projectId);
    if (project === null) {
      throw new Error(`executionRunIpc: project "${projectId}" was not found.`);
    }
    return project;
  }

  private async createExecutionRun<TChannel extends ExecutionRunCreateChannel>(
    channel: TChannel,
    buildCommand: () => CreateExecutionRunCommand
  ): Promise<
    | ExecutionRunIpcSuccess<TChannel, ExecutionRunWithNodes>
    | ExecutionRunIpcFailure<TChannel>
  > {
    try {
      const result = await this.deps.executionRunService.create(buildCommand());
      this.broadcastStateChanges(null, result);
      await this.recordExecutionAudit(result.run, "executionRun.created", {
        executionRunId: result.run.id,
        executionRunKind: result.run.kind,
        title: result.run.title,
        nodeIds: result.nodes.map((node) => node.id)
      });
      return {
        ok: true,
        channel,
        data: result
      };
    } catch (error) {
      return this.failure(channel, error);
    }
  }

  private async requireRunWithNode(payload: ExecutionRunNodeCommandRequestPayload): Promise<{
    readonly state: ExecutionRunWithNodes;
    readonly node: ExecutionRunNode;
  }> {
    const state = await this.deps.executionRunService.get(payload.executionRunId);
    if (state === null) {
      throw new Error(`executionRunIpc: no run with id "${payload.executionRunId}".`);
    }
    const node = state.nodes.find((entry) => entry.id === payload.executionNodeId);
    if (node === undefined) {
      throw new Error(
        `executionRunIpc: no node "${payload.executionNodeId}" in run "${payload.executionRunId}".`
      );
    }
    return { state, node };
  }

  private requireWorktreeMerger(): WorktreeMerger {
    if (this.deps.worktreeMerger === undefined) {
      throw new Error(
        "executionRunIpc: no WorktreeMerger available for ExecutionRun worktree command."
      );
    }
    return this.deps.worktreeMerger;
  }

  private requireWorktreeManager(): WorktreeManager {
    if (this.deps.worktreeManager === undefined) {
      throw new Error(
        "executionRunIpc: no WorktreeManager available for ExecutionRun node start."
      );
    }
    return this.deps.worktreeManager;
  }

  private async ensureNodeWorktree(
    payload: ExecutionRunNodeCommandRequestPayload
  ): Promise<string | null> {
    const { state, node } = await this.requireRunWithNode(payload);
    if (node.worktreePath !== null) {
      return null;
    }
    const worktreeKey = worktreeIdentityForNode(node);
    const allocation = await this.requireWorktreeManager().allocate(worktreeKey);
    const updated = await this.deps.executionRunService.setNodeWorktreePath(
      payload.executionRunId,
      payload.executionNodeId,
      allocation.path
    );
    await this.recordExecutionAudit(
      updated.run,
      "executionRun.worktree.allocated",
      {
        executionRunId: updated.run.id,
        executionNodeId: payload.executionNodeId,
        worktreeKey,
        worktreePath: allocation.path,
        branch: allocation.branch
      },
      updated.nodes.find((entry) => entry.id === payload.executionNodeId)
    );
    this.broadcastStateChanges(state, updated);
    return worktreeKey;
  }

  private async releaseFailedStartWorktree(
    payload: ExecutionRunNodeCommandRequestPayload,
    worktreeKey: string
  ): Promise<void> {
    try {
      await this.deps.worktreeManager?.release(worktreeKey);
      await this.deps.executionRunService.setNodeWorktreePath(
        payload.executionRunId,
        payload.executionNodeId,
        null
      );
    } catch (releaseError) {
      console.error("executionRunIpc: failed to release worktree after start failure", releaseError);
    }
  }

  private async recordExecutionAudit(
    run: ExecutionRun,
    actionKind: string,
    payload: Record<string, unknown>,
    node?: ExecutionRunNode
  ): Promise<void> {
    const idFactory = this.deps.idFactory ?? defaultIdFactory;
    const now = this.deps.now ?? defaultNow;
    const entry: MissionAuditEntry = {
      id: idFactory(),
      kind: "telemetry",
      occurredAt: now(),
      projectId: resolveAuditProjectId(run),
      missionId: node?.legacyMissionId ?? run.legacyMissionId ?? null,
      workerId: null,
      correlation: {
        traceId: idFactory(),
        executionRunId: run.id,
        ...(node !== undefined ? { executionNodeId: node.id } : {}),
        ...(run.legacyFleetRunId !== undefined ? { fleetRunId: run.legacyFleetRunId } : {}),
        ...(node?.laneId !== null && node?.laneId !== undefined ? { laneId: node.laneId } : {}),
        ...(node?.waveIndex !== null && node?.waveIndex !== undefined
          ? { waveIndex: node.waveIndex }
          : {}),
        actionKind
      },
      payload,
      actor: { kind: "system", id: null },
      actionKind
    };
    try {
      await this.deps.auditLog.append(entry);
    } catch (error) {
      console.error("executionRunIpc: audit append failed", error);
    }
  }

  private async resolveAuditLegacyFilters(
    payload: ExecutionRunInspectAuditRequestPayload
  ): Promise<AuditLegacyFilters> {
    const legacyMissionIds = new Set<string>();
    const legacyFleetRunIds = new Set<string>();
    if (payload.legacyMissionId !== undefined) legacyMissionIds.add(payload.legacyMissionId);
    if (payload.legacyFleetRunId !== undefined) legacyFleetRunIds.add(payload.legacyFleetRunId);

    const state = await this.deps.executionRunService.get(payload.executionRunId);
    if (state === null) {
      return { legacyMissionIds, legacyFleetRunIds };
    }

    if (payload.executionNodeId === undefined) {
      if (state.run.legacyMissionId !== undefined) {
        legacyMissionIds.add(state.run.legacyMissionId);
      }
      if (state.run.legacyFleetRunId !== undefined) {
        legacyFleetRunIds.add(state.run.legacyFleetRunId);
      }
      for (const node of state.nodes) {
        if (node.legacyMissionId !== undefined) legacyMissionIds.add(node.legacyMissionId);
      }
      return { legacyMissionIds, legacyFleetRunIds };
    }

    const node = state.nodes.find((entry) => entry.id === payload.executionNodeId);
    if (node?.legacyMissionId !== undefined) {
      legacyMissionIds.add(node.legacyMissionId);
    }
    return { legacyMissionIds, legacyFleetRunIds };
  }

  private matchesInspectAuditFilter(
    entry: MissionAuditEntry,
    payload: ExecutionRunInspectAuditRequestPayload,
    legacyFilters: AuditLegacyFilters
  ): boolean {
    const matchesExecutionRun = entry.correlation?.executionRunId === payload.executionRunId;
    const matchesLegacyMission =
      entry.missionId !== null && legacyFilters.legacyMissionIds.has(entry.missionId);
    const matchesLegacyFleet =
      entry.correlation?.fleetRunId !== undefined &&
      legacyFilters.legacyFleetRunIds.has(entry.correlation.fleetRunId);

    if (!matchesExecutionRun && !matchesLegacyMission && !matchesLegacyFleet) {
      return false;
    }

    if (payload.executionNodeId === undefined) {
      return true;
    }

    if (entry.correlation?.executionNodeId === payload.executionNodeId) {
      return true;
    }

    return matchesLegacyMission;
  }

  private failure<TChannel extends ExecutionRunIpcChannel>(
    channel: TChannel,
    error: unknown
  ): ExecutionRunIpcFailure<TChannel> {
    return {
      ok: false,
      channel,
      error: error instanceof Error ? error.message : String(error)
    };
  }

  private broadcastStateChanges(
    before: ExecutionRunWithNodes | null,
    after: ExecutionRunWithNodes
  ): void {
    if (before === null || this.didRunChange(before.run, after.run)) {
      this.broadcastEvent({
        type: "run.changed",
        executionRunId: after.run.id,
        run: after.run,
        ...(before !== null ? { previousStatus: before.run.status } : {})
      });
    }

    const beforeNodes = new Map((before?.nodes ?? []).map((node) => [node.id, node]));
    for (const node of after.nodes) {
      const previous = beforeNodes.get(node.id);
      if (previous !== undefined && !this.didNodeChange(previous, node)) {
        continue;
      }
      this.broadcastEvent({
        type: "node.changed",
        executionRunId: after.run.id,
        executionNodeId: node.id,
        run: after.run,
        node,
        ...(previous !== undefined ? { previousStatus: previous.status } : {})
      });
    }
  }

  private didRunChange(before: ExecutionRun, after: ExecutionRun): boolean {
    return (
      before.status !== after.status ||
      before.updatedAt !== after.updatedAt ||
      before.finishedAt !== after.finishedAt
    );
  }

  private didNodeChange(before: ExecutionRunNode, after: ExecutionRunNode): boolean {
    return (
      before.status !== after.status ||
      before.updatedAt !== after.updatedAt ||
      before.finishedAt !== after.finishedAt ||
      before.worktreePath !== after.worktreePath
    );
  }

  private broadcastEvent(payload: ExecutionRunEventPayload): void {
    try {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(EXECUTION_RUN_EVENT_CHANNEL, payload);
      }
    } catch (error) {
      console.error("executionRunIpc: event broadcast failed", error);
    }
  }
}

function defaultIdFactory(): string {
  return randomUUID();
}

function defaultNow(): string {
  return new Date().toISOString();
}

function normalizeNewProjectName(rawName: string): string {
  const name = rawName.trim();
  if (name.length === 0) {
    throw new Error("executionRunIpc: new project name cannot be empty.");
  }
  if (name === "." || name === "..") {
    throw new Error(`executionRunIpc: "${name}" is not a valid new project name.`);
  }
  if (/[<>:"/\\|?*\u0000-\u001F]/u.test(name)) {
    throw new Error(
      "executionRunIpc: new project name cannot contain path separators or reserved filename characters."
    );
  }
  const reservedDeviceNames = new Set([
    "con",
    "prn",
    "aux",
    "nul",
    "com1",
    "com2",
    "com3",
    "com4",
    "com5",
    "com6",
    "com7",
    "com8",
    "com9",
    "lpt1",
    "lpt2",
    "lpt3",
    "lpt4",
    "lpt5",
    "lpt6",
    "lpt7",
    "lpt8",
    "lpt9"
  ]);
  if (reservedDeviceNames.has(name.toLowerCase())) {
    throw new Error(`executionRunIpc: "${name}" is a reserved device name.`);
  }
  return name;
}

function normalizeNewProjectParentPath(rawRepoLocation: string): string {
  const repoLocation = rawRepoLocation.trim();
  if (repoLocation.length === 0) {
    throw new Error("executionRunIpc: new project location cannot be empty.");
  }
  return path.resolve(repoLocation);
}

function resolveNewProjectDirectory(parentPath: string, name: string): string {
  const projectPath = path.resolve(parentPath, name);
  const relative = path.relative(parentPath, projectPath);
  if (relative.length === 0 || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(
      `executionRunIpc: new project path "${projectPath}" must stay under "${parentPath}".`
    );
  }
  return projectPath;
}

function normalizePathForComparison(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function resolveAuditProjectId(run: ExecutionRun): string | null {
  return run.target.kind === "project" ? run.target.starId : null;
}

function worktreeIdentityForNode(node: ExecutionRunNode): string {
  if (node.legacyMissionId !== undefined) {
    return node.legacyMissionId;
  }
  return executionRunNodeWorktreeKey(node.executionRunId, node.id);
}

function toFleetLanePreview(lane: {
  readonly id: string;
  readonly title: string;
  readonly dependsOn: readonly string[];
  readonly softDeps: readonly string[];
  readonly ownedPaths: readonly string[];
  readonly agentBrief: string;
  readonly rawScope: string;
  readonly sourceLine: number;
  readonly modelSelection?: ExecutionRunFleetCompileLanePreview["modelSelection"];
}): ExecutionRunFleetCompileLanePreview {
  return {
    id: lane.id,
    title: lane.title,
    dependsOn: lane.dependsOn,
    softDeps: lane.softDeps,
    ownedPaths: lane.ownedPaths,
    agentBrief: lane.agentBrief,
    rawScope: lane.rawScope,
    sourceLine: lane.sourceLine,
    ...(lane.modelSelection !== undefined ? { modelSelection: lane.modelSelection } : {})
  };
}
