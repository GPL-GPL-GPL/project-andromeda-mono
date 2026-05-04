import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";

import type { GalaxyScene, GalaxySceneState } from "@andromeda/renderer";
import { catalogIpcChannels } from "@andromeda/shared/ipc/catalogChannels";
import type {
  CatalogIpcSuccess,
  CatalogListResponsePayload,
  CatalogRefreshRequestPayload,
  CatalogRefreshResponsePayload,
  CatalogSetLifecycleResponsePayload
} from "@andromeda/shared/ipc/catalogChannels";
import type {
  ProjectCatalogEntry,
  ProjectLifecycleState,
  RendererDiagnostics
} from "@andromeda/shared/domain/types";

import {
  beginProjectModeTransition,
  buildCatalogProjectSections,
  closeWorkflowAtlasView,
  completeProjectModeTransition,
  openWorkflowAtlasView,
  removeProjectFromViewInStars,
  renderFirstRunPhase,
  renderProbePhase,
  returnToGalaxyMode,
  restoreProjectToViewInStars,
  selectSidebarTab,
  SIDEBAR_TABS,
  type ProbeState
} from "./App";
import type { FirstRunCatalogPort } from "./firstRunState";
import { toProjectStar } from "./toProjectStar";

function noopSceneFactory(): GalaxyScene {
  return {
    mount: async () => undefined,
    unmount: async () => undefined,
    setStars: () => undefined,
    setActiveMissions: () => undefined,
    setSelectedStarId: () => undefined,
    setDecorationSettings: () => undefined,
    setBackdropSettings: () => undefined,
    focusOnStar: () => undefined,
    getState: (): GalaxySceneState => ({
      status: "uninitialized",
      mountedCanvasId: null,
      lastFrameAt: null,
      instancedStarCount: 0,
      activeRealms: [],
      lastError: null
    }),
    sampleDiagnostics: (): RendererDiagnostics => ({
      framesPerSecond: 0,
      lastFrameMs: 0,
      averageFrameMs: 0,
      frameCount: 0,
      drawCalls: 0,
      triangleCount: 0,
      devicePixelRatio: 1,
      starCount: 0,
      activeShipCount: 0,
      geometryCount: 0,
      textureCount: 0,
      materialCount: 0,
      shaderProgramCount: 0,
      geometryMemoryBytes: 0,
      textureMemoryBytes: 0,
      selectedObjectId: null,
      sampledAt: "1970-01-01T00:00:00.000Z"
    })
  };
}

function flattenChildren(node: ReactElement): readonly ReactElement[] {
  const props = (node as { readonly props?: { readonly children?: unknown } }).props ?? {};
  const children = (props as { readonly children?: unknown }).children;
  if (children === undefined || children === null) {
    return [];
  }
  if (Array.isArray(children)) {
    return children.filter(
      (child): child is ReactElement => child !== null && typeof child === "object"
    );
  }
  if (typeof children === "object") {
    return [children as ReactElement];
  }
  return [];
}

function walk(node: ReactElement): readonly ReactElement[] {
  const collected: ReactElement[] = [node];
  for (const child of flattenChildren(node)) {
    collected.push(...walk(child));
  }
  return collected;
}

function findByDataComponent(root: ReactElement, value: string): ReactElement | null {
  for (const node of walk(root)) {
    const props = (node as { readonly props?: Record<string, unknown> }).props;
    if (props === undefined) {
      continue;
    }
    if (props["data-component"] === value) {
      return node;
    }
  }
  return null;
}

function makeEntry(id: string, lifecycle: ProjectLifecycleState): ProjectCatalogEntry {
  return {
    id,
    name: id,
    absolutePath: `/tmp/${id}`,
    stack: { languages: ["TypeScript"], frameworks: [], packageManagers: [], runtimes: [] },
    gitState: {
      branch: null,
      remoteUrl: null,
      hasUncommittedChanges: false,
      aheadBy: 0,
      behindBy: 0
    },
    metrics: {
      linesOfCode: 100,
      fileCount: 4,
      lastScannedAt: "1970-01-01T00:00:00.000Z",
      linesByLanguage: { TypeScript: 100 }
    },
    readmeSummary: null,
    devActions: [],
    localUrls: [],
    lifecycle
  };
}

