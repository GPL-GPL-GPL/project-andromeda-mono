import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import type { ProjectMetrics } from "@andromeda/shared/domain/types";

import { CATALOG_IGNORED_DIRECTORIES, CATALOG_IGNORED_GLOBS } from "./scanner";

export interface MetricsCounterOptions {
  readonly ignoredDirectories: readonly string[];
  readonly ignoredGlobs: readonly string[];
  readonly maxDepth?: number;
  readonly maxFiles?: number;
  readonly maxLocFiles?: number;
  readonly maxLocFileBytes?: number;
  readonly maxTotalLocBytes?: number;
}

export interface MetricsCountOptions {
  readonly maxDepth?: number;
}

export interface MetricsCounter {
  count(absoluteProjectPath: string, options?: MetricsCountOptions): Promise<ProjectMetrics>;
  countByLanguage(
    absoluteProjectPath: string,
    options?: MetricsCountOptions
  ): Promise<Readonly<Record<string, number>>>;
}

/**
 * Map from lowercased file extension (without leading dot) to the canonical
 * language label used in the LOC histogram.
 *
 * Extensions outside this list still contribute to `fileCount`, but they are
 * excluded from LOC totals to keep the histogram bounded.
 */
const EXTENSION_TO_LANGUAGE: Readonly<Record<string, string>> = Object.freeze({
  ts: "TypeScript",
  tsx: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  py: "Python",
  pyi: "Python",
  rs: "Rust",
  go: "Go",
  java: "Java",
  kt: "Kotlin",
  kts: "Kotlin",
  swift: "Swift",
  c: "C",
  h: "C",
  cc: "C++",
  cpp: "C++",
  cxx: "C++",
  hh: "C++",
  hpp: "C++",
  hxx: "C++",
  cs: "C#",
  rb: "Ruby",
  php: "PHP",
  scala: "Scala",
  ex: "Elixir",
  exs: "Elixir",
  erl: "Erlang",
  hs: "Haskell",
  ml: "OCaml",
  mli: "OCaml",
  lua: "Lua",
  r: "R",
  jl: "Julia",
  dart: "Dart",
  vue: "Vue",
  svelte: "Svelte",
  astro: "Astro",
  html: "HTML",
  htm: "HTML",
  css: "CSS",
  scss: "SCSS",
  sass: "Sass",
  less: "Less",
  styl: "Stylus",
  json: "JSON",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  md: "Markdown",
  mdx: "Markdown",
  rst: "reStructuredText",
  sh: "Shell",
  bash: "Shell",
  zsh: "Shell",
  fish: "Shell",
  ps1: "PowerShell",
  psm1: "PowerShell",
  bat: "Batch",
  cmd: "Batch",
  sql: "SQL",
  glsl: "GLSL",
  wgsl: "WGSL",
  proto: "Protobuf",
  graphql: "GraphQL",
  gql: "GraphQL",
  tf: "Terraform",
  hcl: "HCL"
});

/**
 * Default sampling policy for catalog metrics. The catalog needs stable,
 * representative project shape data at launch, not exhaustive line counts for
 * every generated fixture or vendored tree.
 */
const DEFAULT_MAX_DEPTH = 5;
const DEFAULT_MAX_FILES = 5_000;
const DEFAULT_MAX_LOC_FILES = 800;
const DEFAULT_MAX_LOC_FILE_BYTES = 256 * 1024;
const DEFAULT_MAX_TOTAL_LOC_BYTES = 8 * 1024 * 1024;

interface MetricsAccumulator {
  fileCount: number;
  linesOfCode: number;
  linesByLanguage: Record<string, number>;
  locFilesRead: number;
  locBytesRead: number;
}

interface MetricsScanLimits {
  maxDepth: number;
  maxFiles: number;
  maxLocFiles: number;
  maxLocFileBytes: number;
  maxTotalLocBytes: number;
}

class FilesystemMetricsCounter implements MetricsCounter {
  public constructor(private readonly options: MetricsCounterOptions) {}

  public async count(
    absoluteProjectPath: string,
    options?: MetricsCountOptions
  ): Promise<ProjectMetrics> {
    const limits = this.resolveLimits(options);
    const accumulator: MetricsAccumulator = {
      fileCount: 0,
      linesOfCode: 0,
      linesByLanguage: {},
      locFilesRead: 0,
      locBytesRead: 0
    };

    await this.walk(absoluteProjectPath, accumulator, 0, limits);

    return {
      fileCount: accumulator.fileCount,
      linesOfCode: accumulator.linesOfCode,
      lastScannedAt: new Date().toISOString(),
      linesByLanguage: Object.freeze({ ...accumulator.linesByLanguage })
    };
  }

  public async countByLanguage(
    absoluteProjectPath: string,
    options?: MetricsCountOptions
  ): Promise<Readonly<Record<string, number>>> {
    const metrics = await this.count(absoluteProjectPath, options);
    return metrics.linesByLanguage;
  }

  private async walk(
    directory: string,
    accumulator: MetricsAccumulator,
    depth: number,
    limits: MetricsScanLimits
  ): Promise<void> {
    if (depth > limits.maxDepth) {
      return;
    }

    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      console.error(`metricsCounter: failed to read directory ${directory}`, error);
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);

