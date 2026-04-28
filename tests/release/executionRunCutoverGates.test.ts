import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

type GateRequirement = {
  readonly id: string;
  readonly heading: string;
  readonly requiredTerms: readonly string[];
};

type EvidenceArtifactSchemaRequirement = {
  readonly gateId: string;
  readonly artifact: string;
  readonly requiredFields: readonly string[];
  readonly requiredTerms: readonly string[];
};

type CompatibilityFacadeConfinementRequirement = {
  readonly gateId: string;
  readonly legacyIpcImportPattern: string;
  readonly sourceRoots: readonly string[];
  readonly allowedProductionImporters: readonly string[];
  readonly legacyStoreImportPattern: string;
  readonly storeSourceRoots: readonly string[];
  readonly allowedProductionStoreImporters: readonly string[];
};

type ChaosRecoveryEvidenceRequirement = {
  readonly gateId: string;
  readonly requiredFields: readonly string[];
  readonly requiredInjectionPoints: readonly string[];
  readonly requiredStatuses: readonly string[];
};

type ExternalAuditSignoffRequirement = {
  readonly gateId: string;
  readonly requiredFields: readonly string[];
  readonly decisionTemplateFields: readonly string[];
};

type CutoverGateFixture = {
  readonly document: string;
  readonly governanceDocument: string;
  readonly minimumChecklistItems: number;
  readonly requiredGlobalTerms: readonly string[];
  readonly requiredGates: readonly GateRequirement[];
  readonly evidenceArtifactSchemas: readonly EvidenceArtifactSchemaRequirement[];
  readonly compatibilityFacadeConfinement: CompatibilityFacadeConfinementRequirement;
  readonly chaosRecoveryEvidence: ChaosRecoveryEvidenceRequirement;
  readonly externalAuditSignoff: ExternalAuditSignoffRequirement;
};

const repoRoot = path.resolve(__dirname, "..", "..");
const fixturePath = path.join(__dirname, "execution-run-cutover-gates.fixture.json");

function readFixture(): CutoverGateFixture {
  return JSON.parse(readFileSync(fixturePath, "utf8")) as CutoverGateFixture;
}

function readRepoFile(repoRelativePath: string): string {
  return readFileSync(path.join(repoRoot, repoRelativePath), "utf8");
}

function toRepoPath(filePath: string): string {
  return filePath.split(path.sep).join("/");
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

function gateById(fixture: CutoverGateFixture, gateId: string): GateRequirement {
  const gate = fixture.requiredGates.find((entry) => entry.id === gateId);

  if (gate === undefined) {
    throw new Error(`Missing fixture gate: ${gateId}`);
  }

  return gate;
}

function artifactFieldNames(section: string): readonly string[] {
  return Array.from(section.matchAll(/^\|\s*`([^`]+)`\s*\|/gmu), (match) => {
    const fieldName = match[1];
    if (fieldName === undefined) {
      throw new Error("Malformed artifact field table row.");
    }
    return fieldName;
  });
}

function evidencePackageEntry(documentText: string, artifact: string): string {
  const artifactPattern = new RegExp(
    `^- \`${escapeRegExp(artifact)}\`[\\s\\S]*?(?=^- \`|^## )`,
    "mu"
  );
  const match = artifactPattern.exec(documentText);

  if (match === null) {
    throw new Error(`Missing evidence package artifact entry: ${artifact}`);
  }

  return match[0];
}

function listSourceFiles(repoRelativeDir: string): readonly string[] {
  const absoluteDir = path.join(repoRoot, repoRelativeDir);
  const entries = readdirSync(absoluteDir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const absoluteEntryPath = path.join(absoluteDir, entry.name);
    const repoEntryPath = toRepoPath(path.relative(repoRoot, absoluteEntryPath));

    if (entry.isDirectory()) {
      if (["node_modules", "dist", "out", "build", ".git"].includes(entry.name)) {
        continue;
      }
      files.push(...listSourceFiles(repoEntryPath));
      continue;
    }

    if (entry.isFile() && /\.[cm]?[jt]sx?$/u.test(entry.name)) {
      files.push(repoEntryPath);
    }
  }

  return files;
}

