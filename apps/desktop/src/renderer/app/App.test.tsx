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
import type { RendererDiagnostics } from "@andromeda/shared/domain/types";

import { renderFirstRunPhase, renderProbePhase, type ProbeState } from "./App";
import type { FirstRunCatalogPort } from "./firstRunState";

function noopSceneFactory(): GalaxyScene {
  return {
    mount: async () => undefined,
    unmount: async () => undefined,
    setStars: () => undefined,
    setActiveMissions: () => undefined,
    setSelectedStarId: () => undefined,
    setDecorationSettings: () => undefined,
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
      drawCalls: 0,
      triangleCount: 0,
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
