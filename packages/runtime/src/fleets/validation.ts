import { spawn } from "node:child_process";

export interface ValidationResult {
  readonly ok: boolean;
  readonly gate: string;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ValidationOptions {
  readonly worktreePath: string;
  readonly runTests: boolean;
}

export async function runValidationGates(
  options: ValidationOptions
): Promise<readonly ValidationResult[]> {
  const results: ValidationResult[] = [];

  results.push(
    await runCommand(
      "typecheck",
      "npx",
      ["tsc", "--noEmit", "-p", "tsconfig.json"],
      options.worktreePath
    )
  );

  results.push(
    await runCommand(
      "color-check",
      "node",
      ["scripts/check-hardcoded-visuals.mjs"],
      options.worktreePath
    )
  );

  if (options.runTests) {
    results.push(
      await runCommand(
        "vitest",
        "npx",
        ["vitest", "run"],
        options.worktreePath
      )
    );
  }

  return results;
}

function runCommand(
  gate: string,
  cmd: string,
  args: readonly string[],
  cwd: string
): Promise<ValidationResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, shell: process.platform === "win32" });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b: Buffer) => {
      stdout += b.toString("utf8");
    });
    child.stderr.on("data", (b: Buffer) => {
      stderr += b.toString("utf8");
    });
    child.on("close", (code) => {
      resolve({ gate, ok: code === 0, stdout, stderr });
    });
    child.on("error", (err) => {
      resolve({ gate, ok: false, stdout, stderr: stderr + err.message });
    });
  });
}
