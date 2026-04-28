import { contextBridge, ipcRenderer } from "electron";

import {
  catalogIpcChannels,
  type CatalogActionRequestPayload,
  type CatalogIpcFailure,
  type CatalogIpcSuccess,
  type CatalogActionResponsePayload,
  type CatalogListRequestPayload,
  type CatalogListResponsePayload,
  type CatalogPreloadApi,
  type CatalogRefreshRequestPayload,
  type CatalogRefreshResponsePayload,
  type CatalogSetLifecycleRequestPayload,
  type CatalogSetLifecycleResponsePayload
} from "@andromeda/shared/ipc/catalogChannels";
import { andromedaIpcChannels } from "@andromeda/shared/ipc/channels";
import {
  EXECUTION_RUN_EVENT_CHANNEL,
  executionRunIpcChannels,
  type ExecutionRunEventPayload,
  type ExecutionRunPreloadApi
} from "@andromeda/shared/ipc/executionRunChannels";
import {
  FLEET_EVENT_CHANNEL,
  fleetIpcChannels,
  type FleetAbortLaneRequestPayload,
  type FleetAbortRunRequestPayload,
  type FleetCompileRequestPayload,
  type FleetCompileResponsePayload,
  type FleetParseSpecRequestPayload,
  type FleetParseSpecResponsePayload,
  type FleetEventPayload,
  type FleetGetRequestPayload,
  type FleetIpcFailure,
  type FleetIpcSuccess,
  type FleetPreloadApi,
  type FleetStartRequestPayload,
  type FleetGetResponsePayload,
  type FleetListResponsePayload,
  type FleetStartResponsePayload,
  type FleetAbortLaneResponsePayload,
  type FleetAbortRunResponsePayload
} from "@andromeda/shared/ipc/fleetChannels";
import {
  missionIpcChannels,
  type MissionCreateRequestPayload,
  type MissionCreateResponsePayload,
  type MissionInitializeGitRequestPayload,
  type MissionInitializeGitResponsePayload,
  type MissionIpcFailure,
  type MissionIpcSuccess,
  type MissionListRequestPayload,
  type MissionListResponsePayload,
  type MissionPreloadApi,
  type MissionPreviewGitInitRequestPayload,
  type MissionPreviewGitInitResponsePayload,
  type MissionRevealWorktreeRequestPayload,
  type MissionRevealWorktreeResponsePayload,
  type MissionSummarizeWorktreeDiffRequestPayload,
  type MissionSummarizeWorktreeDiffResponsePayload,
  type MissionMergeWorktreeRequestPayload,
  type MissionMergeWorktreeResponsePayload,
  type MissionDiscardWorktreeRequestPayload,
  type MissionDiscardWorktreeResponsePayload,
  type MissionFollowUpRequestPayload,
  type MissionFollowUpResponsePayload,
  type MissionCompleteRequestPayload,
  type MissionCompleteResponsePayload,
  type MissionQueryAuditRequestPayload,
  type MissionQueryAuditResponsePayload,
  type MissionStartRequestPayload,
  type MissionStartResponsePayload,
  type MissionStopRequestPayload,
  type MissionStopResponsePayload,
  type MissionTransitionRequestPayload,
  type MissionTransitionResponsePayload
} from "@andromeda/shared/ipc/missionChannels";
import type { AndromedaPreloadApi } from "@andromeda/shared/ipc/preloadApi";
import {
  usageIpcChannels,
  type UsageBudgetsRequestPayload,
  type UsageBudgetsResponsePayload,
  type UsageIpcFailure,
  type UsageIpcSuccess,
  type UsagePreloadApi,
  type UsageQueryRequestPayload,
  type UsageQueryResponsePayload,
  type UsageRollupRequestPayload,
  type UsageRollupResponsePayload
} from "@andromeda/shared/ipc/usageChannels";
import type { AppEnvironment } from "@andromeda/shared/platform/appEnvironment";

const catalogApi: CatalogPreloadApi = {
  refresh: (payload: CatalogRefreshRequestPayload) =>
    ipcRenderer.invoke(catalogIpcChannels.refresh, payload) as Promise<
      | CatalogIpcSuccess<typeof catalogIpcChannels.refresh, CatalogRefreshResponsePayload>
      | CatalogIpcFailure<typeof catalogIpcChannels.refresh>
    >,
  list: (payload?: CatalogListRequestPayload) =>
    ipcRenderer.invoke(catalogIpcChannels.list, payload) as Promise<
      | CatalogIpcSuccess<typeof catalogIpcChannels.list, CatalogListResponsePayload>
      | CatalogIpcFailure<typeof catalogIpcChannels.list>
    >,
  action: (payload: CatalogActionRequestPayload) =>
    ipcRenderer.invoke(catalogIpcChannels.action, payload) as Promise<
      | CatalogIpcSuccess<typeof catalogIpcChannels.action, CatalogActionResponsePayload>
      | CatalogIpcFailure<typeof catalogIpcChannels.action>
    >,
  setLifecycle: (payload: CatalogSetLifecycleRequestPayload) =>
    ipcRenderer.invoke(catalogIpcChannels.setLifecycle, payload) as Promise<
      | CatalogIpcSuccess<typeof catalogIpcChannels.setLifecycle, CatalogSetLifecycleResponsePayload>
      | CatalogIpcFailure<typeof catalogIpcChannels.setLifecycle>
    >
};

