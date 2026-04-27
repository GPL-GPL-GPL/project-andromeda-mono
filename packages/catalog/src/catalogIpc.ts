import { ipcMain, shell } from "electron";

import {
  createProjectActionGate,
  createProjectActionRunner,
  type ProjectActionGate,
  type ProjectActionRequest,
  type ProjectActionRunner
} from "./projectActions";
import {
  BUILT_IN_DEFAULT_SAFETY_POLICY,
  CompositeSafetyPolicySource,
  JsonFileSafetyPolicySource,
  SettingsBackedSafetyPolicySource,
  defaultSafetyPoliciesFilePath,
  type SafetyPolicySource
} from "./safetyPolicySource";
import type { CatalogRefreshService } from "./refreshService";
import type {
  ActionRepository,
  CatalogRepository,
  SelectedStarRepository,
  SettingsRepository
} from "@andromeda/shared/db/repository";
import {
  catalogIpcChannels,
  type CatalogActionRequestPayload,
  type CatalogActionResponsePayload,
  type CatalogIpcFailure,
  type CatalogIpcSuccess,
  type CatalogListRequestPayload,
  type CatalogListResponsePayload,
  type CatalogRefreshRequestPayload,
  type CatalogRefreshResponsePayload,
  type CatalogSetLifecycleRequestPayload,
  type CatalogSetLifecycleResponsePayload
} from "@andromeda/shared/ipc/catalogChannels";
import type {
  ProjectCatalogEntry,
  ProjectLifecycleState,
  SafetyPolicy
} from "@andromeda/shared/domain/types";

export interface CatalogIpcDependencies {
  readonly catalogRepository: CatalogRepository;
  readonly actionRepository: ActionRepository;
  readonly selectedStarRepository: SelectedStarRepository;
  readonly refreshService: CatalogRefreshService;
  readonly persistDatabase: () => Promise<void>;
  /**
   * Source of per-project + default `SafetyPolicy` instances. The IPC layer
   * calls `policySource.loadForProject(projectId)` for each `catalog:action`
   * request before passing the policy to the gate. When omitted, the
   * `policySourceConfig` field is consulted to construct a default composite
   * source (JSON file -> settings -> built-in default).
   */
  readonly policySource?: SafetyPolicySource;
  /**
   * Used when `policySource` is omitted to build the default composite
   * source. Either `policySource` or `policySourceConfig` (or the legacy
   * `resolveSafetyPolicy`) must be present.
   */
  readonly policySourceConfig?: {
    readonly settings?: SettingsRepository;
    /** App-data root used to resolve the JSON config file path. */
    readonly appDataRoot?: string;
  };
  /**
   * Legacy hook retained for backwards compatibility with existing bootstrap
   * code. New callers should prefer `policySource`. When provided AND
   * `policySource` is absent, the IPC handler will use this function for
   * each request instead of constructing a `SafetyPolicySource`.
   *
   * @deprecated Wire a `policySource` instead.
   */
  readonly resolveSafetyPolicy?: (projectId: string) => SafetyPolicy;
}

export class CatalogIpc {
  private readonly gate: ProjectActionGate;
  private readonly runner: ProjectActionRunner;
  private readonly policySource: SafetyPolicySource;

  public constructor(private readonly dependencies: CatalogIpcDependencies) {
    this.gate = createProjectActionGate();
    this.runner = createProjectActionRunner({
      shell,
      actionRepository: dependencies.actionRepository
    });
    this.policySource = this.resolvePolicySource(dependencies);
  }

  private resolvePolicySource(dependencies: CatalogIpcDependencies): SafetyPolicySource {
    if (dependencies.policySource !== undefined) {
      return dependencies.policySource;
    }
    if (dependencies.resolveSafetyPolicy !== undefined) {
      const resolve = dependencies.resolveSafetyPolicy;
      // Adapter: surface the legacy callback through the SafetyPolicySource
      // shape so the rest of the handler does not need a special branch.
      return {
        loadDefault(): SafetyPolicy {
          return resolve("");
        },
        loadForProject(projectId: string): SafetyPolicy {
          return resolve(projectId);
        }
      };
    }
    const config = dependencies.policySourceConfig;
    const sources: SafetyPolicySource[] = [];
    if (config?.appDataRoot !== undefined) {
      sources.push(
        new JsonFileSafetyPolicySource({
          filePath: defaultSafetyPoliciesFilePath(config.appDataRoot)
        })
      );
    }
    if (config?.settings !== undefined) {
      sources.push(new SettingsBackedSafetyPolicySource({ settings: config.settings }));
    }
    if (sources.length === 0) {
      // No configuration AND no legacy callback — emit the built-in default
      // for every request. This keeps the IPC layer functional in tests
      // that only wire the catalog repos.
      return {
        loadDefault(): SafetyPolicy {
          return BUILT_IN_DEFAULT_SAFETY_POLICY;
        },
        loadForProject(): SafetyPolicy {
          return BUILT_IN_DEFAULT_SAFETY_POLICY;
        }
      };
    }
    return new CompositeSafetyPolicySource(sources);
  }

