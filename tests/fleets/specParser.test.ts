import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  detectPathOverlaps,
  parseSpecFile,
  SpecParseError
} from "../../packages/runtime/src/fleets/specParser";

const REAL_SPEC = path.resolve(
  __dirname,
  "..",
  "..",
  "docs",
  "dev-spec-visuals-2025-04-27.md"
);

describe("specParser against the real visuals spec", () => {
  it("parses all 5 lanes (0, 1, 2, 3a, 3b) ignoring 'Lane decomposition' meta heading", async () => {
    const lanes = await parseSpecFile(REAL_SPEC);
    expect(lanes.map((l) => l.id)).toEqual(["0", "1", "2", "3a", "3b"]);
  });

  it("extracts hard deps (only Lane 3b)", async () => {
    const lanes = await parseSpecFile(REAL_SPEC);
    const byId = Object.fromEntries(lanes.map((l) => [l.id, l]));
    expect(byId["0"]?.dependsOn).toEqual([]);
    expect(byId["1"]?.dependsOn).toEqual([]);
    expect(byId["2"]?.dependsOn).toEqual([]);
    expect(byId["3a"]?.dependsOn).toEqual([]);
    expect(byId["3b"]?.dependsOn).toEqual(["3a"]);
  });

  it("extracts soft deps (Lane 2 has soft dep on Lane 0)", async () => {
    const lanes = await parseSpecFile(REAL_SPEC);
    const lane2 = lanes.find((l) => l.id === "2");
    expect(lane2?.softDeps).toEqual(["0"]);
  });

  it("extracts owned paths from File boundary 'Allowed:' bullets", async () => {
    const lanes = await parseSpecFile(REAL_SPEC);
    const lane0 = lanes.find((l) => l.id === "0");
    expect(lane0?.ownedPaths).toEqual([
      "apps/desktop/src/renderer/app/LayoutAdjusterPanel.tsx",
      "apps/desktop/src/renderer/app/layoutSettings.ts",
      "apps/desktop/src/renderer/app/LayoutAdjusterPanel.test.tsx"
    ]);
  });

  it("extracts the agent brief blockquote body, stripped of '> ' markers", async () => {
    const lanes = await parseSpecFile(REAL_SPEC);
    const lane1 = lanes.find((l) => l.id === "1");
    expect(lane1?.agentBrief).toMatch(/^Add an FPS counter overlay/u);
    expect(lane1?.agentBrief).not.toMatch(/^>/u);
    expect(lane1?.agentBrief).toContain("FpsCounter.tsx");
  });

  it("flags Lane 0 / Lane 2 path overlap as covered by soft dep", async () => {
    const lanes = await parseSpecFile(REAL_SPEC);
    const overlaps = detectPathOverlaps(lanes);
    expect(overlaps.length).toBeGreaterThan(0);
    const layoutPanelOverlap = overlaps.find(
      (o) =>
        (o.laneA === "0" && o.laneB === "2") &&
        o.path.includes("LayoutAdjusterPanel.tsx")
    );
    expect(layoutPanelOverlap?.coveredBySoftDep).toBe(true);
  });
});

describe("specParser error cases (synthetic)", () => {
  const baseGood = `## Lane 0 — A

### Scope

Foo.

### File boundary

Allowed:
- \`src/a.ts\`

Must not modify: anything else.

### Dependencies

None.

### Agent brief

> Do A.

## Lane 1 — B

### Scope

Bar.

### File boundary

Allowed:
- \`src/b.ts\`

### Dependencies

Hard dep on Lane 0.

### Agent brief

> Do B after A.
`;

  it("parses the synthetic 2-lane spec", async () => {
    const { parseSpec } = await import("../../packages/runtime/src/fleets/specParser");
    const lanes = parseSpec(baseGood);
    expect(lanes.map((l) => l.id)).toEqual(["0", "1"]);
    expect(lanes[1]?.dependsOn).toEqual(["0"]);
  });

  it("rejects unknown hard-dep lane id", async () => {
    const { parseSpec } = await import("../../packages/runtime/src/fleets/specParser");
    const bad = baseGood.replace("Hard dep on Lane 0.", "Hard dep on Lane 99.");
    expect(() => parseSpec(bad)).toThrow(SpecParseError);
  });

  it("rejects a lane missing the agent brief", async () => {
    const { parseSpec } = await import("../../packages/runtime/src/fleets/specParser");
    const bad = baseGood.replace(/### Agent brief\n\n> Do A\.\n/u, "");
    expect(() => parseSpec(bad)).toThrow(/Agent brief/u);
  });
});
