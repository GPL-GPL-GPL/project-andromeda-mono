import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";

import {
  createDevCommandParser,
  createLocalUrlDetector
} from "./devCommandParser";
import { createGitStateDetector } from "./gitStateDetector";
import { createMetricsCounter } from "./metricsCounter";
import { createReadmeSummarizer } from "./readmeSummarizer";
import { createStackDetector } from "./stackDetector";
import type { ProjectCatalogEntry, ProjectLifecycleState } from "@andromeda/shared/domain/types";
import { andromedaAppDataPolicy } from "@andromeda/shared/platform/appDataPolicy";

import type { DevCommandParser, LocalUrlDetector } from "./devCommandParser";
import type { GitStateDetector } from "./gitStateDetector";
import type { MetricsCounter } from "./metricsCounter";
import type { ReadmeSummarizer } from "./readmeSummarizer";
import type { StackDetector } from "./stackDetector";

/**
 * Directory names that the project scanner must skip when walking a root.
 * Sourced from Phase 1 step 15 (ignore rules) plus common cache/IDE folders.
 */
export const CATALOG_IGNORED_DIRECTORIES: readonly string[] = [
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  "target",
  ".venv",
  "venv",
  "env",
  ".env",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".cache",
  ".parcel-cache",
  ".turbo",
  ".nuxt",
  ".svelte-kit",
  ".vite",
  "vendor",
  "bower_components",
  "Pods",
  "DerivedData",
  "coverage",
  ".idea",
  ".vscode"
];

/**
 * File-name globs that flag a vendored dependency tree (kept distinct from the
 * directory ignore-list so the per-folder walk and per-file LOC counter can
 * apply different policies if needed).
 */
export const CATALOG_IGNORED_GLOBS: readonly string[] = [
  "**/*.min.js",
  "**/*.min.css",
  "**/*.lock",
  "**/*.lockb"
];

export interface ScannerOptions {
  readonly root: string;
  readonly excludeRealmDirectories: readonly string[];
  readonly maxDepth?: number;
}

export interface ProjectScanner {
  scan(root: string, options?: ScannerOptions): Promise<readonly ProjectCatalogEntry[]>;
}

interface ScannerDependencies {
  readonly gitStateDetector: GitStateDetector;
  readonly stackDetector: StackDetector;
  readonly metricsCounter: MetricsCounter;
  readonly devCommandParser: DevCommandParser;
  readonly localUrlDetector: LocalUrlDetector;
  readonly readmeSummarizer: ReadmeSummarizer;
}

class FilesystemProjectScanner implements ProjectScanner {
  public constructor(private readonly dependencies: ScannerDependencies) {}

  public async scan(
    root: string,
    options?: ScannerOptions
  ): Promise<readonly ProjectCatalogEntry[]> {
    const ignoredDirectoryNames = new Set<string>(CATALOG_IGNORED_DIRECTORIES);
    for (const realmExclusion of options?.excludeRealmDirectories ?? this.defaultRealmExclusions()) {
      ignoredDirectoryNames.add(realmExclusion);
    }

    let topLevelEntries: import("node:fs").Dirent[];
    try {
      topLevelEntries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      console.error(`scanner: failed to read root ${root}`, error);
      return [];
    }

    const projectFolders = topLevelEntries.filter((entry) => {
      if (!entry.isDirectory()) {
        return false;
      }
      if (ignoredDirectoryNames.has(entry.name)) {
        return false;
      }
      // Hidden folders at the top level (e.g. `.config`) are not user
      // projects.
      if (entry.name.startsWith(".")) {
        return false;
      }
      return true;
    });

    const entries: ProjectCatalogEntry[] = [];
    for (const folder of projectFolders) {
      const absolutePath = path.join(root, folder.name);
      try {
        const entry = await this.buildCatalogEntry(absolutePath, folder.name, options);
        entries.push(entry);
      } catch (error) {
        console.error(
          `scanner: failed to build catalog entry for ${absolutePath}`,
          error
        );
      }
    }

    return entries;
  }

  private async buildCatalogEntry(
    absolutePath: string,
    folderName: string,
    options: ScannerOptions | undefined
  ): Promise<ProjectCatalogEntry> {
    const [gitState, stack, metrics, devActions, readmeSummary] = await Promise.all([
      this.dependencies.gitStateDetector.detect(absolutePath),
      this.dependencies.stackDetector.detect(absolutePath),
      this.dependencies.metricsCounter.count(
        absolutePath,
        options?.maxDepth !== undefined ? { maxDepth: options.maxDepth } : undefined
      ),
      this.dependencies.devCommandParser.parse(absolutePath),
      this.dependencies.readmeSummarizer.summarize(absolutePath)
    ]);

    const localUrls = await this.dependencies.localUrlDetector.detect(absolutePath, devActions);

    const lifecycle: ProjectLifecycleState = "selected";

    return {
      id: this.stableProjectId(absolutePath),
      name: folderName,
      absolutePath,
      stack,
      gitState,
      metrics,
      readmeSummary,
      devActions,
      localUrls,
      lifecycle
    };
  }

  private stableProjectId(absolutePath: string): string {
    const hash = createHash("sha1");
    const normalized = absolutePath.split(path.sep).join("/").toLowerCase();
    hash.update(normalized);
    return `proj-${hash.digest("hex").slice(0, 16)}`;
  }

  private defaultRealmExclusions(): readonly string[] {
    // Andromeda's own app-data realms must never appear as user projects when
    // the app data root happens to live under `C:\Users\gabeb\projects`. The
    // scanner is independent of the resolver, so we exclude the realm
    // directory *names* on principle.
    return Object.values(andromedaAppDataPolicy.realmDirectories);
  }
}

export function createProjectScanner(): ProjectScanner {
  return new FilesystemProjectScanner({
    gitStateDetector: createGitStateDetector(),
    stackDetector: createStackDetector(),
    metricsCounter: createMetricsCounter(),
    devCommandParser: createDevCommandParser(),
    localUrlDetector: createLocalUrlDetector(),
    readmeSummarizer: createReadmeSummarizer()
  });
}
