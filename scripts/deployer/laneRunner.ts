import { query } from "@anthropic-ai/claude-agent-sdk";
import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";

import type { LaneLogger } from "./laneLogger.js";
import type { Lane } from "./types.js";

export interface LaneRunOutcome {
  readonly result: SDKResultMessage | null;
  readonly errorMessage?: string;
}

export interface LaneRunOptions {
  readonly lane: Lane;
  readonly worktreePath: string;
  readonly logger: LaneLogger;
  readonly model?: string;
  readonly abortSignal?: AbortSignal;
}

export async function runLane(options: LaneRunOptions): Promise<LaneRunOutcome> {
  const { lane, worktreePath, logger } = options;

  const systemAppend = buildSystemPromptAppend(lane);
  const userPrompt = buildUserPrompt(lane);

  const abortController = options.abortSignal
    ? linkAbort(options.abortSignal)
    : new AbortController();

  await logger.onLifecycle("sdk_query_start", {
    cwd: worktreePath,
    maxTurns: lane.maxTurns ?? 200
  });

  let lastResult: SDKResultMessage | null = null;
  try {
    const stream = query({
      prompt: userPrompt,
      options: {
        cwd: worktreePath,
        systemPrompt: { type: "preset", preset: "claude_code", append: systemAppend },
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
        tools: { type: "preset", preset: "claude_code" },
        settingSources: ["project"],
        maxTurns: lane.maxTurns ?? 200,
        abortController,
        ...(options.model ? { model: options.model } : {}),
        stderr: (data: string) => {
          void logger.onLifecycle("sdk_stderr", data);
        }
      }
    });

    for await (const msg of stream as AsyncIterable<SDKMessage>) {
      await logger.onSdkMessage(msg);
      if (msg.type === "result") {
        lastResult = msg;
      }
    }

    await logger.onLifecycle("sdk_query_end", {
      subtype: lastResult?.subtype ?? "no_result"
    });

    return { result: lastResult };
  } catch (err) {
    const errorMessage = (err as Error).message ?? String(err);
    await logger.onLifecycle("sdk_query_error", { errorMessage });
    return { result: lastResult, errorMessage };
  }
}

function buildUserPrompt(lane: Lane): string {
  return [
    `You are executing **${lane.title}** of a multi-lane parallel deployment.`,
    "",
    "Read `./team-context.md` first - it lists every sibling lane's owned paths",
    "and any soft/hard dependency relationships. Then read the agent brief below",
    "and execute it.",
    "",
    "---",
    "",
    "## Agent brief",
    "",
    lane.agentBrief.trim(),
    "",
    "---",
    "",
    "When you have completed the lane's work, exit. The orchestrator will commit",
    "and validate."
  ].join("\n");
}

function buildSystemPromptAppend(lane: Lane): string {
  const ownedList = lane.ownedPaths.map((p) => `  - ${p}`).join("\n");
  return [
    "You are running inside an isolated git worktree as part of a parallel deployment.",
    "",
    "## Hard ownership rule",
    "",
    "You may ONLY create or modify files matching these owned paths:",
    "",
    ownedList,
    "",
    "If a sibling lane lists the same path in its owned-paths block (see",
    "team-context.md), the overlap is intentional - your edits and theirs are",
    "expected to be additive (different sub-trees of a JSX file, different keys",
    "in a Record, etc.). Auto-merge should resolve cleanly.",
    "",
    "## Cross-lane awareness",
    "",
    "Read `./team-context.md` before writing any code. It declares every sibling",
    "lane's owned paths and dependency relationships.",
    "",
    "## Completion",
    "",
    "When the lane's work is done, simply exit (no special sentinel needed). The",
    "deployer will run `git add -A && git commit` in this worktree and run",
    "typecheck + lint gates before merging."
  ].join("\n");
}

function linkAbort(signal: AbortSignal): AbortController {
  const controller = new AbortController();
  if (signal.aborted) {
    controller.abort();
  } else {
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  return controller;
}
