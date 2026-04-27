import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { ProjectStackSummary } from "@andromeda/shared/domain/types";

export interface StackDetectorInputs {
  readonly packageJsonPath: string | null;
  readonly pyprojectPath: string | null;
  readonly cargoTomlPath: string | null;
  readonly readmePath: string | null;
  readonly lockfilePaths: readonly string[];
  readonly sourceFilePaths: readonly string[];
}

export interface StackDetector {
  detect(absoluteProjectPath: string): Promise<ProjectStackSummary>;
}

const LOCKFILE_NAMES: ReadonlySet<string> = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "bun.lock",
  "poetry.lock",
  "uv.lock",
  "Pipfile.lock",
  "Cargo.lock",
  "composer.lock",
  "Gemfile.lock",
  "go.sum",
  "mix.lock"
]);

const README_NAMES: ReadonlySet<string> = new Set([
  "readme.md",
  "readme.rst",
  "readme.txt",
  "readme"
]);

/**
 * Map from lowercased file extension to the canonical language label.
 *
 * Kept narrower than `metricsCounter`'s map: stack detection wants the small
 * set of language labels we actually display in the catalog, not every code
 * extension under the sun.
 */
const SOURCE_EXTENSION_LANGUAGES: Readonly<Record<string, string>> = Object.freeze({
  ts: "TypeScript",
  tsx: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  py: "Python",
  rs: "Rust",
  go: "Go",
  java: "Java",
  kt: "Kotlin",
  swift: "Swift",
  c: "C",
  h: "C",
  cpp: "C++",
  cc: "C++",
  cxx: "C++",
  cs: "C#",
  rb: "Ruby",
  php: "PHP",
  ex: "Elixir",
  exs: "Elixir",
  scala: "Scala",
  hs: "Haskell",
  lua: "Lua",
  dart: "Dart",
  vue: "Vue",
  svelte: "Svelte",
  astro: "Astro"
});

/**
 * Number of source files we sample (not all under noUncheckedIndexedAccess —
 * we materialize a subset to keep the histogram cheap). Large repos are
 * dominated by their first-thousand source files for stack purposes.
 */
const SOURCE_FILE_SAMPLE_LIMIT = 1024;

/**
 * Maximum recursion depth for the source-file sampler. Stack detection only
 * needs a representative sample, not a full walk.
 */
const SOURCE_FILE_SAMPLE_DEPTH = 4;

const IGNORED_DIRECTORY_NAMES: ReadonlySet<string> = new Set([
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
]);

const FRAMEWORK_PACKAGE_HINTS: ReadonlyArray<readonly [string, string]> = [
  ["next", "Next.js"],
  ["react", "React"],
  ["react-dom", "React"],
  ["@react-three/fiber", "React Three Fiber"],
  ["three", "Three.js"],
  ["vue", "Vue"],
  ["nuxt", "Nuxt"],
  ["svelte", "Svelte"],
  ["@sveltejs/kit", "SvelteKit"],
  ["solid-js", "SolidJS"],
  ["@angular/core", "Angular"],
  ["express", "Express"],
  ["fastify", "Fastify"],
  ["koa", "Koa"],
  ["nest", "NestJS"],
  ["@nestjs/core", "NestJS"],
  ["electron", "Electron"],
  ["electron-vite", "Electron"],
  ["vite", "Vite"],
  ["webpack", "Webpack"],
  ["esbuild", "esbuild"],
  ["rollup", "Rollup"],
  ["astro", "Astro"],
  ["remix", "Remix"]
];

const PY_FRAMEWORK_HINTS: ReadonlyArray<readonly [string, string]> = [
  ["fastapi", "FastAPI"],
  ["flask", "Flask"],
  ["django", "Django"],
  ["starlette", "Starlette"],
  ["pyramid", "Pyramid"],
  ["tornado", "Tornado"],
  ["sanic", "Sanic"],
  ["pydantic", "Pydantic"]
];

const PY_RUNTIME_HINTS: ReadonlyArray<readonly [string, string]> = [
  ["uvicorn", "Uvicorn"],
  ["gunicorn", "Gunicorn"],
  ["hypercorn", "Hypercorn"]
];

interface PackageJsonShape {
  readonly dependencies?: Record<string, unknown>;
  readonly devDependencies?: Record<string, unknown>;
  readonly peerDependencies?: Record<string, unknown>;
  readonly optionalDependencies?: Record<string, unknown>;
  readonly engines?: Record<string, unknown>;
  readonly packageManager?: unknown;
}

