import { describe, expect, it } from "vitest";

import type {
  CatalogIpcFailure,
  CatalogIpcSuccess,
  CatalogListResponsePayload,
  CatalogSetLifecycleResponsePayload
} from "@andromeda/shared/ipc/catalogChannels";
import { catalogIpcChannels } from "@andromeda/shared/ipc/catalogChannels";
import type { ProjectCatalogEntry, ProjectLifecycleState } from "@andromeda/shared/domain/types";

import {
  readFirstRunComplete,
  writeFirstRunComplete,
  type FirstRunCatalogPort
} from "./firstRunState";

function makeEntry(id: string, lifecycle: ProjectLifecycleState): ProjectCatalogEntry {
  return {
    id,
    name: id,
    absolutePath: `/tmp/${id}`,
    stack: { languages: [], frameworks: [], packageManagers: [], runtimes: [] },
    gitState: {
      branch: null,
      remoteUrl: null,
      hasUncommittedChanges: false,
      aheadBy: 0,
      behindBy: 0
    },
    metrics: {
      linesOfCode: 0,
      fileCount: 0,
      lastScannedAt: "1970-01-01T00:00:00.000Z",
      linesByLanguage: {}
    },
    readmeSummary: null,
    devActions: [],
    localUrls: [],
    lifecycle
  };
}

function listSuccess(
  entries: readonly ProjectCatalogEntry[]
): CatalogIpcSuccess<typeof catalogIpcChannels.list, CatalogListResponsePayload> {
  return { ok: true, channel: catalogIpcChannels.list, data: { entries } };
}

function listFailure(
  error: string
): CatalogIpcFailure<typeof catalogIpcChannels.list> {
  return { ok: false, channel: catalogIpcChannels.list, error };
}

function setLifecycleSuccess(
  payload: { readonly projectId: string; readonly lifecycle: ProjectLifecycleState }
): CatalogIpcSuccess<typeof catalogIpcChannels.setLifecycle, CatalogSetLifecycleResponsePayload> {
  return {
    ok: true,
    channel: catalogIpcChannels.setLifecycle,
    data: { projectId: payload.projectId, lifecycle: payload.lifecycle }
  };
}

interface MutableStore {
  entries: ProjectCatalogEntry[];
}

function makePort(store: MutableStore): FirstRunCatalogPort {
  return {
    list: async () => listSuccess(store.entries),
    setLifecycle: async (payload) => {
      const next = store.entries.map((entry) =>
        entry.id === payload.projectId ? { ...entry, lifecycle: payload.lifecycle } : entry
      );
      store.entries = next;
      return setLifecycleSuccess(payload);
    }
  };
}

describe("firstRunState", () => {
  it("detects first-run when no selected entries are present", async () => {
    const store: MutableStore = {
      entries: [makeEntry("a", "dormant"), makeEntry("b", "dormant")]
    };
    const port = makePort(store);
    const complete = await readFirstRunComplete(port);
    expect(complete).toBe(false);
  });

  it("marks first-run complete when one project is promoted to selected", async () => {
    const store: MutableStore = { entries: [makeEntry("a", "dormant")] };
    const port = makePort(store);

    expect(await readFirstRunComplete(port)).toBe(false);
    await writeFirstRunComplete(port, "a");
    expect(await readFirstRunComplete(port)).toBe(true);
    expect(store.entries[0]?.lifecycle).toBe("selected");
  });

  it("persists completion across repeated reads and fails open on IPC error", async () => {
    const store: MutableStore = {
      entries: [makeEntry("a", "selected"), makeEntry("b", "dormant")]
    };
    const port = makePort(store);

    expect(await readFirstRunComplete(port)).toBe(true);
    expect(await readFirstRunComplete(port)).toBe(true);

    // Fail-open: list error treats first-run as already complete so the
    // user is never trapped behind an unreachable onboarding overlay.
    const failingPort: FirstRunCatalogPort = {
      list: async () => listFailure("boom"),
      setLifecycle: port.setLifecycle
    };
    expect(await readFirstRunComplete(failingPort)).toBe(true);
  });
});
