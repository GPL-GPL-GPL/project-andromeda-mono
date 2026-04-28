import path from "node:path";
import process from "node:process";

import { runDeploy, SPEC_FORMAT_RULES } from "./deployer/index.js";
import type { DeployOptions } from "./deployer/orchestrator.js";

interface ParsedArgs {
  readonly specPath?: string;
  readonly dryRun: boolean;
  readonly forceReset: boolean;
  readonly keepWorktrees: boolean;
  readonly quiet: boolean;
  readonly runTests: boolean;
  readonly maxParallel: number;
  readonly resumeFromWave: number;
  readonly only?: readonly string[];
  readonly integrationBranch?: string;
  readonly model?: string;
  readonly formatHelp: boolean;
  readonly help: boolean;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  let specPath: string | undefined;
  let dryRun = false;
  let forceReset = false;
  let keepWorktrees = false;
  let quiet = false;
  let runTests = false;
  let maxParallel = 4;
  let resumeFromWave = 0;
  let only: readonly string[] | undefined;
  let integrationBranch: string | undefined;
  let model: string | undefined;
  let formatHelp = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--force-reset") forceReset = true;
    else if (arg === "--keep-worktrees") keepWorktrees = true;
    else if (arg === "--quiet") quiet = true;
    else if (arg === "--run-tests") runTests = true;
    else if (arg === "--format-help") formatHelp = true;
    else if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--max-parallel") {
      i += 1;
      maxParallel = Math.max(1, Number(argv[i] ?? 4));
    } else if (arg === "--resume-from-wave") {
      i += 1;
      resumeFromWave = Math.max(0, Number(argv[i] ?? 0));
    } else if (arg === "--only") {
      i += 1;
      const v = argv[i] ?? "";
      only = v.split(",").map((s) => s.trim()).filter(Boolean);
    } else if (arg === "--integration-branch") {
      i += 1;
      integrationBranch = argv[i];
    } else if (arg === "--model") {
      i += 1;
      model = argv[i];
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else if (!specPath) {
      specPath = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  return {
    ...(specPath !== undefined ? { specPath } : {}),
    dryRun,
    forceReset,
    keepWorktrees,
    quiet,
    runTests,
    maxParallel,
    resumeFromWave,
    ...(only !== undefined ? { only } : {}),
    ...(integrationBranch !== undefined ? { integrationBranch } : {}),
    ...(model !== undefined ? { model } : {}),
    formatHelp,
    help
  };
}

function printUsage(): void {
  process.stdout.write(
    [
      "Usage: deploy-spec <spec.md> [flags]",
      "",
      "Flags:",
      "  --dry-run                Parse + print waves, exit. No git, no SDK.",
      "  --only <id>[,<id>...]    Run subset of lanes (skips DAG safety).",
      "  --resume-from-wave <N>   Skip waves 0..N-1.",
      "  --force-reset            Nuke pre-existing lane-<id> worktrees / branches.",
      "  --keep-worktrees         Don't clean successful worktrees post-merge.",
      "  --quiet                  Suppress per-lane stdout streaming.",
      "  --integration-branch <name>  Override default deployer/run-<ts>.",
      "  --max-parallel <N>       Cap concurrency within a wave (default 4).",
      "  --run-tests              Add `vitest run` to validation gates.",
      "  --model <id>             Override the model used per lane.",
      "  --format-help            Print the spec format rules and exit.",
      "  --help, -h               Show this usage."
    ].join("\n") + "\n"
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    printUsage();
    return;
  }
  if (args.formatHelp) {
    process.stdout.write(SPEC_FORMAT_RULES + "\n");
    return;
  }
  if (!args.specPath) {
    process.stderr.write("error: missing spec path. See `--help`.\n");
    process.exitCode = 2;
    return;
  }

  const repoRoot = process.env["REPO_ROOT"] ?? process.cwd();
  const specPath = path.resolve(repoRoot, args.specPath);

  const options: DeployOptions = {
    specPath,
    repoRoot,
    dryRun: args.dryRun,
    forceReset: args.forceReset,
    keepWorktrees: args.keepWorktrees,
    quiet: args.quiet,
    runTests: args.runTests,
    maxParallel: args.maxParallel,
    resumeFromWave: args.resumeFromWave,
    ...(args.only !== undefined ? { only: args.only } : {}),
    ...(args.integrationBranch !== undefined
      ? { integrationBranch: args.integrationBranch }
      : {}),
    ...(args.model !== undefined ? { model: args.model } : {})
  };

  const summary = await runDeploy(options);
  if (!summary.succeeded && !options.dryRun) {
    process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  const e = err as Error;
  process.stderr.write(`deploy-spec failed: ${e.message ?? String(err)}\n`);
  if (e.stack) process.stderr.write(e.stack + "\n");
  process.exitCode = 1;
});