function isProductionSourceFile(repoRelativePath: string): boolean {
  return (
    !/(^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(repoRelativePath) &&
    !repoRelativePath.includes("/__tests__/")
  );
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

  it("defines executable artifact schemas for every release evidence file", () => {
    const fixture = readFixture();
    const documentText = readRepoFile(fixture.document);
    const gateIds = new Set(fixture.requiredGates.map((gate) => gate.id));
    const schemaGateIds = fixture.evidenceArtifactSchemas.map((schema) => schema.gateId);

    expect(new Set(schemaGateIds)).toEqual(gateIds);

    for (const schema of fixture.evidenceArtifactSchemas) {
      const gate = gateById(fixture, schema.gateId);
      const section = sectionForHeading(documentText, gate.heading);
      const fields = new Set(artifactFieldNames(section));
      const evidenceEntry = evidencePackageEntry(documentText, schema.artifact);
      const normalizedEvidenceEntry = normalize(evidenceEntry);

      expect(fields.size, `${gate.id} must expose required artifact fields`).toBeGreaterThan(0);

      for (const requiredField of schema.requiredFields) {
        expect(fields.has(requiredField), `${gate.id} missing artifact field ${requiredField}`).toBe(
          true
        );
      }

      for (const requiredTerm of schema.requiredTerms) {
        expect(normalizedEvidenceEntry).toContain(normalize(requiredTerm));
      }
    }
  });

  it("confines legacy Mission/Fleet IPC imports to documented compatibility facades", () => {
    const fixture = readFixture();
    const documentText = readRepoFile(fixture.document);
    const rule = fixture.compatibilityFacadeConfinement;
    const gate = gateById(fixture, rule.gateId);
    const section = sectionForHeading(documentText, gate.heading);
    const importPattern = new RegExp(rule.legacyIpcImportPattern, "u");
    const storeImportPattern = new RegExp(rule.legacyStoreImportPattern, "u");
    const actualImporters = rule.sourceRoots
      .flatMap((sourceRoot) => listSourceFiles(sourceRoot))
      .filter(isProductionSourceFile)
      .filter((repoRelativePath) => importPattern.test(readRepoFile(repoRelativePath)))
      .sort();
    const allowedImporters = [...rule.allowedProductionImporters].sort();
    const actualStoreImporters = rule.storeSourceRoots
      .flatMap((sourceRoot) => listSourceFiles(sourceRoot))
      .filter(isProductionSourceFile)
      .filter((repoRelativePath) => storeImportPattern.test(readRepoFile(repoRelativePath)))
      .sort();
    const allowedStoreImporters = [...rule.allowedProductionStoreImporters].sort();

    expect(actualImporters).toEqual(allowedImporters);
    expect(actualStoreImporters).toEqual(allowedStoreImporters);

    for (const allowedImporter of allowedImporters) {
      expect(section).toContain(`\`${allowedImporter}\``);
    }

    for (const allowedStoreImporter of allowedStoreImporters) {
      expect(section).toContain(`\`${allowedStoreImporter}\``);
    }
  });

  it("requires replayable chaos and recovery evidence before cutover", () => {
    const fixture = readFixture();
    const documentText = readRepoFile(fixture.document);
    const requirement = fixture.chaosRecoveryEvidence;
    const gate = gateById(fixture, requirement.gateId);
    const section = sectionForHeading(documentText, gate.heading);
    const normalizedSection = normalize(section);
    const fields = new Set(artifactFieldNames(section));

    for (const requiredField of requirement.requiredFields) {
      expect(fields.has(requiredField), `${gate.id} missing chaos evidence field ${requiredField}`).toBe(
        true
      );
    }

    for (const injectionPoint of requirement.requiredInjectionPoints) {
      expect(normalizedSection).toContain(normalize(injectionPoint));
    }

    for (const status of requirement.requiredStatuses) {
      expect(normalizedSection).toContain(normalize(status));
    }
  });

  it("requires external audit signoff fields in the artifact schema and decision record", () => {
    const fixture = readFixture();
    const documentText = readRepoFile(fixture.document);
    const requirement = fixture.externalAuditSignoff;
    const gate = gateById(fixture, requirement.gateId);
    const section = sectionForHeading(documentText, gate.heading);
    const fields = new Set(artifactFieldNames(section));

    for (const requiredField of requirement.requiredFields) {
      expect(fields.has(requiredField), `${gate.id} missing audit signoff field ${requiredField}`).toBe(
        true
      );
    }

    for (const templateField of requirement.decisionTemplateFields) {
      expect(documentText).toContain(templateField);
    }
  });

  it("links the removal governance runbook to enterprise release acceptance", () => {
    const fixture = readFixture();
    const governanceText = readRepoFile(fixture.governanceDocument);

    expect(governanceText).toContain("Gate 6: Enterprise Cutover Release Acceptance");
    expect(governanceText).toContain(path.basename(fixture.document));
    expect(governanceText).toContain("compatibility facade confinement");
    expect(governanceText).toContain("external audit sign-off");
  });
});