      if (entry.isSymbolicLink()) {
        // Skip symlinks to avoid cycles + escaping the project root.
        continue;
      }

      if (entry.isDirectory()) {
        if (this.options.ignoredDirectories.includes(entry.name)) {
          continue;
        }
        await this.walk(entryPath, accumulator, depth + 1, limits);
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      if (this.matchesIgnoredGlob(entry.name)) {
        continue;
      }

      if (accumulator.fileCount >= limits.maxFiles) {
        return;
      }
      accumulator.fileCount += 1;

      const extension = this.normalizedExtension(entry.name);
      const language = extension !== null ? EXTENSION_TO_LANGUAGE[extension] : undefined;

      if (language === undefined) {
        // Counts toward fileCount but not LOC totals. This matches the
        // intent that `linesByLanguage` is a histogram of *known* code
        // languages; assets/binaries are excluded.
        continue;
      }

      if (accumulator.locFilesRead >= limits.maxLocFiles) {
        continue;
      }
      const lineCount = await this.countLines(entryPath, accumulator, limits);
      accumulator.linesOfCode += lineCount;
      accumulator.linesByLanguage[language] =
        (accumulator.linesByLanguage[language] ?? 0) + lineCount;
    }
  }

  private resolveLimits(options: MetricsCountOptions | undefined): MetricsScanLimits {
    return {
      maxDepth: this.positiveInteger(options?.maxDepth ?? this.options.maxDepth, DEFAULT_MAX_DEPTH),
      maxFiles: this.positiveInteger(this.options.maxFiles, DEFAULT_MAX_FILES),
      maxLocFiles: this.positiveInteger(this.options.maxLocFiles, DEFAULT_MAX_LOC_FILES),
      maxLocFileBytes: this.positiveInteger(
        this.options.maxLocFileBytes,
        DEFAULT_MAX_LOC_FILE_BYTES
      ),
      maxTotalLocBytes: this.positiveInteger(
        this.options.maxTotalLocBytes,
        DEFAULT_MAX_TOTAL_LOC_BYTES
      )
    };
  }

  private positiveInteger(value: number | undefined, fallback: number): number {
    if (value === undefined) {
      return fallback;
    }
    if (!Number.isFinite(value) || value < 0) {
      return fallback;
    }
    return Math.floor(value);
  }

  private canReadLocFile(
    accumulator: MetricsAccumulator,
    limits: MetricsScanLimits,
    fileSizeBytes: number
  ): boolean {
    if (fileSizeBytes > limits.maxLocFileBytes) {
      return false;
    }
    if (accumulator.locBytesRead + fileSizeBytes > limits.maxTotalLocBytes) {
      return false;
    }
    return true;
  }

  private async countLines(
    filePath: string,
    accumulator: MetricsAccumulator,
    limits: MetricsScanLimits
  ): Promise<number> {
    let stats: import("node:fs").Stats;
    try {
      stats = await stat(filePath);
    } catch (error) {
      console.error(`metricsCounter: failed to stat ${filePath}`, error);
      return 0;
    }

    if (stats.size === 0) {
      return 0;
    }

    if (!this.canReadLocFile(accumulator, limits, stats.size)) {
      return 0;
    }

    accumulator.locFilesRead += 1;
    accumulator.locBytesRead += stats.size;

    let contents: string;
    try {
      contents = await readFile(filePath, "utf8");
    } catch (error) {
      console.error(`metricsCounter: failed to read ${filePath}`, error);
      return 0;
    }

    if (contents.length === 0) {
      return 0;
    }

    let newlineCount = 0;
    for (let i = 0; i < contents.length; i += 1) {
      if (contents.charCodeAt(i) === 10) {
        newlineCount += 1;
      }
    }

    // If the file does not end in a newline, the trailing partial line
    // still counts as one line of code.
    const trailingLine = contents.charCodeAt(contents.length - 1) === 10 ? 0 : 1;
    return newlineCount + trailingLine;
  }

  private matchesIgnoredGlob(fileName: string): boolean {
    for (const pattern of this.options.ignoredGlobs) {
      // Patterns in CATALOG_IGNORED_GLOBS are simple `**/*.ext` shapes.
      // We only need to honor the trailing extension portion.
      const trailing = pattern.startsWith("**/") ? pattern.slice(3) : pattern;
      if (trailing.startsWith("*.")) {
        const suffix = trailing.slice(1); // ".min.js"
        if (fileName.toLowerCase().endsWith(suffix.toLowerCase())) {
          return true;
        }
      }
    }
    return false;
  }

  private normalizedExtension(fileName: string): string | null {
    const lastDotIndex = fileName.lastIndexOf(".");
    if (lastDotIndex <= 0 || lastDotIndex === fileName.length - 1) {
      return null;
    }
    return fileName.slice(lastDotIndex + 1).toLowerCase();
  }
}

export function createMetricsCounter(
  options: MetricsCounterOptions = {
    ignoredDirectories: CATALOG_IGNORED_DIRECTORIES,
    ignoredGlobs: CATALOG_IGNORED_GLOBS
  }
): MetricsCounter {
  return new FilesystemMetricsCounter(options);
}