  public register(): void {
    ipcMain.handle(
      catalogIpcChannels.refresh,
      async (_event, payload: CatalogRefreshRequestPayload) => this.handleRefresh(payload)
    );
    ipcMain.handle(
      catalogIpcChannels.list,
      async (_event, payload?: CatalogListRequestPayload) => this.handleList(payload)
    );
    ipcMain.handle(
      catalogIpcChannels.action,
      async (_event, payload: CatalogActionRequestPayload) => this.handleAction(payload)
    );
    ipcMain.handle(
      catalogIpcChannels.setLifecycle,
      async (_event, payload: CatalogSetLifecycleRequestPayload) => this.handleSetLifecycle(payload)
    );
  }

  private async handleRefresh(
    payload: CatalogRefreshRequestPayload
  ): Promise<
    | CatalogIpcSuccess<typeof catalogIpcChannels.refresh, CatalogRefreshResponsePayload>
    | CatalogIpcFailure<typeof catalogIpcChannels.refresh>
  > {
    try {
      const refreshOptions =
        payload.excludeRealmDirectories !== undefined || payload.maxDepth !== undefined
          ? {
              ...(payload.excludeRealmDirectories !== undefined
                ? { excludeRealmDirectories: payload.excludeRealmDirectories }
                : {}),
              ...(payload.maxDepth !== undefined ? { maxDepth: payload.maxDepth } : {})
            }
          : undefined;
      const iterable =
        refreshOptions !== undefined
          ? this.dependencies.refreshService.refresh(payload.root, refreshOptions)
          : this.dependencies.refreshService.refresh(payload.root);

      let response: CatalogRefreshResponsePayload | null = null;
      for await (const progress of iterable) {
        if (progress.kind === "complete") {
          response = {
            scanId: progress.scanId,
            durationMs: progress.durationMs,
            projectCount: progress.projectCount,
            completedAt: progress.completedAt,
            entries: progress.entries
          };
        }
      }
      if (response === null) {
        throw new Error("catalog refresh produced no completion event");
      }

      await this.persistQuietly("refresh");

      return { ok: true, channel: catalogIpcChannels.refresh, data: response };
    } catch (error) {
      console.error("catalogIpc: refresh failed", error);
      return this.failure(catalogIpcChannels.refresh, error);
    }
  }

  private async handleList(
    payload: CatalogListRequestPayload | undefined
  ): Promise<
    | CatalogIpcSuccess<typeof catalogIpcChannels.list, CatalogListResponsePayload>
    | CatalogIpcFailure<typeof catalogIpcChannels.list>
  > {
    try {
      const options = payload === undefined ? undefined : this.buildListOptions(payload);
      const entries: readonly ProjectCatalogEntry[] =
        options !== undefined
          ? await this.dependencies.catalogRepository.list(options)
          : await this.dependencies.catalogRepository.list();
      return {
        ok: true,
        channel: catalogIpcChannels.list,
        data: { entries }
      };
    } catch (error) {
      console.error("catalogIpc: list failed", error);
      return this.failure(catalogIpcChannels.list, error);
    }
  }

  private buildListOptions(payload: CatalogListRequestPayload): {
    readonly lifecycle?: ProjectLifecycleState;
    readonly searchTerm?: string;
    readonly limit?: number;
    readonly offset?: number;
    readonly includeArchived?: boolean;
  } {
    return {
      ...(payload.lifecycle !== undefined ? { lifecycle: payload.lifecycle } : {}),
      ...(payload.searchTerm !== undefined ? { searchTerm: payload.searchTerm } : {}),
      ...(payload.limit !== undefined ? { limit: payload.limit } : {}),
      ...(payload.offset !== undefined ? { offset: payload.offset } : {}),
      ...(payload.includeArchived !== undefined ? { includeArchived: payload.includeArchived } : {})
    };
  }

