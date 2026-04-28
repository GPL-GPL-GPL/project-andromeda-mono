import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";

import { parseSpec, SpecParseError } from "../specParser";
import type { Lane } from "../types";

import {
  FLEET_COMPILER_PROMPT_VERSION,
  FLEET_COMPILER_SYSTEM_PROMPT
} from "./systemPrompt";

/**
 * Result of a single compile invocation. The renderer surfaces both branches
 * — the failure case still includes `specMarkdown` so the operator can see
 * the SDK's raw output and tweak the prose for a re-compile.
 */
export type CompileResult =
  | {
      readonly ok: true;
      readonly specMarkdown: string;
      readonly specPath: string;
      readonly lanes: readonly Lane[];
      readonly promptVersion: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly specMarkdown: string;
      readonly parseErrorLine?: number;
      readonly promptVersion: string;
    };

export interface FleetCompileInput {
  readonly prose: string;
  readonly model?: string;
  readonly abortSignal?: AbortSignal;
}

export type SdkQueryFn = typeof query;

export interface FleetCompilerDeps {
  readonly repoRoot: string;
  /**
   * Injectable SDK entry point so tests can substitute a mock that yields
   * canned messages without making a real network call.
   */
  readonly sdkQuery?: SdkQueryFn;
}

/**
 * Fleet Compiler — single-shot Claude SDK call that turns a prose project
 * plan into a structured fleet-spec. Pinned system prompt; transient (not
 * a Mission) per the V1 design decision in
 * `~/.claude/plans/andromeda-mono-fleet-orchestrator-2026-04-28.md`.
 */
export class FleetCompiler {
  private readonly deps: FleetCompilerDeps;
  private readonly sdkQuery: SdkQueryFn;

  public constructor(deps: FleetCompilerDeps) {
    this.deps = deps;
    this.sdkQuery = deps.sdkQuery ?? query;
  }

  public async compile(input: FleetCompileInput): Promise<CompileResult> {
    const abortController = input.abortSignal
      ? linkAbort(input.abortSignal)
      : new AbortController();

    let stream: AsyncIterable<SDKMessage>;
    try {
      stream = this.sdkQuery({
        prompt: input.prose,
        options: {
          cwd: this.deps.repoRoot,
          // Raw string — NOT preset+append. The claude_code preset's
          // "you are a coding agent, use tools to investigate" framing
          // competes with the compiler's "produce structured markdown"
          // role and pushes the model toward natural-language explanation
          // rather than spec emission. Use only the compiler prompt.
          systemPrompt: FLEET_COMPILER_SYSTEM_PROMPT,
          permissionMode: "default",
          allowedTools: [],
          settingSources: [],
          maxTurns: 1,
          abortController,
          ...(input.model ? { model: input.model } : {})
        }
      }) as AsyncIterable<SDKMessage>;
    } catch (err) {
      return {
        ok: false,
        error: `SDK initialization failed: ${(err as Error).message ?? String(err)}`,
        specMarkdown: "",
        promptVersion: FLEET_COMPILER_PROMPT_VERSION
      };
    }

    const assistantTexts: string[] = [];
    try {
      for await (const msg of stream) {
        if (msg.type === "assistant") {
          for (const block of msg.message.content) {
            if (block.type === "text") {
              assistantTexts.push(block.text);
            }
          }
        }
        if (msg.type === "result") {
          break;
        }
      }
    } catch (err) {
      return {
        ok: false,
        error: `SDK stream errored: ${(err as Error).message ?? String(err)}`,
        specMarkdown: assistantTexts.join("\n").trim(),
        promptVersion: FLEET_COMPILER_PROMPT_VERSION
      };
    }

    const rawText = assistantTexts.join("\n").trim();
    const specMarkdown = extractFencedMarkdown(rawText) ?? rawText;

    if (specMarkdown.length === 0) {
      return {
        ok: false,
        error: "Compiler returned empty output.",
        specMarkdown: rawText,
        promptVersion: FLEET_COMPILER_PROMPT_VERSION
      };
    }

    const fleetsDir = path.join(this.deps.repoRoot, ".claude", "fleets");
    await mkdir(fleetsDir, { recursive: true });
    const specPath = path.join(fleetsDir, `compile-${formatTs(new Date())}.md`);
    await writeFile(specPath, specMarkdown, "utf8");

    try {
      const lanes = parseSpec(specMarkdown);
      return {
        ok: true,
        specMarkdown,
        specPath,
        lanes,
        promptVersion: FLEET_COMPILER_PROMPT_VERSION
      };
    } catch (err) {
      if (err instanceof SpecParseError) {
        return {
          ok: false,
          error: err.message,
          specMarkdown,
          parseErrorLine: err.line,
          promptVersion: FLEET_COMPILER_PROMPT_VERSION
        };
      }
      return {
        ok: false,
        error: (err as Error).message ?? String(err),
        specMarkdown,
        promptVersion: FLEET_COMPILER_PROMPT_VERSION
      };
    }
  }
}

/**
 * Compiler is asked to wrap its output in a fenced markdown block. Extract
 * the inner content if a fence is present; otherwise fall back to the raw
 * text and let the parser surface its own error.
 */
function extractFencedMarkdown(text: string): string | null {
  const fenceRe = /```(?:markdown|md)?\s*\n([\s\S]*?)\n```/u;
  const m = text.match(fenceRe);
  return m && m[1] ? m[1].trim() : null;
}

function formatTs(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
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
