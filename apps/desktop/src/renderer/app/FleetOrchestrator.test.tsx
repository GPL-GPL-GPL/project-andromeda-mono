import { describe, expect, it, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { FleetOrchestrator } from "./FleetOrchestrator";

function stubFleetApi(overrides: Record<string, unknown> = {}): void {
  const fleet = {
    compile: vi.fn(),
    start: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    abortLane: vi.fn(),
    abortRun: vi.fn(),
    onEvent: vi.fn(() => () => {}),
    ...overrides
  };
  // Bypass strict Window typing — we only need the fleet API to satisfy
  // FleetOrchestrator's `window.andromeda?.fleet` access during render.
  (globalThis as { window?: unknown }).window = {
    andromeda: { fleet }
  };
}

function clearFleetApi(): void {
  delete (globalThis as { window?: unknown }).window;
}

describe("FleetOrchestrator", () => {
  beforeEach(() => {
    stubFleetApi();
  });

  it("renders the input mode with prose textarea + file upload + compile button", () => {
    const html = renderToStaticMarkup(
      <FleetOrchestrator
        catalog={[]}
        composerStarId={null}
        onLaunched={() => {}}
      />
    );

    expect(html).toContain("Fleet Orchestrator");
    expect(html).toContain("Describe the project");
    expect(html).toContain("Or upload a plan markdown");
    expect(html).toContain("data-testid=\"fleet-orchestrator-prose\"");
    expect(html).toContain("data-testid=\"fleet-orchestrator-compile\"");
    // Default target = home
    expect(html).toContain("Home base");
    // newProject radio exists but is disabled (attribute order may vary)
    expect(html).toContain("value=\"newProject\"");
    expect(html).toContain("disabled");
  });

  it("renders an unavailable card when window.andromeda.fleet is missing", () => {
    clearFleetApi();

    const html = renderToStaticMarkup(
      <FleetOrchestrator catalog={[]} composerStarId={null} onLaunched={() => {}} />
    );

    expect(html).toContain("Fleet Orchestrator unavailable");
    expect(html).toContain("preload bundle");
  });
});