  private async handleAction(
    payload: CatalogActionRequestPayload
  ): Promise<
    | CatalogIpcSuccess<typeof catalogIpcChannels.action, CatalogActionResponsePayload>
    | CatalogIpcFailure<typeof catalogIpcChannels.action>
  > {
    try {
      const policy = this.policySource.loadForProject(payload.projectId);
      const request = this.toProjectActionRequest(payload);
      const result = await this.runner.run(request, policy, this.gate);

      await this.persistQuietly("action");

      const data: CatalogActionResponsePayload = {
        status: result.status,
        kind: result.kind,
        ...(result.reason !== undefined ? { reason: result.reason } : {}),
        ...(result.actionId !== undefined ? { actionId: result.actionId } : {}),
        ...(result.pid !== undefined ? { pid: result.pid } : {}),
        ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {})
      };
      return { ok: true, channel: catalogIpcChannels.action, data };
    } catch (error) {
      console.error("catalogIpc: action failed", error);
      return this.failure(catalogIpcChannels.action, error);
    }
  }

  private toProjectActionRequest(
    payload: CatalogActionRequestPayload
  ): ProjectActionRequest {
    switch (payload.kind) {
      case "open-folder":
        return {
          kind: "open-folder",
          projectId: payload.projectId,
          absolutePath: payload.absolutePath
        };
      case "open-terminal":
        return {
          kind: "open-terminal",
          projectId: payload.projectId,
          absolutePath: payload.absolutePath
        };
      case "open-editor":
        return {
          kind: "open-editor",
          projectId: payload.projectId,
          absolutePath: payload.absolutePath,
          editorId: payload.editorId,
          ...(payload.editorCommand !== undefined ? { editorCommand: payload.editorCommand } : {})
        };
      case "open-local-url":
        return {
          kind: "open-local-url",
          projectId: payload.projectId,
          url: payload.url
        };
      case "open-git-origin":
        return {
          kind: "open-git-origin",
          projectId: payload.projectId,
          remoteUrl: payload.remoteUrl
        };
      case "run-dev-command":
        return {
          kind: "run-dev-command",
          projectId: payload.projectId,
          devAction: payload.devAction
        };
      default: {
        const exhaustive: never = payload;
        throw new Error(
          `unknown catalog action payload kind: ${String((exhaustive as { kind?: string }).kind ?? "<missing>")}`
        );
      }
    }
  }

  private async handleSetLifecycle(
    payload: CatalogSetLifecycleRequestPayload
  ): Promise<
    | CatalogIpcSuccess<typeof catalogIpcChannels.setLifecycle, CatalogSetLifecycleResponsePayload>
    | CatalogIpcFailure<typeof catalogIpcChannels.setLifecycle>
  > {
    try {
      await this.dependencies.catalogRepository.setLifecycle(payload.projectId, payload.lifecycle);

      // Mirror lifecycle changes into the selected_stars realm so the renderer
      // can derive `pinned` / `dormant` flags directly.
      const nowIso = new Date().toISOString();
      if (payload.lifecycle === "pinned") {
        await this.dependencies.selectedStarRepository.select(payload.projectId, nowIso);
        await this.dependencies.selectedStarRepository.pin(payload.projectId);
      } else if (payload.lifecycle === "dormant") {
        await this.dependencies.selectedStarRepository.markDormant(payload.projectId, true);
      } else {
        await this.dependencies.selectedStarRepository.markDormant(payload.projectId, false);
        await this.dependencies.selectedStarRepository.unpin(payload.projectId);
      }

      await this.persistQuietly("setLifecycle");

      return {
        ok: true,
        channel: catalogIpcChannels.setLifecycle,
        data: { projectId: payload.projectId, lifecycle: payload.lifecycle }
      };
    } catch (error) {
      console.error("catalogIpc: setLifecycle failed", error);
      return this.failure(catalogIpcChannels.setLifecycle, error);
    }
  }

  private async persistQuietly(label: string): Promise<void> {
    try {
      await this.dependencies.persistDatabase();
    } catch (error) {
      console.error(`catalogIpc: persist after ${label} failed`, error);
    }
  }

  private failure<TChannel extends typeof catalogIpcChannels[keyof typeof catalogIpcChannels]>(
    channel: TChannel,
    error: unknown
  ): CatalogIpcFailure<TChannel> {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof Error && error.stack !== undefined) {
      console.error(error.stack);
    }
    return { ok: false, channel, error: message };
  }
}

/**
 * Backwards-compatible factory retained for the existing main-process
 * bootstrap. New code should construct a `SafetyPolicySource` directly
 * (typically a `CompositeSafetyPolicySource` over JSON file + settings)
 * and pass it to `CatalogIpc` via the `policySource` dependency. This shim
 * layers the supplied roots on top of the built-in default so existing
 * callers continue to function unchanged.
 *
 * @deprecated Prefer `CompositeSafetyPolicySource` from
 *   `@andromeda/catalog/safetyPolicySource`.
 */
export function createDefaultCatalogSafetyPolicy(allowedRoots: readonly string[]): SafetyPolicy {
  if (allowedRoots.length === 0) {
    return BUILT_IN_DEFAULT_SAFETY_POLICY;
  }
  // Union the caller-supplied roots with the built-in defaults so the legacy
  // bootstrap path keeps working without losing the broader denied-commands
  // list and approval thresholds the new built-in default introduces.
  const merged = new Set<string>(BUILT_IN_DEFAULT_SAFETY_POLICY.allowedPaths);
  for (const root of allowedRoots) {
    merged.add(root);
  }
  return {
    ...BUILT_IN_DEFAULT_SAFETY_POLICY,
    id: "catalog-default-with-bootstrap-roots",
    allowedPaths: Array.from(merged)
  };
}
