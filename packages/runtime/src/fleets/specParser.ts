import { readFile } from "node:fs/promises";

import type { Lane } from "./types.js";

const LANE_H2_RE = /^##\s+Lane\s+([A-Za-z0-9]+)\s+(?:[—–\-]+)\s+(.+?)\s*$/u;
const SECTION_DECOMP_RE = /^##\s+Lane\s+decomposition\b/iu;
const ANY_H2_RE = /^##\s+/u;
const ANY_H3_RE = /^###\s+/u;
const FILE_BOUNDARY_H3_RE = /^###\s+File boundary\b/iu;
const DEPENDENCIES_H3_RE = /^###\s+Dependencies\b/iu;
const AGENT_BRIEF_H3_RE = /^###\s+Agent brief\b/iu;
const SCOPE_H3_RE = /^###\s+Scope\b/iu;
const BULLET_PATH_RE = /^\s*[-*]\s+`([^`]+)`/u;
const HARD_DEP_RE =
  /(?:\*\*|__)?\s*Hard\s+deps?\s+on\s+Lane\s+([A-Za-z0-9]+)(?:\s+and\s+Lane\s+([A-Za-z0-9]+))?/giu;
const SOFT_DEP_RE =
  /(?:\*\*|__)?\s*Soft\s+deps?\s+on\s+Lane\s+([A-Za-z0-9]+)(?:\s+and\s+Lane\s+([A-Za-z0-9]+))?/giu;

export class SpecParseError extends Error {
  constructor(message: string, public readonly line: number) {
    super(`Spec parse error at line ${line}: ${message}`);
    this.name = "SpecParseError";
  }
}

export async function parseSpecFile(specPath: string): Promise<readonly Lane[]> {
  const text = await readFile(specPath, "utf8");
  return parseSpec(text);
}

export function parseSpec(text: string): readonly Lane[] {
  const lines = text.split(/\r?\n/u);
  const lanes: Lane[] = [];

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i] ?? "";

    if (SECTION_DECOMP_RE.test(rawLine)) {
      i = advancePastSection(lines, i + 1);
      continue;
    }

    const m = rawLine.match(LANE_H2_RE);
    if (!m) {
      i += 1;
      continue;
    }

    const laneId = (m[1] ?? "").trim();
    const title = (m[2] ?? "").trim();
    const phaseStartLine = i + 1;
    const sectionStart = i + 1;

    const sectionEnd = findSectionEnd(lines, sectionStart);
    const sectionLines = lines.slice(sectionStart, sectionEnd);

    const ownedPaths = extractOwnedPaths(sectionLines, phaseStartLine);
    const { hard, soft } = extractDependencies(sectionLines);
    const agentBrief = extractAgentBrief(sectionLines, phaseStartLine);
    const rawScope = extractScope(sectionLines);

    if (ownedPaths.length === 0) {
      throw new SpecParseError(
        `Lane "${title}" has no owned paths under '### File boundary' (Allowed bullets).`,
        phaseStartLine
      );
    }
    if (agentBrief.trim() === "") {
      throw new SpecParseError(
        `Lane "${title}" has no '### Agent brief' blockquote body.`,
        phaseStartLine
      );
    }

    lanes.push({
      id: laneId,
      title: `Lane ${laneId} — ${title}`,
      dependsOn: hard,
      softDeps: soft,
      ownedPaths,
      agentBrief,
      rawScope,
      sourceLine: phaseStartLine
    });

    i = sectionEnd;
  }

  validateLaneSet(lanes);
  return lanes;
}

function advancePastSection(lines: readonly string[], startIndex: number): number {
  let j = startIndex;
  while (j < lines.length && !ANY_H2_RE.test(lines[j] ?? "")) {
    j += 1;
  }
  return j;
}

function findSectionEnd(lines: readonly string[], startIndex: number): number {
  let j = startIndex;
  while (j < lines.length && !ANY_H2_RE.test(lines[j] ?? "")) {
    j += 1;
  }
  return j;
}

function extractOwnedPaths(
  sectionLines: readonly string[],
  laneLineNum: number
): readonly string[] {
  const idx = sectionLines.findIndex((l) => FILE_BOUNDARY_H3_RE.test(l));
  if (idx === -1) {
    throw new SpecParseError(
      "Lane is missing the '### File boundary' section.",
      laneLineNum
    );
  }

  const paths: string[] = [];
  let inAllowed = false;
  for (let j = idx + 1; j < sectionLines.length; j += 1) {
    const line = sectionLines[j] ?? "";
    if (ANY_H3_RE.test(line) || ANY_H2_RE.test(line)) break;

    const allowedHeader = /^\s*Allowed\s*:\s*$/iu;
    const mustNotHeader = /^\s*Must not modify\b/iu;
    if (allowedHeader.test(line)) {
      inAllowed = true;
      continue;
    }
    if (mustNotHeader.test(line)) {
      inAllowed = false;
      continue;
    }
    if (!inAllowed) continue;

    const m = line.match(BULLET_PATH_RE);
    if (m && m[1]) {
      paths.push(m[1].trim());
    }
  }
  return dedupePreserveOrder(paths);
}

function extractDependencies(sectionLines: readonly string[]): {
  hard: readonly string[];
  soft: readonly string[];
} {
  const idx = sectionLines.findIndex((l) => DEPENDENCIES_H3_RE.test(l));
  if (idx === -1) return { hard: [], soft: [] };

  const body: string[] = [];
  for (let j = idx + 1; j < sectionLines.length; j += 1) {
    const line = sectionLines[j] ?? "";
    if (ANY_H3_RE.test(line) || ANY_H2_RE.test(line)) break;
    body.push(line);
  }
  const text = body.join("\n");

  const hard = matchAllLaneIds(text, HARD_DEP_RE);
  const soft = matchAllLaneIds(text, SOFT_DEP_RE);
  return { hard, soft };
}

function matchAllLaneIds(text: string, re: RegExp): readonly string[] {
  const ids: string[] = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1]) ids.push(m[1]);
    if (m[2]) ids.push(m[2]);
  }
  return dedupePreserveOrder(ids);
}

function extractAgentBrief(
  sectionLines: readonly string[],
  laneLineNum: number
): string {
  const idx = sectionLines.findIndex((l) => AGENT_BRIEF_H3_RE.test(l));
  if (idx === -1) return "";

  const briefLines: string[] = [];
  let inBlockquote = false;
  for (let j = idx + 1; j < sectionLines.length; j += 1) {
    const line = sectionLines[j] ?? "";
    if (ANY_H3_RE.test(line) || ANY_H2_RE.test(line)) break;

    if (line.startsWith(">")) {
      inBlockquote = true;
      const stripped = line.replace(/^>\s?/u, "");
      briefLines.push(stripped);
      continue;
    }
    if (inBlockquote && line.trim() === "") {
      briefLines.push("");
      continue;
    }
    if (inBlockquote && line.trim() !== "") {
      break;
    }
  }

  if (!inBlockquote) {
    throw new SpecParseError(
      "Agent brief section has no blockquote body (lines starting with '> ').",
      laneLineNum
    );
  }
  return briefLines.join("\n").trim();
}

function extractScope(sectionLines: readonly string[]): string {
  const idx = sectionLines.findIndex((l) => SCOPE_H3_RE.test(l));
  if (idx === -1) return "";

  const buf: string[] = [];
  for (let j = idx + 1; j < sectionLines.length; j += 1) {
    const line = sectionLines[j] ?? "";
    if (ANY_H3_RE.test(line) || ANY_H2_RE.test(line)) break;
    buf.push(line);
  }
  return buf.join("\n").trim();
}

function dedupePreserveOrder(items: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function validateLaneSet(lanes: readonly Lane[]): void {
  if (lanes.length === 0) {
    throw new SpecParseError(`Spec contains no '## Lane <ID>' sections.`, 1);
  }

  const seenIds = new Set<string>();
  for (const lane of lanes) {
    if (seenIds.has(lane.id)) {
      throw new SpecParseError(
        `Duplicate lane id '${lane.id}'. Each lane id must be unique.`,
        lane.sourceLine
      );
    }
    seenIds.add(lane.id);
  }

  for (const lane of lanes) {
    for (const dep of lane.dependsOn) {
      if (!seenIds.has(dep)) {
        throw new SpecParseError(
          `Lane '${lane.id}' has hard dep on '${dep}' which is not a lane in this spec.`,
          lane.sourceLine
        );
      }
    }
  }
}

export interface PathOverlap {
  readonly laneA: string;
  readonly laneB: string;
  readonly path: string;
  readonly coveredBySoftDep: boolean;
}

export function detectPathOverlaps(lanes: readonly Lane[]): readonly PathOverlap[] {
  const overlaps: PathOverlap[] = [];
  for (let a = 0; a < lanes.length; a += 1) {
    const laneA = lanes[a];
    if (!laneA) continue;
    for (let b = a + 1; b < lanes.length; b += 1) {
      const laneB = lanes[b];
      if (!laneB) continue;
      const coveredBySoftDep =
        laneA.softDeps.includes(laneB.id) || laneB.softDeps.includes(laneA.id);
      for (const pa of laneA.ownedPaths) {
        for (const pb of laneB.ownedPaths) {
          if (pathsOverlap(pa, pb)) {
            overlaps.push({
              laneA: laneA.id,
              laneB: laneB.id,
              path: pa === pb ? pa : `${pa} <-> ${pb}`,
              coveredBySoftDep
            });
          }
        }
      }
    }
  }
  return overlaps;
}

function pathsOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  const aIsDir = a.endsWith("/");
  const bIsDir = b.endsWith("/");
  if (aIsDir && b.startsWith(a)) return true;
  if (bIsDir && a.startsWith(b)) return true;
  return false;
}