describe("App probe-phase router", () => {
  it("renders the loading status while the WebGL2 probe is in flight", () => {
    const probeState: ProbeState = { phase: "loading", report: null };

    const tree = renderProbePhase({
      probeState,
      catalogRoot: "c:/test/root",
      usageIntervalMs: 1_000,
      sceneFactory: noopSceneFactory
    });

    const loadingNode = findByDataComponent(tree, "andromeda-probe-loading");
    expect(loadingNode).not.toBeNull();
    const props = (loadingNode as { readonly props?: Record<string, unknown> }).props ?? {};
    expect(props["role"]).toBe("status");
  });

  it("renders the diagnostic screen when the probe report flags failure", () => {
    const probeState: ProbeState = {
      phase: "failure",
      report: {
        status: "missing-webgl2",
        reason: "no WebGL2 context available in test runtime",
        extensions: [],
        maxTextureSize: 0,
        maxRenderbufferSize: 0,
        probedAt: "2026-04-26T00:00:00.000Z"
      }
    };

    const tree = renderProbePhase({
      probeState,
      catalogRoot: "c:/test/root",
      usageIntervalMs: 1_000,
      sceneFactory: noopSceneFactory
    });

    // `tree.type` should be the `Webgl2DiagnosticScreen` function component
    // (not `MainShell`, not the loading div).
    const elementWithType = tree as ReactElement & {
      readonly type: unknown;
      readonly props: { readonly report?: { readonly status?: string } };
    };
    expect(typeof elementWithType.type).toBe("function");
    const fnType = elementWithType.type as { name?: string };
    expect(fnType.name).toBe("Webgl2DiagnosticScreen");
    expect(elementWithType.props.report?.status).toBe("missing-webgl2");
    // It should NOT be the loading status node.
    expect(findByDataComponent(tree, "andromeda-probe-loading")).toBeNull();
  });

  it("returns the MainShellWithOnboarding element when the probe succeeds", () => {
    const probeState: ProbeState = {
      phase: "success",
      report: {
        status: "supported",
        reason: null,
        extensions: ["EXT_color_buffer_float"],
        maxTextureSize: 16384,
        maxRenderbufferSize: 16384,
        probedAt: "2026-04-26T00:00:00.000Z"
      }
    };
    const catalogRoot = "c:/test/root";
    const usageIntervalMs = 12_345;

    const tree = renderProbePhase({
      probeState,
      catalogRoot,
      usageIntervalMs,
      sceneFactory: noopSceneFactory
    });

    const elementWithType = tree as ReactElement & {
      readonly type: unknown;
      readonly props: Record<string, unknown>;
    };
    expect(typeof elementWithType.type).toBe("function");
    const fnType = elementWithType.type as { name?: string };
    expect(fnType.name).toBe("MainShellWithOnboarding");
    expect(elementWithType.props["catalogRoot"]).toBe(catalogRoot);
    expect(elementWithType.props["usageIntervalMs"]).toBe(usageIntervalMs);
    expect(elementWithType.props["sceneFactory"]).toBe(noopSceneFactory);

    // It is NOT the loading or failure shell.
    expect(findByDataComponent(tree, "andromeda-probe-loading")).toBeNull();
  });
});

describe("catalog project view state", () => {
  it("marks only the requested project dormant before the scene filter runs", () => {
    const alpha = toProjectStar(makeEntry("alpha", "selected"));
    const beta = toProjectStar(makeEntry("beta", "pinned"));

    const next = removeProjectFromViewInStars([alpha, beta], "alpha");

    expect(next[0]?.catalogEntry.lifecycle).toBe("dormant");
    expect(next[0]?.catalogEntry.id).toBe("alpha");
    expect(next[1]).toBe(beta);
  });

  it("restores a dormant project as selected", () => {
    const alpha = toProjectStar(makeEntry("alpha", "dormant"));

    const next = restoreProjectToViewInStars([alpha], "alpha");

    expect(next[0]?.catalogEntry.lifecycle).toBe("selected");
  });

  it("hides dormant projects by default and appends them when shown", () => {
    const alpha = toProjectStar(makeEntry("alpha", "selected"));
    const beta = toProjectStar(makeEntry("beta", "dormant"));
    const gamma = toProjectStar(makeEntry("gamma", "pinned"));

    const hidden = buildCatalogProjectSections([alpha, beta, gamma], false);
    const shown = buildCatalogProjectSections([alpha, beta, gamma], true);

    expect(hidden.visibleStars.map((star) => star.catalogEntry.id)).toEqual(["alpha", "gamma"]);
    expect(hidden.dormantStars.map((star) => star.catalogEntry.id)).toEqual(["beta"]);
    expect(shown.visibleStars.map((star) => star.catalogEntry.id)).toEqual([
      "alpha",
      "gamma",
      "beta"
    ]);
  });
});

describe("renderer mode controller", () => {
  it("starts a tokenized project transition before mounting the project view", () => {
    expect(beginProjectModeTransition("project-1")).toEqual({
      mode: "galaxy",
      selectedProjectId: "project-1",
      transitionProjectId: "project-1"
    });
  });

  it("mounts the project view after transition completion", () => {
    const pending = beginProjectModeTransition("project-1");

    expect(completeProjectModeTransition(pending)).toEqual({
      mode: "project",
      selectedProjectId: "project-1",
      transitionProjectId: null
    });
  });

  it("returns to galaxy mode without discarding the selected project context", () => {
    expect(
      returnToGalaxyMode({
        mode: "project",
        selectedProjectId: "project-1",
        transitionProjectId: null
      })
    ).toEqual({
      mode: "galaxy",
      selectedProjectId: "project-1",
      transitionProjectId: null
    });
  });
});

