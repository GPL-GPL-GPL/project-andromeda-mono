import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const README_CANDIDATES: readonly string[] = ["README.md", "README.MD", "Readme.md", "readme.md", "README.rst"];

const SUMMARY_MAX_LENGTH = 280;

export interface ReadmeSummarizer {
  /**
   * Local-only README extraction. No LLM calls. Returns the first non-empty
   * paragraph that follows the H1, truncated to ~280 characters, or `null`
   * when no README exists or no summary text can be extracted.
   */
  summarize(absoluteProjectPath: string): Promise<string | null>;
}

class LocalReadmeSummarizer implements ReadmeSummarizer {
  public async summarize(absoluteProjectPath: string): Promise<string | null> {
    const readmePath = await this.locateReadme(absoluteProjectPath);
    if (readmePath === null) {
      return null;
    }

    let contents: string;
    try {
      contents = await readFile(readmePath, "utf8");
    } catch (error) {
      console.error(`readmeSummarizer: failed to read ${readmePath}`, error);
      return null;
    }

    const stripped = this.stripCodeFences(contents);
    const isRst = readmePath.toLowerCase().endsWith(".rst");
    const paragraphs = this.toParagraphs(stripped, isRst);

    const summary = this.firstSummaryParagraph(paragraphs, isRst);
    if (summary === null) {
      return null;
    }

    return this.truncate(summary);
  }

  private async locateReadme(absoluteProjectPath: string): Promise<string | null> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(absoluteProjectPath, { withFileTypes: true });
    } catch (error) {
      console.error(`readmeSummarizer: failed to read ${absoluteProjectPath}`, error);
      return null;
    }

    // Resolve case-insensitively so Windows + case-sensitive Linux roots
    // produce the same answer.
    const namesByLowercase = new Map<string, string>();
    for (const entry of entries) {
      if (entry.isFile()) {
        namesByLowercase.set(entry.name.toLowerCase(), entry.name);
      }
    }

    for (const candidate of README_CANDIDATES) {
      const actualName = namesByLowercase.get(candidate.toLowerCase());
      if (actualName !== undefined) {
        return path.join(absoluteProjectPath, actualName);
      }
    }

    return null;
  }

  private stripCodeFences(source: string): string {
    // Remove fenced code blocks (``` ... ``` and ~~~ ... ~~~). The H1 + first
    // paragraph rarely live inside one, but stripping protects against fences
    // that contain blank lines that would otherwise be interpreted as
    // paragraph breaks.
    const fencedBlockPattern = /(^|\n)(```|~~~)[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g;
    return source.replace(fencedBlockPattern, "$1");
  }

  private toParagraphs(source: string, isRst: boolean): readonly string[] {
    const normalized = source.replace(/\r\n/g, "\n");
    const rawParagraphs = normalized.split(/\n\s*\n+/);

    const cleaned: string[] = [];
    for (const paragraph of rawParagraphs) {
      const trimmed = paragraph.trim();
      if (trimmed.length === 0) {
        continue;
      }
      // Drop reStructuredText section adornment lines (e.g. `====` underlines)
      // when they appear as standalone paragraphs.
      if (isRst && /^[=\-~`'":^_*+#<>]+$/.test(trimmed)) {
        continue;
      }
      cleaned.push(trimmed);
    }
    return cleaned;
  }

  private firstSummaryParagraph(
    paragraphs: readonly string[],
    isRst: boolean
  ): string | null {
    let sawHeading = false;

    for (const paragraph of paragraphs) {
      if (this.isHeading(paragraph, isRst)) {
        sawHeading = true;
        continue;
      }

      if (this.isFrontMatterOrBadgeBlock(paragraph)) {
        continue;
      }

      // If a heading was seen, return the first non-heading paragraph after it.
      // If no heading was seen at all, fall back to the first non-empty
      // paragraph (some READMEs lead with prose).
      if (sawHeading) {
        return this.flattenInline(paragraph);
      }
    }

    if (!sawHeading) {
      for (const paragraph of paragraphs) {
        if (this.isFrontMatterOrBadgeBlock(paragraph)) {
          continue;
        }
        return this.flattenInline(paragraph);
      }
    }

    return null;
  }

  private isHeading(paragraph: string, isRst: boolean): boolean {
    if (paragraph.startsWith("#")) {
      return true;
    }
    if (isRst) {
      // RST H1 is a single line followed by an underline of equal-or-greater
      // length, joined here as one paragraph because there is no blank line
      // between the title and its underline.
      const lines = paragraph.split("\n");
      if (lines.length === 2) {
        const second = lines[1] ?? "";
        if (/^[=\-~`'":^_*+#<>]+$/.test(second)) {
          return true;
        }
      }
    }
    return false;
  }

  private isFrontMatterOrBadgeBlock(paragraph: string): boolean {
    // Skip YAML front matter blocks (rare in READMEs but possible).
    if (/^---\n[\s\S]*\n---$/.test(paragraph)) {
      return true;
    }
    // Skip paragraphs that are entirely shield/badge images: lines like
    // `[![...](...)](...)` chained together.
    const lines = paragraph.split("\n");
    const allBadgeLines = lines.every((line) => {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        return true;
      }
      return /^\[?!?\[[^\]]*\]\([^)]+\)\]?(\([^)]+\))?$/.test(trimmed);
    });
    return allBadgeLines && lines.some((line) => line.trim().length > 0);
  }

  private flattenInline(paragraph: string): string {
    return paragraph
      .replace(/\n+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  private truncate(summary: string): string {
    if (summary.length <= SUMMARY_MAX_LENGTH) {
      return summary;
    }
    // Truncate on the nearest preceding word boundary to avoid mid-word cuts.
    const truncated = summary.slice(0, SUMMARY_MAX_LENGTH);
    const lastSpace = truncated.lastIndexOf(" ");
    if (lastSpace >= SUMMARY_MAX_LENGTH * 0.6) {
      return `${truncated.slice(0, lastSpace).trimEnd()}...`;
    }
    return `${truncated.trimEnd()}...`;
  }
}

export function createReadmeSummarizer(): ReadmeSummarizer {
  return new LocalReadmeSummarizer();
}
