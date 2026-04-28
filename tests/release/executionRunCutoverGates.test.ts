import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

type GateRequirement = {
  readonly id: string;
  readonly heading: string;
  readonly requiredTerms: readonly string[];
};

type CutoverGateFixture = {
  readonly document: string;
  readonly governanceDocument: string;
  readonly minimumChecklistItems: number;
  readonly requiredGlobalTerms: readonly string[];
  readonly requiredGates: readonly GateRequirement[];
};

const repoRoot = path.resolve(__dirname, "..", "..");
const fixturePath = path.join(__dirname, "execution-run-cutover-gates.fixture.json");

function readFixture(): CutoverGateFixture {
  return JSON.parse(readFileSync(fixturePath, "utf8")) as CutoverGateFixture;
}

function readRepoFile(repoRelativePath: string): string {
  return readFileSync(path.join(repoRoot, repoRelativePath), "utf8");
}

function normalize(text: string): string {
  return text.toLocaleLowerCase("en-US").replace(/\s+/gu, " ");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function sectionForHeading(documentText: string, heading: string): string {
  const headingPattern = new RegExp(`^### ${escapeRegExp(heading)}\\s*$`, "mu");
  const match = headingPattern.exec(documentText);

  if (match === null) {
    throw new Error(`Missing gate heading: ${heading}`);
  }

  const sectionStart = match.index + match[0].length;
  const rest = documentText.slice(sectionStart);
  const nextGateOffset = rest.search(/^### /mu);

  return nextGateOffset === -1 ? match[0] + rest : match[0] + rest.slice(0, nextGateOffset);
}

describe("ExecutionRun cutover release-gate fixture", () => {
  it("keeps the enterprise cutover gates documented with required evidence terms", () => {
    const fixture = readFixture();
    const documentText = readRepoFile(fixture.document);
    const normalizedDocument = normalize(documentText);

    for (const term of fixture.requiredGlobalTerms) {
      expect(normalizedDocument).toContain(normalize(term));
    }

    for (const gate of fixture.requiredGates) {
      const section = sectionForHeading(documentText, gate.heading);
      const normalizedSection = normalize(section);

      expect(normalizedSection).toContain(normalize(gate.id));
      expect(section).toContain("Acceptance checklist:");
      expect(section).toContain("Required artifact fields:");
      expect(section).toContain("Failure triggers:");

      for (const term of gate.requiredTerms) {
        expect(normalizedSection).toContain(normalize(term));
      }
    }
  });

  it("keeps checklist coverage broad enough for a release decision", () => {
    const fixture = readFixture();
    const documentText = readRepoFile(fixture.document);
    const checklistItems = documentText.match(/^- \[[ x]\] /gmu) ?? [];
    const gateIds = fixture.requiredGates.map((gate) => gate.id);

    expect(checklistItems.length).toBeGreaterThanOrEqual(fixture.minimumChecklistItems);
    expect(new Set(gateIds).size).toBe(gateIds.length);
  });

  it("links the removal governance runbook to enterprise release acceptance", () => {
    const fixture = readFixture();
    const governanceText = readRepoFile(fixture.governanceDocument);

    expect(governanceText).toContain("Gate 6: Enterprise Cutover Release Acceptance");
    expect(governanceText).toContain(path.basename(fixture.document));
  });
});
