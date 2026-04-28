#!/usr/bin/env node
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const entry = "scripts/deploy-spec.runner.ts";

const tsxCli = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");

const child = spawn(
  process.execPath,
  [tsxCli, entry, ...process.argv.slice(2)],
  {
    cwd: repoRoot,
    stdio: "inherit",
    shell: false,
    env: { ...process.env, REPO_ROOT: repoRoot }
  }
);

child.on("close", (code) => {
  process.exit(code ?? 1);
});

child.on("error", (err) => {
  process.stderr.write(`failed to launch tsx (${tsxCli}): ${err.message}\n`);
  process.exit(1);
});
