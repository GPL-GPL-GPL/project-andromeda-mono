import { execFileSync, type ExecFileSyncOptions } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * The color-check script walks the *current working directory*, so we must
 * spawn it inside an isolated tmp project where we control the file tree.
 * Each test creates a fresh tmp project, drops a single source file inside
 * src/renderer/<file>.ts, copies the script in, and invokes node against the
 * copied script with cwd set to the tmp project.
 */

const repoRoot = path.resolve(__dirname, "..", "..");
const scriptSourcePath = path.join(repoRoot, "scripts", "check-hardcoded-visuals.mjs");

let tmpProjectRoot: string | null = null;

function setupTmpProject(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "andromeda-color-check-"));
  mkdirSync(path.join(dir, "scripts"), { recursive: true });
  mkdirSync(path.join(dir, "src", "renderer"), { recursive: true });
  // Copy the script so the path resolution inside the script (it dedups
  // `scripts/check-hardcoded-visuals.mjs` from violations) lines up.
  const scriptCopy = path.join(dir, "scripts", "check-hardcoded-visuals.mjs");
  // Re-read + write rather than fs.copy to avoid a stat dependency.
  const fsModule = require("node:fs") as typeof import("node:fs");
  const scriptText = fsModule.readFileSync(scriptSourcePath, "utf8");
  writeFileSync(scriptCopy, scriptText);
  return dir;
}

function runScriptInProject(projectDir: string): {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
} {
  const options: ExecFileSyncOptions = {
    cwd: projectDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  };
  try {
    const stdout = execFileSync(
      process.execPath,
      ["scripts/check-hardcoded-visuals.mjs"],
      options
    ) as string;
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & {
      status?: number | null;
      stdout?: Buffer | string;
      stderr?: Buffer | string;
    };
    const status = typeof e.status === "number" ? e.status : 1;
    const stdout =
      typeof e.stdout === "string" ? e.stdout : e.stdout?.toString("utf8") ?? "";
    const stderr =
      typeof e.stderr === "string" ? e.stderr : e.stderr?.toString("utf8") ?? "";
    return { status, stdout, stderr };
  }
}

beforeEach(() => {
  tmpProjectRoot = setupTmpProject();
});

afterEach(() => {
  if (tmpProjectRoot !== null) {
    rmSync(tmpProjectRoot, { recursive: true, force: true });
    tmpProjectRoot = null;
  }
});

describe("scripts/check-hardcoded-visuals.mjs property-assignment heuristic", () => {
  it("FAILS when a property assignment uses a hex color literal in a non-tokens file", () => {
    if (tmpProjectRoot === null) {
      throw new Error("tmp project not initialized");
    }
    // A property assignment with a hex literal should be flagged because the
    // RHS is the actual color value — exactly the case we want to keep flagging.
    writeFileSync(
      path.join(tmpProjectRoot, "src", "renderer", "bad.ts"),
      `export function paint(material: { color: string }): void {\n` +
        `  material.color = "#ff00aa";\n` +
        `}\n`
    );
    const result = runScriptInProject(tmpProjectRoot);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("hex color literal");
    expect(result.stderr).toContain("#ff00aa");
  });

  it("PASSES when the property name itself is the matched literal (e.g. material.transparent = true)", () => {
    if (tmpProjectRoot === null) {
      throw new Error("tmp project not initialized");
    }
    // The widening must recognize that `transparent` here is the property name
    // half of an `obj.prop = value` assignment, not a CSS color literal.
    writeFileSync(
      path.join(tmpProjectRoot, "src", "renderer", "ok.ts"),
      `export function configure(material: { transparent: boolean }): void {\n` +
        `  material.transparent = true;\n` +
        `}\n`
    );
    const result = runScriptInProject(tmpProjectRoot);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });
});
