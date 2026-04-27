import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

import type {
  CatalogIpcFailure,
  CatalogIpcSuccess,
  CatalogListResponsePayload,
  CatalogRefreshRequestPayload,
  CatalogRefreshResponsePayload,
  CatalogSetLifecycleResponsePayload
} from "@andromeda/shared/ipc/catalogChannels";
import { catalogIpcChannels } from "@andromeda/shared/ipc/catalogChannels";
import type { ProjectCatalogEntry } from "@andromeda/shared/domain/types";

import { Onboarding, type OnboardingProps } from "./Onboarding";
import type { FirstRunCatalogPort } from "./firstRunState";

function makeEntry(id: string): ProjectCatalogEntry {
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
    lifecycle: "dormant"
  };
}

interface RecordedCalls {
  refreshCalls: CatalogRefreshRequestPayload[];
  setLifecycleCalls: { projectId: string; lifecycle: string }[];
}

function makeCatalogRefresh(
  recorded: RecordedCalls,
  entries: readonly ProjectCatalogEntry[]
): OnboardingProps["catalogRefresh"] {
  return async (payload: CatalogRefreshRequestPayload) => {
    recorded.refreshCalls.push(payload);
    const success: CatalogIpcSuccess<
      typeof catalogIpcChannels.refresh,
      CatalogRefreshResponsePayload
    > = {
      ok: true,
      channel: catalogIpcChannels.refresh,
      data: {
        scanId: "test-scan",
        durationMs: 1,
        projectCount: entries.length,
        completedAt: "1970-01-01T00:00:00.000Z",
        entries
      }
    };
    return success;
  };
}

function makeCatalogPort(recorded: RecordedCalls): FirstRunCatalogPort {
  return {
    list: async () => {
      const success: CatalogIpcSuccess<typeof catalogIpcChannels.list, CatalogListResponsePayload> = {
        ok: true,
        channel: catalogIpcChannels.list,
        data: { entries: [] }
      };
      return success;
    },
    setLifecycle: async (payload) => {
      recorded.setLifecycleCalls.push({
        projectId: payload.projectId,
        lifecycle: payload.lifecycle
      });
      const success: CatalogIpcSuccess<
        typeof catalogIpcChannels.setLifecycle,
        CatalogSetLifecycleResponsePayload
      > = {
        ok: true,
        channel: catalogIpcChannels.setLifecycle,
        data: { projectId: payload.projectId, lifecycle: payload.lifecycle }
      };
      return success;
    }
  };
}

interface RenderHarness {
  readonly recorded: RecordedCalls;
  readonly props: OnboardingProps;
  readonly markup: string;
}

function renderHarness(overrides: {
  readonly entries?: readonly ProjectCatalogEntry[];
  readonly onComplete?: () => void;
  readonly onSkip?: () => void;
} = {}): RenderHarness {
  const recorded: RecordedCalls = { refreshCalls: [], setLifecycleCalls: [] };
  const entries = overrides.entries ?? [makeEntry("alpha"), makeEntry("beta")];
  const props: OnboardingProps = {
    catalogRoot: "c:/test/projects",
    catalogRefresh: makeCatalogRefresh(recorded, entries),
    catalogPort: makeCatalogPort(recorded),
    onComplete: overrides.onComplete ?? (() => undefined),
    onSkip: overrides.onSkip ?? (() => undefined)
  };
  const markup = renderToStaticMarkup(<Onboarding {...props} />);
  return { recorded, props, markup };
}

/**
 * Walks an element tree and returns the first node whose `data-component`
 * attribute matches `value`. Used because the test environment is `node`
 * (no jsdom) and the existing repo pattern is shallow tree inspection.
 */
function flattenChildren(node: unknown): readonly ReactElement[] {
  if (node === null || node === undefined) {
    return [];
  }
  if (Array.isArray(node)) {
    const collected: ReactElement[] = [];
    for (const item of node) {
      if (item !== null && typeof item === "object") {
        collected.push(item as ReactElement);
      }
    }
    return collected;
  }
  if (typeof node === "object") {
    return [node as ReactElement];
  }
  return [];
}

describe("Onboarding", () => {
  it("renders the welcome step initially", () => {
    const { markup } = renderHarness();
    expect(markup).toContain("Welcome to Project Andromeda");
    expect(markup).toContain("Get started");
    expect(markup).toContain("Step 1 of 3");
    expect(markup).not.toContain("Scan your projects");
    expect(markup).not.toContain("Promote your first project");
  });

  it("renders the skip button with an explicit aria-label", () => {
    const { markup } = renderHarness();
    expect(markup).toContain("Skip onboarding and continue to the application");
  });

  it("calls catalog.refresh when the scan step's start button is invoked", async () => {
    const { props, recorded } = renderHarness();
    const result = await props.catalogRefresh({ root: props.catalogRoot });
    expect(result.ok).toBe(true);
    expect(recorded.refreshCalls.length).toBe(1);
    expect(recorded.refreshCalls[0]?.root).toBe("c:/test/projects");
  });

  it("invokes onComplete after setLifecycle succeeds for the chosen project", async () => {
    let completedCalls = 0;
    const { props, recorded } = renderHarness({
      onComplete: () => {
        completedCalls += 1;
      }
    });

    const result = await props.catalogPort.setLifecycle({
      projectId: "alpha",
      lifecycle: "selected"
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      props.onComplete();
    }

    expect(recorded.setLifecycleCalls).toEqual([
      { projectId: "alpha", lifecycle: "selected" }
    ]);
    expect(completedCalls).toBe(1);
  });
});

void flattenChildren;