class HeuristicStackDetector implements StackDetector {
  public async detect(absoluteProjectPath: string): Promise<ProjectStackSummary> {
    const inputs = await this.collectInputs(absoluteProjectPath);

    const languages = new Set<string>();
    const frameworks = new Set<string>();
    const packageManagers = new Set<string>();
    const runtimes = new Set<string>();

    if (inputs.packageJsonPath !== null) {
      languages.add("JavaScript");
      await this.applyPackageJson(inputs.packageJsonPath, {
        languages,
        frameworks,
        packageManagers,
        runtimes
      });
    }

    if (inputs.pyprojectPath !== null) {
      languages.add("Python");
      await this.applyPyproject(inputs.pyprojectPath, {
        frameworks,
        packageManagers,
        runtimes
      });
    }

    if (inputs.cargoTomlPath !== null) {
      languages.add("Rust");
      packageManagers.add("cargo");
      runtimes.add("Rust");
    }

    for (const lockfile of inputs.lockfilePaths) {
      const baseName = path.basename(lockfile).toLowerCase();
      switch (baseName) {
        case "package-lock.json":
          packageManagers.add("npm");
          break;
        case "yarn.lock":
          packageManagers.add("yarn");
          break;
        case "pnpm-lock.yaml":
          packageManagers.add("pnpm");
          break;
        case "bun.lockb":
        case "bun.lock":
          packageManagers.add("bun");
          break;
        case "poetry.lock":
          packageManagers.add("poetry");
          break;
        case "uv.lock":
          packageManagers.add("uv");
          break;
        case "pipfile.lock":
          packageManagers.add("pipenv");
          break;
        case "cargo.lock":
          packageManagers.add("cargo");
          break;
        case "composer.lock":
          packageManagers.add("composer");
          break;
        case "gemfile.lock":
          packageManagers.add("bundler");
          break;
        case "go.sum":
          packageManagers.add("go modules");
          break;
        case "mix.lock":
          packageManagers.add("hex");
          break;
        default:
          break;
      }
    }

    if (inputs.readmePath !== null) {
      const readmeLanguages = await this.applyReadme(inputs.readmePath);
      for (const language of readmeLanguages) {
        languages.add(language);
      }
    }

    for (const sourceFile of inputs.sourceFilePaths) {
      const extension = this.normalizedExtension(path.basename(sourceFile));
      if (extension === null) {
        continue;
      }
      const language = SOURCE_EXTENSION_LANGUAGES[extension];
      if (language !== undefined) {
        languages.add(language);
      }
    }

    return {
      languages: Object.freeze([...languages].sort((a, b) => a.localeCompare(b))),
      frameworks: Object.freeze([...frameworks].sort((a, b) => a.localeCompare(b))),
      packageManagers: Object.freeze([...packageManagers].sort((a, b) => a.localeCompare(b))),
      runtimes: Object.freeze([...runtimes].sort((a, b) => a.localeCompare(b)))
    };
  }