describe("shell navigation controller", () => {
  it("exposes atlas as a first-class sidebar tab", () => {
    expect(SIDEBAR_TABS).toEqual(["catalog", "operations", "atlas", "observatory"]);
  });

  it("routes atlas selection into the Workflow Atlas renderer and cancels transitions", () => {
    const next = selectSidebarTab(
      {
        activeTab: "catalog",
        renderer: {
          mode: "galaxy",
          selectedProjectId: "project-1",
          transitionProjectId: "project-1"
        }
      },
      "atlas"
    );

    expect(next).toEqual({
      activeTab: "atlas",
      renderer: {
        mode: "workflowAtlas",
        selectedProjectId: "project-1",
        transitionProjectId: null
      }
    });
  });

  it("keeps the selected project context when opening the Workflow Atlas directly", () => {
    expect(
      openWorkflowAtlasView({
        activeTab: "operations",
        renderer: {
          mode: "galaxy",
          selectedProjectId: "project-2",
          transitionProjectId: null
        }
      })
    ).toEqual({
      activeTab: "atlas",
      renderer: {
        mode: "workflowAtlas",
        selectedProjectId: "project-2",
        transitionProjectId: null
      }
    });
  });

  it("returns the atlas controls to operations runs", () => {
    expect(
      closeWorkflowAtlasView({
        activeTab: "atlas",
        renderer: {
          mode: "workflowAtlas",
          selectedProjectId: "project-3",
          transitionProjectId: null
        }
      })
    ).toEqual({
      activeTab: "operations",
      renderer: {
        mode: "galaxy",
        selectedProjectId: "project-3",
        transitionProjectId: null
      }
    });
  });

  it("leaves the atlas renderer when another sidebar tab is selected", () => {
    const next = selectSidebarTab(
      {
        activeTab: "atlas",
        renderer: {
          mode: "workflowAtlas",
          selectedProjectId: "project-4",
          transitionProjectId: null
        }
      },
      "observatory"
    );

    expect(next).toEqual({
      activeTab: "observatory",
      renderer: {
        mode: "galaxy",
        selectedProjectId: "project-4",
        transitionProjectId: null
      }
    });
  });
});

function noopCatalogPort(): FirstRunCatalogPort {
  return {
    list: async () => {
      const response: CatalogIpcSuccess<typeof catalogIpcChannels.list, CatalogListResponsePayload> = {
        ok: true,
        channel: catalogIpcChannels.list,
        data: { entries: [] }
      };
      return response;
    },
    setLifecycle: async (payload) => {
      const response: CatalogIpcSuccess<
        typeof catalogIpcChannels.setLifecycle,
        CatalogSetLifecycleResponsePayload
      > = {
        ok: true,
        channel: catalogIpcChannels.setLifecycle,
        data: { projectId: payload.projectId, lifecycle: payload.lifecycle }
      };
      return response;
    }
  };
}

async function noopCatalogRefresh(
  payload: CatalogRefreshRequestPayload
): Promise<CatalogIpcSuccess<typeof catalogIpcChannels.refresh, CatalogRefreshResponsePayload>> {
  void payload;
  return {
    ok: true,
    channel: catalogIpcChannels.refresh,
    data: {
      scanId: "noop",
      durationMs: 0,
      projectCount: 0,
      completedAt: "1970-01-01T00:00:00.000Z",
      entries: []
    }
  };
}

void noopCatalogRefresh;

describe("App first-run-phase router", () => {
  it("mounts the Onboarding overlay when first-run is incomplete", () => {
    const tree = renderFirstRunPhase({
      phase: "incomplete",
      catalogRoot: "c:/test/root",
      usageIntervalMs: 1_000,
      sceneFactory: noopSceneFactory,
      catalogPort: noopCatalogPort(),
      catalogRefresh: noopCatalogRefresh,
      onComplete: () => undefined,
      onSkip: () => undefined
    });

    const elementWithType = tree as ReactElement & {
      readonly type: unknown;
      readonly props: Record<string, unknown>;
    };
    expect(typeof elementWithType.type).toBe("function");
    const fnType = elementWithType.type as { name?: string };
    expect(fnType.name).toBe("Onboarding");
  });

  it("mounts MainShell when first-run is complete", () => {
    const tree = renderFirstRunPhase({
      phase: "complete",
      catalogRoot: "c:/test/root",
      usageIntervalMs: 1_000,
      sceneFactory: noopSceneFactory,
      catalogPort: noopCatalogPort(),
      catalogRefresh: noopCatalogRefresh,
      onComplete: () => undefined,
      onSkip: () => undefined
    });

    const elementWithType = tree as ReactElement & {
      readonly type: unknown;
      readonly props: Record<string, unknown>;
    };
    expect(typeof elementWithType.type).toBe("function");
    const fnType = elementWithType.type as { name?: string };
    expect(fnType.name).toBe("MainShell");
  });
});
