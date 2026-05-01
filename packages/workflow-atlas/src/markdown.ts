export interface MermaidFence {
  readonly body: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly info: string;
}

export function extractMermaidFences(markdown: string): readonly MermaidFence[] {
  const lines = markdown.split(/\r?\n/);
  const fences: MermaidFence[] = [];
  let active:
    | {
        readonly startLine: number;
        readonly info: string;
        readonly bodyLines: string[];
      }
    | null = null;

  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    const fenceStart = line.match(/^```\s*([A-Za-z0-9_-]+)?\s*$/);

    if (active === null) {
      if (fenceStart !== null && fenceStart[1]?.toLowerCase() === "mermaid") {
        active = { startLine: lineNumber, info: fenceStart[1], bodyLines: [] };
      }
      return;
    }

    if (/^```\s*$/.test(line)) {
      fences.push({
        body: active.bodyLines.join("\n"),
        startLine: active.startLine,
        endLine: lineNumber,
        info: active.info
      });
      active = null;
      return;
    }

    active.bodyLines.push(line);
  });

  return fences;
}

export function pickPrimaryMermaidFence(markdown: string): MermaidFence {
  const fences = extractMermaidFences(markdown);
  const primary = fences.find((fence) => /^(flowchart|graph)\b/m.test(fence.body));

  if (primary !== undefined) {
    return primary;
  }

  const first = fences[0];
  if (first === undefined) {
    throw new Error("No mermaid code fence found in markdown input.");
  }

  return first;
}