  private async collectInputs(absoluteProjectPath: string): Promise<StackDetectorInputs> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(absoluteProjectPath, { withFileTypes: true });
    } catch (error) {
      console.error(`stackDetector: failed to read ${absoluteProjectPath}`, error);
      return {
        packageJsonPath: null,
        pyprojectPath: null,
        cargoTomlPath: null,
        readmePath: null,
        lockfilePaths: [],
        sourceFilePaths: []
      };
    }

    let packageJsonPath: string | null = null;
    let pyprojectPath: string | null = null;
    let cargoTomlPath: string | null = null;
    let readmePath: string | null = null;
    const lockfilePaths: string[] = [];

    for (const entry of entries) {
      if (!entry.isFile()) {
        continue;
      }
      const lowered = entry.name.toLowerCase();
      const fullPath = path.join(absoluteProjectPath, entry.name);

      if (lowered === "package.json") {
        packageJsonPath = fullPath;
      } else if (lowered === "pyproject.toml") {
        pyprojectPath = fullPath;
      } else if (lowered === "cargo.toml") {
        cargoTomlPath = fullPath;
      } else if (README_NAMES.has(lowered)) {
        if (readmePath === null) {
          readmePath = fullPath;
        }
      } else if (LOCKFILE_NAMES.has(entry.name) || LOCKFILE_NAMES.has(lowered)) {
        lockfilePaths.push(fullPath);
      }
    }

    const sourceFilePaths: string[] = [];
    await this.collectSourceSample(absoluteProjectPath, 0, sourceFilePaths);

    return {
      packageJsonPath,
      pyprojectPath,
      cargoTomlPath,
      readmePath,
      lockfilePaths,
      sourceFilePaths
    };
  }

  private async collectSourceSample(
    directory: string,
    depth: number,
    accumulator: string[]
  ): Promise<void> {
    if (accumulator.length >= SOURCE_FILE_SAMPLE_LIMIT) {
      return;
    }
    if (depth > SOURCE_FILE_SAMPLE_DEPTH) {
      return;
    }

    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (accumulator.length >= SOURCE_FILE_SAMPLE_LIMIT) {
        return;
      }

      if (entry.isSymbolicLink()) {
        continue;
      }

      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORY_NAMES.has(entry.name)) {
          continue;
        }
        await this.collectSourceSample(path.join(directory, entry.name), depth + 1, accumulator);
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      const extension = this.normalizedExtension(entry.name);
      if (extension !== null && SOURCE_EXTENSION_LANGUAGES[extension] !== undefined) {
        accumulator.push(path.join(directory, entry.name));
      }
    }
  }

  private async applyPackageJson(
    packageJsonPath: string,
    sinks: {
      languages: Set<string>;
      frameworks: Set<string>;
      packageManagers: Set<string>;
      runtimes: Set<string>;
    }
  ): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(packageJsonPath, "utf8");
    } catch (error) {
      console.error(`stackDetector: failed to read ${packageJsonPath}`, error);
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      console.error(`stackDetector: failed to parse ${packageJsonPath}`, error);
      return;
    }

    if (typeof parsed !== "object" || parsed === null) {
      return;
    }
    const pkg = parsed as PackageJsonShape;

    const allDependencyNames = new Set<string>();
    for (const bag of [
      pkg.dependencies,
      pkg.devDependencies,
      pkg.peerDependencies,
      pkg.optionalDependencies
    ]) {
      if (typeof bag !== "object" || bag === null) {
        continue;
      }
      for (const dependencyName of Object.keys(bag)) {
        allDependencyNames.add(dependencyName);
      }
    }

    if (allDependencyNames.has("typescript")) {
      sinks.languages.add("TypeScript");
    }

    for (const [packageName, frameworkLabel] of FRAMEWORK_PACKAGE_HINTS) {
      if (allDependencyNames.has(packageName)) {
        sinks.frameworks.add(frameworkLabel);
      }
    }

    if (typeof pkg.engines === "object" && pkg.engines !== null) {
      if (typeof pkg.engines["node"] === "string") {
        sinks.runtimes.add("Node.js");
      }
      if (typeof pkg.engines["bun"] === "string") {
        sinks.runtimes.add("Bun");
      }
      if (typeof pkg.engines["deno"] === "string") {
        sinks.runtimes.add("Deno");
      }
    } else {
      sinks.runtimes.add("Node.js");
    }

    if (typeof pkg.packageManager === "string") {
      const lowered = pkg.packageManager.toLowerCase();
      if (lowered.startsWith("pnpm")) {
        sinks.packageManagers.add("pnpm");
      } else if (lowered.startsWith("yarn")) {
        sinks.packageManagers.add("yarn");
      } else if (lowered.startsWith("bun")) {
        sinks.packageManagers.add("bun");
      } else if (lowered.startsWith("npm")) {
        sinks.packageManagers.add("npm");
      }
    }
  }

  private async applyPyproject(
    pyprojectPath: string,
    sinks: {
      frameworks: Set<string>;
      packageManagers: Set<string>;
      runtimes: Set<string>;
    }
  ): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(pyprojectPath, "utf8");
    } catch (error) {
      console.error(`stackDetector: failed to read ${pyprojectPath}`, error);
      return;
    }

    sinks.runtimes.add("Python");

    if (/\[tool\.poetry\b/i.test(raw)) {
      sinks.packageManagers.add("poetry");
    }
    if (/\[tool\.uv\b/i.test(raw)) {
      sinks.packageManagers.add("uv");
    }
    if (/\[tool\.hatch\b/i.test(raw)) {
      sinks.packageManagers.add("hatch");
    }
    if (/\[tool\.pdm\b/i.test(raw)) {
      sinks.packageManagers.add("pdm");
    }
    if (/\[tool\.rye\b/i.test(raw)) {
      sinks.packageManagers.add("rye");
    }
    if (
      sinks.packageManagers.size === 0 &&
      /\[build-system\][\s\S]*setuptools/i.test(raw)
    ) {
      sinks.packageManagers.add("pip");
    }
    // Default fallback so callers don't see an empty pm list when only
    // `[project]` is declared (PEP 621).
    if (sinks.packageManagers.size === 0) {
      sinks.packageManagers.add("pip");
    }

    const lowered = raw.toLowerCase();
    for (const [token, framework] of PY_FRAMEWORK_HINTS) {
      if (lowered.includes(token)) {
        sinks.frameworks.add(framework);
      }
    }
    for (const [token, runtime] of PY_RUNTIME_HINTS) {
      if (lowered.includes(token)) {
        sinks.runtimes.add(runtime);
      }
    }
  }

  private async applyReadme(readmePath: string): Promise<readonly string[]> {
    let raw: string;
    try {
      raw = await readFile(readmePath, "utf8");
    } catch {
      return [];
    }

    const headerLines = raw
      .split(/\r?\n/)
      .filter((line) => line.startsWith("#"))
      .slice(0, 8)
      .join(" ")
      .toLowerCase();

    const detected: string[] = [];
    if (/\btypescript\b/.test(headerLines)) {
      detected.push("TypeScript");
    }
    if (/\bjavascript\b/.test(headerLines)) {
      detected.push("JavaScript");
    }
    if (/\bpython\b/.test(headerLines)) {
      detected.push("Python");
    }
    if (/\brust\b/.test(headerLines)) {
      detected.push("Rust");
    }
    if (/\bgo(?:lang)?\b/.test(headerLines)) {
      detected.push("Go");
    }
    return detected;
  }

  private normalizedExtension(fileName: string): string | null {
    const lastDotIndex = fileName.lastIndexOf(".");
    if (lastDotIndex <= 0 || lastDotIndex === fileName.length - 1) {
      return null;
    }
    return fileName.slice(lastDotIndex + 1).toLowerCase();
  }
}

export function createStackDetector(): StackDetector {
  return new HeuristicStackDetector();
}
