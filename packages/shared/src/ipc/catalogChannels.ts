import type { ProjectCatalogEntry, ProjectLifecycleState } from "@andromeda/shared/domain/types";

/**
 * Channel name constants for the Phase 1 catalog IPC surface. The string
 * values are stable contracts shared between main and renderer; never reuse
 * one of these names for an unrelated channel.
 */
export const catalogIpcChannels = {
  refresh: "andromeda:catalog:refresh",
  list: "andromeda:catalog:list",
  action: "andromeda:catalog:action",
  setLifecycle: "andromeda:catalog:set-lifecycle"
} as const;

export type CatalogIpcChannel = (typeof catalogIpcChannels)[keyof typeof catalogIpcChannels];

// ---------------------------------------------------------------------------
// Request payloads
// ---------------------------------------------------------------------------

export interface CatalogRefreshRequestPayload {
  readonly root: string;
  readonly excludeRealmDirectories?: readonly string[];
  readonly maxDepth?: number;
}

export interface CatalogListRequestPayload {
  readonly lifecycle?: ProjectLifecycleState;
  readonly searchTerm?: string;
  readonly limit?: number;
  readonly offset?: number;
  readonly includeArchived?: boolean;
}

/**
 * Serializable form of a ProjectActionRequest as it travels over the IPC
 * boundary. The renderer sends this; the main process converts it back to
 * the strongly-typed `ProjectActionRequest` used by the gate/runner.
 */
export type CatalogActionRequestPayload =
  | {
      readonly kind: "open-folder";
      readonly projectId: string;
      readonly absolutePath: string;
    }
  | {
      readonly kind: "open-terminal";
      readonly projectId: string;
      readonly absolutePath: string;
    }
  | {
      readonly kind: "open-editor";
      readonly projectId: string;
      readonly absolutePath: string;
      readonly editorId: string | null;
      readonly editorCommand?: string;
    }
  | {
      readonly kind: "open-local-url";
      readonly projectId: string;
      readonly url: { readonly label: string; readonly href: string; readonly source: "detected" | "user" };
    }
  | {
      readonly kind: "open-git-origin";
      readonly projectId: string;
      readonly remoteUrl: string;
    }
  | {
      readonly kind: "run-dev-command";
      readonly projectId: string;
      readonly devAction: {
        readonly id: string;
        readonly label: string;
        readonly command: readonly string[];
        readonly workingDirectory: string;
      };
    };

export interface CatalogSetLifecycleRequestPayload {
  readonly projectId: string;
  readonly lifecycle: ProjectLifecycleState;
}

// ---------------------------------------------------------------------------
// Response payloads
// ---------------------------------------------------------------------------

export interface CatalogRefreshResponsePayload {
  readonly scanId: string;
  readonly durationMs: number;
  readonly projectCount: number;
  readonly completedAt: string;
  readonly entries: readonly ProjectCatalogEntry[];
}

export interface CatalogListResponsePayload {
  readonly entries: readonly ProjectCatalogEntry[];
}

export interface CatalogActionResponsePayload {
  readonly status: "executed" | "denied-by-policy" | "failed";
  readonly kind: CatalogActionRequestPayload["kind"];
  readonly reason?: string;
  readonly actionId?: string;
  readonly pid?: number;
  readonly exitCode?: number | null;
}

export interface CatalogSetLifecycleResponsePayload {
  readonly projectId: string;
  readonly lifecycle: ProjectLifecycleState;
}

// ---------------------------------------------------------------------------
// Discriminated request/response unions keyed on `channel`
// ---------------------------------------------------------------------------

export type CatalogIpcRequest =
  | { readonly channel: typeof catalogIpcChannels.refresh; readonly payload: CatalogRefreshRequestPayload }
  | { readonly channel: typeof catalogIpcChannels.list; readonly payload: CatalogListRequestPayload }
  | { readonly channel: typeof catalogIpcChannels.action; readonly payload: CatalogActionRequestPayload }
  | {
      readonly channel: typeof catalogIpcChannels.setLifecycle;
      readonly payload: CatalogSetLifecycleRequestPayload;
    };

export type CatalogIpcSuccess<TChannel extends CatalogIpcChannel, TData> = {
  readonly ok: true;
  readonly channel: TChannel;
  readonly data: TData;
};

export type CatalogIpcFailure<TChannel extends CatalogIpcChannel> = {
  readonly ok: false;
  readonly channel: TChannel;
  readonly error: string;
};

export type CatalogIpcResponse =
  | CatalogIpcSuccess<typeof catalogIpcChannels.refresh, CatalogRefreshResponsePayload>
  | CatalogIpcFailure<typeof catalogIpcChannels.refresh>
  | CatalogIpcSuccess<typeof catalogIpcChannels.list, CatalogListResponsePayload>
  | CatalogIpcFailure<typeof catalogIpcChannels.list>
  | CatalogIpcSuccess<typeof catalogIpcChannels.action, CatalogActionResponsePayload>
  | CatalogIpcFailure<typeof catalogIpcChannels.action>
  | CatalogIpcSuccess<typeof catalogIpcChannels.setLifecycle, CatalogSetLifecycleResponsePayload>
  | CatalogIpcFailure<typeof catalogIpcChannels.setLifecycle>;

// ---------------------------------------------------------------------------
// Preload-facing API surface (typed for renderer consumption)
// ---------------------------------------------------------------------------

export interface CatalogPreloadApi {
  refresh(
    payload: CatalogRefreshRequestPayload
  ): Promise<
    | CatalogIpcSuccess<typeof catalogIpcChannels.refresh, CatalogRefreshResponsePayload>
    | CatalogIpcFailure<typeof catalogIpcChannels.refresh>
  >;
  list(
    payload?: CatalogListRequestPayload
  ): Promise<
    | CatalogIpcSuccess<typeof catalogIpcChannels.list, CatalogListResponsePayload>
    | CatalogIpcFailure<typeof catalogIpcChannels.list>
  >;
  action(
    payload: CatalogActionRequestPayload
  ): Promise<
    | CatalogIpcSuccess<typeof catalogIpcChannels.action, CatalogActionResponsePayload>
    | CatalogIpcFailure<typeof catalogIpcChannels.action>
  >;
  setLifecycle(
    payload: CatalogSetLifecycleRequestPayload
  ): Promise<
    | CatalogIpcSuccess<typeof catalogIpcChannels.setLifecycle, CatalogSetLifecycleResponsePayload>
    | CatalogIpcFailure<typeof catalogIpcChannels.setLifecycle>
  >;
}
