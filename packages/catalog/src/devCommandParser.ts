import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { DevAction, LocalUrl } from "@andromeda/shared/domain/types";

export interface DevCommandParser {
  parse(absoluteProjectPath: string): Promise<readonly DevAction[]>;
}

export interface LocalUrlDetector {
  detect(
    absoluteProjectPath: string,
    devActions: readonly DevAction[]
  ): Promise<readonly LocalUrl[]>;
}

/**
 * Common script names treated as runnable dev commands. Anything else listed
 * in `package.json#scripts` is ignored — Andromeda is opinionated here, since
 * the catalog UI surfaces dev actions and arbitrary helper scripts (e.g.
 * `prepublishOnly`) should not appear there.
 */
const DEV_SCRIPT_NAMES: ReadonlySet<string> = new Set([
  "dev",
  "develop",
  "start",
  "serve",
  "preview",
  "watch",
  "storybook",
  "docs",
  "test",
  "test:watch",
  "lint",
  "typecheck",
  "build"
]);

const PACKAGE_JSON_FILENAME = "package.json";

interface PackageJsonScripts {
  readonly scripts?: Record<string, unknown>;
  readonly packageManager?: unknown;
}

class PackageJsonDevCommandParser implements DevCommandParser {
  public async parse(absoluteProjectPath: string): Promise<readonly DevAction[]> {
    const packageJsonPath = path.join(absoluteProjectPath, PACKAGE_JSON_FILENAME);

    let raw: string;
    try {
      raw = await readFile(packageJsonPath, "utf8");
    } catch {
      return [];
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      console.error(`devCommandParser: failed to parse ${packageJsonPath}`, error);
      return [];
    }

    if (typeof parsed !== "object" || parsed === null) {
      return [];
    }

    const { scripts, packageManager } = parsed as PackageJsonScripts;
    if (typeof scripts !== "object" || scripts === null) {
      return [];
    }

    const runner = this.detectRunner(packageManager);
    const actions: DevAction[] = [];

    for (const [scriptName, scriptValue] of Object.entries(scripts)) {
      if (typeof scriptValue !== "string") {
        continue;
      }
      if (!DEV_SCRIPT_NAMES.has(scriptName)) {
        continue;
      }

      actions.push({
        id: this.stableId(absoluteProjectPath, scriptName),
        label: this.formatLabel(scriptName),
        command: [runner, "run", scriptName],
        workingDirectory: absoluteProjectPath
      });
    }

    return actions;
  }

  private detectRunner(packageManagerField: unknown): string {
    if (typeof packageManagerField === "string") {
      const lowered = packageManagerField.toLowerCase();
      if (lowered.startsWith("pnpm")) {
        return "pnpm";
      }
      if (lowered.startsWith("yarn")) {
        return "yarn";
      }
      if (lowered.startsWith("bun")) {
        return "bun";
      }
    }
    return "npm";
  }

  private formatLabel(scriptName: string): string {
    // "test:watch" -> "Test: Watch"; "dev" -> "Dev".
    return scriptName
      .split(/[:\-_]/)
      .filter((part) => part.length > 0)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join(" ");
  }

  private stableId(absoluteProjectPath: string, scriptName: string): string {
    const hash = createHash("sha1");
    // Normalize path separators so the same project produces the same id on
    // Windows and POSIX runs.
    const normalizedPath = absoluteProjectPath.split(path.sep).join("/").toLowerCase();
    hash.update(`${normalizedPath}:${scriptName}`);
    return `dev-action-${hash.digest("hex").slice(0, 16)}`;
  }
}

const LOCALHOST_URL_PATTERN =
  /\b(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|::1)(?::(\d{2,5}))(\/[^\s"'`)]*)?/gi;
const PORT_FLAG_PATTERN = /(?:^|\s)(?:--port[= ]|-p[= ]?)(\d{2,5})\b/g;

const VITE_CONFIG_FILES: readonly string[] = [
  "vite.config.ts",
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cjs",
  "electron.vite.config.ts",
  "electron.vite.config.js"
];
const NEXT_CONFIG_FILES: readonly string[] = ["next.config.ts", "next.config.js", "next.config.mjs"];

class LocalhostUrlDetector implements LocalUrlDetector {
  public async detect(
    absoluteProjectPath: string,
    devActions: readonly DevAction[]
  ): Promise<readonly LocalUrl[]> {
    const ports = new Set<number>();
    const urls = new Map<string, LocalUrl>();

    for (const action of devActions) {
      const commandString = action.command.join(" ");

      for (const match of commandString.matchAll(LOCALHOST_URL_PATTERN)) {
        const portText = match[1];
        if (portText === undefined) {
          continue;
        }
        const port = Number.parseInt(portText, 10);
        if (Number.isFinite(port)) {
          ports.add(port);
        }
      }

      for (const match of commandString.matchAll(PORT_FLAG_PATTERN)) {
        const portText = match[1];
        if (portText === undefined) {
          continue;
        }
        const port = Number.parseInt(portText, 10);
        if (Number.isFinite(port)) {
          ports.add(port);
        }
      }
    }

    await this.collectPortsFromConfigs(absoluteProjectPath, ports);

    for (const port of ports) {
      const href = `http://localhost:${port}`;
      if (!urls.has(href)) {
        urls.set(href, {
          label: `Localhost:${port}`,
          href,
          source: "detected"
        });
      }
    }

    return Array.from(urls.values());
  }

  private async collectPortsFromConfigs(
    absoluteProjectPath: string,
    ports: Set<number>
  ): Promise<void> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(absoluteProjectPath, { withFileTypes: true });
    } catch {
      return;
    }

    const lowercaseFiles = new Map<string, string>();
    for (const entry of entries) {
      if (entry.isFile()) {
        lowercaseFiles.set(entry.name.toLowerCase(), entry.name);
      }
    }

    const candidateConfigs = [...VITE_CONFIG_FILES, ...NEXT_CONFIG_FILES];
    for (const candidate of candidateConfigs) {
      const actual = lowercaseFiles.get(candidate.toLowerCase());
      if (actual === undefined) {
        continue;
      }
      const fullPath = path.join(absoluteProjectPath, actual);
      let raw: string;
      try {
        raw = await readFile(fullPath, "utf8");
      } catch (error) {
        console.error(`localUrlDetector: failed to read ${fullPath}`, error);
        continue;
      }

      this.extractPortsFromConfigSource(raw, ports);
    }
  }

  private extractPortsFromConfigSource(source: string, ports: Set<number>): void {
    // Match `port: 5173`, `port = 5173`, or `port: "5173"` shapes that show up
    // in vite/next configs without trying to be a full JS parser.
    const portFieldPattern = /\bport\s*[:=]\s*["']?(\d{2,5})["']?/g;
    for (const match of source.matchAll(portFieldPattern)) {
      const portText = match[1];
      if (portText === undefined) {
        continue;
      }
      const port = Number.parseInt(portText, 10);
      if (Number.isFinite(port) && port > 0 && port < 65536) {
        ports.add(port);
      }
    }

    // Also pick up any localhost URL literals that authors hardcode in
    // comments/strings inside the config.
    for (const match of source.matchAll(LOCALHOST_URL_PATTERN)) {
      const portText = match[1];
      if (portText === undefined) {
        continue;
      }
      const port = Number.parseInt(portText, 10);
      if (Number.isFinite(port)) {
        ports.add(port);
      }
    }
  }
}

export function createDevCommandParser(): DevCommandParser {
  return new PackageJsonDevCommandParser();
}

export function createLocalUrlDetector(): LocalUrlDetector {
  return new LocalhostUrlDetector();
}
