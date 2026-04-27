import { useCallback, useEffect, useState } from "react";

import type {
  CatalogIpcFailure,
  CatalogIpcSuccess,
  CatalogListResponsePayload,
  CatalogSetLifecycleResponsePayload,
  catalogIpcChannels
} from "@andromeda/shared/ipc/catalogChannels";
import type { ProjectCatalogEntry } from "@andromeda/shared/domain/types";

/**
 * Phase 7 sub-task 110 — first-run detection and completion.
 *
 * Per round constraints (option A): the existing `window.andromeda.catalog`
 * API does not expose a settings get/set IPC. To stay scoped, we use the
 * presence of any `selected` lifecycle entry in the catalog as the
 * first-run-complete signal. A user who has promoted at least one project
 * to "star" has, by definition, completed onboarding.
 *
 * If the IPC fails, we conservatively report "not first run" so we never
 * trap the main shell behind an onboarding overlay we cannot dismiss.
 */

type CatalogListCall = (
  payload?: undefined
) => Promise<
  | CatalogIpcSuccess<typeof catalogIpcChannels.list, CatalogListResponsePayload>
  | CatalogIpcFailure<typeof catalogIpcChannels.list>
>;

type CatalogSetLifecycleCall = (
  payload: { readonly projectId: string; readonly lifecycle: "selected" | "pinned" | "dormant" }
) => Promise<
  | CatalogIpcSuccess<typeof catalogIpcChannels.setLifecycle, CatalogSetLifecycleResponsePayload>
  | CatalogIpcFailure<typeof catalogIpcChannels.setLifecycle>
>;

export interface FirstRunCatalogPort {
  readonly list: CatalogListCall;
  readonly setLifecycle: CatalogSetLifecycleCall;
}

export type FirstRunPhase = "loading" | "incomplete" | "complete";

export interface FirstRunState {
  readonly phase: FirstRunPhase;
  readonly markComplete: (projectId: string) => Promise<void>;
  readonly skip: () => void;
  readonly acknowledgeComplete: () => void;
}

function hasSelectedEntry(entries: readonly ProjectCatalogEntry[]): boolean {
  for (const entry of entries) {
    if (entry.lifecycle === "selected" || entry.lifecycle === "pinned") {
      return true;
    }
  }
  return false;
}

/**
 * Reads first-run completion state from the catalog. Returns true when at
 * least one project has been promoted (lifecycle = "selected" | "pinned").
 * Returns true on any IPC error so the user is not trapped.
 */
export async function readFirstRunComplete(port: FirstRunCatalogPort): Promise<boolean> {
  try {
    const response = await port.list();
    if (!response.ok) {
      return true; // Fail-open: do not trap the shell behind onboarding.
    }
    return hasSelectedEntry(response.data.entries);
  } catch {
    return true; // Fail-open: do not trap the shell behind onboarding.
  }
}

/**
 * Persists first-run completion by promoting the chosen project to
 * `selected`. Throws on IPC failure so the caller can surface an error to
 * the user.
 */
export async function writeFirstRunComplete(
  port: FirstRunCatalogPort,
  projectId: string
): Promise<void> {
  const response = await port.setLifecycle({ projectId, lifecycle: "selected" });
  if (!response.ok) {
    throw new Error(`Failed to mark first-run complete: ${response.error}`);
  }
}

/**
 * Hook — manages first-run phase across the App lifecycle. The returned
 * `markComplete` calls `setLifecycle` and transitions to "complete";
 * `skip` transitions locally without IPC (the user explicitly opted out).
 */
export function useFirstRunState(port: FirstRunCatalogPort): FirstRunState {
  const [phase, setPhase] = useState<FirstRunPhase>("loading");

  useEffect(() => {
    let active = true;
    void readFirstRunComplete(port).then((complete) => {
      if (!active) {
        return;
      }
      setPhase(complete ? "complete" : "incomplete");
    });
    return () => {
      active = false;
    };
  }, [port]);

  const markComplete = useCallback(
    async (projectId: string): Promise<void> => {
      await writeFirstRunComplete(port, projectId);
      setPhase("complete");
    },
    [port]
  );

  const skip = useCallback((): void => {
    setPhase("complete");
  }, []);

  const acknowledgeComplete = useCallback((): void => {
    setPhase("complete");
  }, []);

  return { phase, markComplete, skip, acknowledgeComplete };
}
