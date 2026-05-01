#!/usr/bin/env tsx
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { assessWorkflowVersion, buildAtlasCorpus, writeAtlasArtifacts } from "./corpus";
import { ingestMarkdownWorkflow } from "./ingest";

interface ParsedArgs {
  readonly command: string;
  readonly positional: readonly string[];
  readonly flags: Record<string, string>;
}

async function main(argv: readonly string[]): Promise<void> {
  const args = parseArgs(argv);

  if (args.command === "ingest-md") {
    await commandIngestMarkdown(args);
    return;
  }

  if (args.command === "audit") {
    await commandAudit(args);
    return;
  }

  if (args.command === "build-corpus") {
    await commandBuildCorpus(args);
    return;
  }

  if (args.command === "build-index") {
    await commandBuildIndex(args);
    return;
  }

  printUsage();
  process.exitCode = args.command.length === 0 ? 0 : 1;
}

async function commandIngestMarkdown(args: ParsedArgs): Promise<void> {
  const markdownPath = args.positional[0];
  const outDir = requireFlag(args, "out");
  const workflowId = requireFlag(args, "workflow-id");
  const title = requireFlag(args, "title");
  const version = requireFlag(args, "version");

  if (markdownPath === undefined) {
    throw new Error("ingest-md requires a markdown path.");
  }

  const ingestOptions = {
    markdown: await readFile(resolveUserPath(markdownPath), "utf8"),
    outDir: resolveUserPath(outDir),
    workflowId,
    title,
    version,
    ...(args.flags["owner"] !== undefined ? { owner: args.flags["owner"] } : {}),
    ...(args.flags["domain"] !== undefined ? { domain: args.flags["domain"] } : {})
  };

  const manifest = await ingestMarkdownWorkflow({
    ...ingestOptions
  });

  console.log(`Ingested ${manifest.workflowId}@${manifest.currentVersion} into ${ingestOptions.outDir}`);
}

async function commandAudit(args: ParsedArgs): Promise<void> {
  const workflowDir = args.positional[0];
  if (workflowDir === undefined) {
    throw new Error("audit requires a workflow directory.");
  }

  const assessment = await assessWorkflowVersion(resolveUserPath(workflowDir));
  const summary = {
    workflowId: assessment.workflowId,
    versionId: assessment.versionId,
    findings: assessment.findings
  };
  console.log(JSON.stringify(summary, null, 2));
  process.exitCode = assessment.findings.some((finding) => finding.severity === "error") ? 1 : 0;
}

async function commandBuildCorpus(args: ParsedArgs): Promise<void> {
  const workflowRoot = args.positional[0];
  const outPath = requireFlag(args, "out");
  if (workflowRoot === undefined) {
    throw new Error("build-corpus requires a workflow root.");
  }

  const resolvedOutPath = resolveUserPath(outPath);
  const corpus = await buildAtlasCorpus(resolveUserPath(workflowRoot));
  await mkdir(path.dirname(resolvedOutPath), { recursive: true });
  await writeFile(resolvedOutPath, `${JSON.stringify(corpus, null, 2)}\n`, "utf8");
  console.log(`Wrote ${corpus.workflows.length} workflow(s) to ${resolvedOutPath}`);
}

async function commandBuildIndex(args: ParsedArgs): Promise<void> {
  const workflowRoot = args.positional[0];
  const outDir = requireFlag(args, "out-dir");
  if (workflowRoot === undefined) {
    throw new Error("build-index requires a workflow root.");
  }

  const resolvedOutDir = resolveUserPath(outDir);
  const result = await writeAtlasArtifacts(resolveUserPath(workflowRoot), resolvedOutDir);
  console.log(
    `Wrote ${result.index.workflows.length} workflow(s) and ${result.artifactPaths.length} artifact(s) to ${resolvedOutDir}`
  );
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const [command = "", ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string> = {};

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }

    const key = arg.slice(2);
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`Flag --${key} requires a value.`);
    }
    flags[key] = value;
    index += 1;
  }

  return { command, positional, flags };
}

function requireFlag(args: ParsedArgs, name: string): string {
  const value = args.flags[name];
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`Missing required flag --${name}.`);
  }
  return value;
}

function resolveUserPath(inputPath: string): string {
  return path.resolve(process.env["INIT_CWD"] ?? process.cwd(), inputPath);
}

function printUsage(): void {
  console.log(
    [
      "Workflow Atlas CLI",
      "",
      "Commands:",
      "  atlas ingest-md <markdown> --out <workflow-dir> --workflow-id <id> --title <title> --version <version>",
      "  atlas audit <workflow-dir>",
      "  atlas build-corpus <workflow-root> --out <corpus-json>",
      "  atlas build-index <workflow-root> --out-dir <public-dir>"
    ].join("\n")
  );
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