const missionApi: MissionPreloadApi = {
  create: (payload: MissionCreateRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.create, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.create, MissionCreateResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.create>
    >,
  start: (payload: MissionStartRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.start, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.start, MissionStartResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.start>
    >,
  stop: (payload: MissionStopRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.stop, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.stop, MissionStopResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.stop>
    >,
  list: (payload?: MissionListRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.list, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.list, MissionListResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.list>
    >,
  transition: (payload: MissionTransitionRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.transition, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.transition, MissionTransitionResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.transition>
    >,
  previewGitInit: (payload: MissionPreviewGitInitRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.previewGitInit, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.previewGitInit, MissionPreviewGitInitResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.previewGitInit>
    >,
  initializeGit: (payload: MissionInitializeGitRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.initializeGit, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.initializeGit, MissionInitializeGitResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.initializeGit>
    >,
  revealWorktree: (payload: MissionRevealWorktreeRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.revealWorktree, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.revealWorktree, MissionRevealWorktreeResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.revealWorktree>
    >,
  summarizeWorktreeDiff: (payload: MissionSummarizeWorktreeDiffRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.summarizeWorktreeDiff, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.summarizeWorktreeDiff, MissionSummarizeWorktreeDiffResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.summarizeWorktreeDiff>
    >,
  mergeWorktree: (payload: MissionMergeWorktreeRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.mergeWorktree, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.mergeWorktree, MissionMergeWorktreeResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.mergeWorktree>
    >,
  discardWorktree: (payload: MissionDiscardWorktreeRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.discardWorktree, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.discardWorktree, MissionDiscardWorktreeResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.discardWorktree>
    >,
  followUp: (payload: MissionFollowUpRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.followUp, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.followUp, MissionFollowUpResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.followUp>
    >,
  complete: (payload: MissionCompleteRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.complete, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.complete, MissionCompleteResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.complete>
    >,
  queryAudit: (payload: MissionQueryAuditRequestPayload) =>
    ipcRenderer.invoke(missionIpcChannels.queryAudit, payload) as Promise<
      | MissionIpcSuccess<typeof missionIpcChannels.queryAudit, MissionQueryAuditResponsePayload>
      | MissionIpcFailure<typeof missionIpcChannels.queryAudit>
    >
  // TODO(phase 7): wire `runtimes` query + `onEvent` push subscription once
  // those channel constants and payload types are added to
  // @andromeda/shared/ipc/missionChannels.
};

const usageApi: UsagePreloadApi = {
  query: (payload: UsageQueryRequestPayload) =>
    ipcRenderer.invoke(usageIpcChannels.query, payload) as Promise<
      | UsageIpcSuccess<typeof usageIpcChannels.query, UsageQueryResponsePayload>
      | UsageIpcFailure<typeof usageIpcChannels.query>
    >,
  rollup: (payload: UsageRollupRequestPayload) =>
    ipcRenderer.invoke(usageIpcChannels.rollup, payload) as Promise<
      | UsageIpcSuccess<typeof usageIpcChannels.rollup, UsageRollupResponsePayload>
      | UsageIpcFailure<typeof usageIpcChannels.rollup>
    >,
  budgets: (payload: UsageBudgetsRequestPayload) =>
    ipcRenderer.invoke(usageIpcChannels.budgets, payload) as Promise<
      | UsageIpcSuccess<typeof usageIpcChannels.budgets, UsageBudgetsResponsePayload>
      | UsageIpcFailure<typeof usageIpcChannels.budgets>
    >
};

const fleetApi: FleetPreloadApi = {
  start: (payload: FleetStartRequestPayload) =>
    ipcRenderer.invoke(fleetIpcChannels.start, payload) as Promise<
      | FleetIpcSuccess<typeof fleetIpcChannels.start, FleetStartResponsePayload>
      | FleetIpcFailure<typeof fleetIpcChannels.start>
    >,
  list: () =>
    ipcRenderer.invoke(fleetIpcChannels.list) as Promise<
      | FleetIpcSuccess<typeof fleetIpcChannels.list, FleetListResponsePayload>
      | FleetIpcFailure<typeof fleetIpcChannels.list>
    >,
  get: (payload: FleetGetRequestPayload) =>
    ipcRenderer.invoke(fleetIpcChannels.get, payload) as Promise<
      | FleetIpcSuccess<typeof fleetIpcChannels.get, FleetGetResponsePayload>
      | FleetIpcFailure<typeof fleetIpcChannels.get>
    >,
  abortLane: (payload: FleetAbortLaneRequestPayload) =>
    ipcRenderer.invoke(fleetIpcChannels.abortLane, payload) as Promise<
      | FleetIpcSuccess<typeof fleetIpcChannels.abortLane, FleetAbortLaneResponsePayload>
      | FleetIpcFailure<typeof fleetIpcChannels.abortLane>
    >,
  abortRun: (payload: FleetAbortRunRequestPayload) =>
    ipcRenderer.invoke(fleetIpcChannels.abortRun, payload) as Promise<
      | FleetIpcSuccess<typeof fleetIpcChannels.abortRun, FleetAbortRunResponsePayload>
      | FleetIpcFailure<typeof fleetIpcChannels.abortRun>
    >,
  compile: (payload: FleetCompileRequestPayload) =>
    ipcRenderer.invoke(fleetIpcChannels.compile, payload) as Promise<
      | FleetIpcSuccess<typeof fleetIpcChannels.compile, FleetCompileResponsePayload>
      | FleetIpcFailure<typeof fleetIpcChannels.compile>
    >,
  parseSpec: (payload: FleetParseSpecRequestPayload) =>
    ipcRenderer.invoke(fleetIpcChannels.parseSpec, payload) as Promise<
      | FleetIpcSuccess<typeof fleetIpcChannels.parseSpec, FleetParseSpecResponsePayload>
      | FleetIpcFailure<typeof fleetIpcChannels.parseSpec>
    >,
  onEvent: (listener: (payload: FleetEventPayload) => void) => {
    const wrapped = (_event: unknown, payload: FleetEventPayload): void => listener(payload);
    ipcRenderer.on(FLEET_EVENT_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(FLEET_EVENT_CHANNEL, wrapped);
    };
  }
};

const executionRunApi: ExecutionRunPreloadApi = {
  createRun: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.createRun, payload) as ReturnType<
      ExecutionRunPreloadApi["createRun"]
    >,
  createSingleRun: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.createSingleRun, payload) as ReturnType<
      ExecutionRunPreloadApi["createSingleRun"]
    >,
  createFleetRun: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.createFleetRun, payload) as ReturnType<
      ExecutionRunPreloadApi["createFleetRun"]
    >,
  createFleetRunFromPlan: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.createFleetRunFromPlan, payload) as ReturnType<
      ExecutionRunPreloadApi["createFleetRunFromPlan"]
    >,
  createNode: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.createNode, payload) as ReturnType<
      ExecutionRunPreloadApi["createNode"]
    >,
  getRun: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.getRun, payload) as ReturnType<
      ExecutionRunPreloadApi["getRun"]
    >,
  listRuns: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.listRuns, payload) as ReturnType<
      ExecutionRunPreloadApi["listRuns"]
    >,
  startNode: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.startNode, payload) as ReturnType<
      ExecutionRunPreloadApi["startNode"]
    >,
  followUpNode: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.followUpNode, payload) as ReturnType<
      ExecutionRunPreloadApi["followUpNode"]
    >,
  completeNode: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.completeNode, payload) as ReturnType<
      ExecutionRunPreloadApi["completeNode"]
    >,
  abortNode: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.abortNode, payload) as ReturnType<
      ExecutionRunPreloadApi["abortNode"]
    >,
  abortRun: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.abortRun, payload) as ReturnType<
      ExecutionRunPreloadApi["abortRun"]
    >,
  revealWorktree: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.revealWorktree, payload) as ReturnType<
      ExecutionRunPreloadApi["revealWorktree"]
    >,
  summarizeWorktreeDiff: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.summarizeWorktreeDiff, payload) as ReturnType<
      ExecutionRunPreloadApi["summarizeWorktreeDiff"]
    >,
  mergeWorktree: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.mergeWorktree, payload) as ReturnType<
      ExecutionRunPreloadApi["mergeWorktree"]
    >,
  discardWorktree: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.discardWorktree, payload) as ReturnType<
      ExecutionRunPreloadApi["discardWorktree"]
    >,
  inspectAudit: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.inspectAudit, payload) as ReturnType<
      ExecutionRunPreloadApi["inspectAudit"]
    >,
  onEvent: (listener: (payload: ExecutionRunEventPayload) => void) => {
    const wrapped = (_event: unknown, payload: ExecutionRunEventPayload): void =>
      listener(payload);
    ipcRenderer.on(EXECUTION_RUN_EVENT_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(EXECUTION_RUN_EVENT_CHANNEL, wrapped);
    };
  }
};

export interface AndromedaWindowApi extends AndromedaPreloadApi {
  readonly catalog: CatalogPreloadApi;
  readonly executionRun: ExecutionRunPreloadApi;
  readonly mission: MissionPreloadApi;
  readonly usage: UsagePreloadApi;
  readonly fleet: FleetPreloadApi;
}

const andromedaApi: AndromedaWindowApi = {
  getEnvironment: () =>
    ipcRenderer.invoke(andromedaIpcChannels.getAppEnvironment) as Promise<AppEnvironment>,
  catalog: catalogApi,
  executionRun: executionRunApi,
  mission: missionApi,
  usage: usageApi,
  fleet: fleetApi
};

contextBridge.exposeInMainWorld("andromeda", andromedaApi);
