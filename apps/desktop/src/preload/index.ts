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
  executionActivityIpcChannels,
  type ExecutionActivityPreloadApi
} from "@andromeda/shared/ipc/executionActivityChannels";
import {
  EXECUTION_RUN_EVENT_CHANNEL,
  executionRunIpcChannels,
  type ExecutionRunEventPayload,
  type ExecutionRunPreloadApi
} from "@andromeda/shared/ipc/executionRunChannels";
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
  previewGitInit: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.previewGitInit, payload) as ReturnType<
      ExecutionRunPreloadApi["previewGitInit"]
    >,
  initializeGit: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.initializeGit, payload) as ReturnType<
      ExecutionRunPreloadApi["initializeGit"]
    >,
  compileFleetPlan: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.compileFleetPlan, payload) as ReturnType<
      ExecutionRunPreloadApi["compileFleetPlan"]
    >,
  parseFleetPlan: (payload) =>
    ipcRenderer.invoke(executionRunIpcChannels.parseFleetPlan, payload) as ReturnType<
      ExecutionRunPreloadApi["parseFleetPlan"]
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

const executionActivityApi: ExecutionActivityPreloadApi = {
  listProjectSummaries: (payload) =>
    ipcRenderer.invoke(
      executionActivityIpcChannels.listProjectSummaries,
      payload
    ) as ReturnType<ExecutionActivityPreloadApi["listProjectSummaries"]>,
  getProjectActivity: (payload) =>
    ipcRenderer.invoke(
      executionActivityIpcChannels.getProjectActivity,
      payload
    ) as ReturnType<ExecutionActivityPreloadApi["getProjectActivity"]>
};

export interface AndromedaWindowApi extends AndromedaPreloadApi {
  readonly catalog: CatalogPreloadApi;
  readonly executionActivity: ExecutionActivityPreloadApi;
  readonly executionRun: ExecutionRunPreloadApi;
  readonly usage: UsagePreloadApi;
}

const andromedaApi: AndromedaWindowApi = {
  getEnvironment: () =>
    ipcRenderer.invoke(andromedaIpcChannels.getAppEnvironment) as Promise<AppEnvironment>,
  catalog: catalogApi,
  executionActivity: executionActivityApi,
  executionRun: executionRunApi,
  usage: usageApi
};

contextBridge.exposeInMainWorld("andromeda", andromedaApi);
