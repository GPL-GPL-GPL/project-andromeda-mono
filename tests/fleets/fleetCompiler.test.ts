import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  FleetCompiler,
  FLEET_COMPILER_PROMPT_VERSION,
  type SdkQueryFn
} from "../../packages/runtime/src/fleets/compiler";

const tempRoots: string[] = [];
afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "fleet-compiler-"));
  tempRoots.push(root);
  return root;
}

const VALID_TWO_LANE_SPEC = `# Smoke fleet-spec

## Lane decomposition

2 lanes across 1 wave.

## Lane S1 — greeter module

### Scope

Create a small greeter module exporting greet(name).

### File boundary

Allowed:
- \`apps/desktop/src/_smoke/greeter.ts\`

Must not modify: anything else.

### Dependencies

None.

### Agent brief

> Create the greeter module with a single export greet(name: string) that returns "hello " + name.
`;

const MALFORMED_SPEC_NO_FILE_BOUNDARY = `## Lane S1 — broken

### Agent brief

> Do nothing.
`;

/**
 * Build a fake SDK query function that yields a fixed assistant text + a
 * success result message. Mirrors the message shapes the real SDK emits.
 */
function fakeSdkQuery(assistantText: string): SdkQueryFn {
  const fn = ((): unknown => {
    return {
      [Symbol.asyncIterator](): AsyncIterator<unknown> {
        let step = 0;
        return {
          async next(): Promise<IteratorResult<unknown>> {
            step += 1;
            if (step === 1) {
              return {
                done: false,
                value: {
                  type: "assistant",
                  uuid: "u1",
                  session_id: "s1",
                  parent_tool_use_id: null,
                  message: {
                    id: "m1",
                    type: "message",
                    role: "assistant",
                    model: "claude-test",
                    content: [{ type: "text", text: assistantText }],
                    stop_reason: "end_turn",
                    stop_sequence: null,
                    usage: {
                      input_tokens: 0,
                      output_tokens: 0,
                      cache_creation_input_tokens: 0,
                      cache_read_input_tokens: 0
                    }
                  }
                }
              };
            }
            if (step === 2) {
              return {
                done: false,
                value: {
                  type: "result",
                  subtype: "success",
                  uuid: "u2",
                  session_id: "s1",
                  duration_ms: 0,
                  duration_api_ms: 0,
                  is_error: false,
                  num_turns: 1,
                  result: assistantText,
                  total_cost_usd: 0,
                  usage: {
                    input_tokens: 0,
                    output_tokens: 0,
                    cache_creation_input_tokens: 0,
                    cache_read_input_tokens: 0,
                    server_tool_use: { web_search_requests: 0 }
                  },
                  modelUsage: {},
                  permission_denials: []
                }
              };
            }
            return { done: true, value: undefined };
          }
        };
      }
    };
  }) as unknown as SdkQueryFn;
  return fn;
}

describe("FleetCompiler", () => {
  it("compiles a fenced spec output and returns parsed lanes", async () => {
    const repo = await makeTempRoot();
    const fenced = "```markdown\n" + VALID_TWO_LANE_SPEC + "\n```";
    const compiler = new FleetCompiler({
      repoRoot: repo,
      sdkQuery: fakeSdkQuery(fenced)
    });

    const result = await compiler.compile({ prose: "build a greeter" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lanes).toHaveLength(1);
    expect(result.lanes[0]?.id).toBe("S1");
    expect(result.specPath).toContain(path.join(".claude", "fleets", "compile-"));
    expect(result.promptVersion).toBe(FLEET_COMPILER_PROMPT_VERSION);
  });

  it("falls back to raw text when output is not fenced", async () => {
    const repo = await makeTempRoot();
    const compiler = new FleetCompiler({
      repoRoot: repo,
      sdkQuery: fakeSdkQuery(VALID_TWO_LANE_SPEC)
    });

    const result = await compiler.compile({ prose: "build a greeter" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lanes).toHaveLength(1);
  });

  it("returns ok=false with parseErrorLine on malformed output", async () => {
    const repo = await makeTempRoot();
    const compiler = new FleetCompiler({
      repoRoot: repo,
      sdkQuery: fakeSdkQuery(MALFORMED_SPEC_NO_FILE_BOUNDARY)
    });

    const result = await compiler.compile({ prose: "build something" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/File boundary|owned paths/u);
    expect(result.parseErrorLine).toBeDefined();
    expect(result.specMarkdown).toContain("## Lane S1");
  });

  it("returns ok=false on empty output", async () => {
    const repo = await makeTempRoot();
    const compiler = new FleetCompiler({
      repoRoot: repo,
      sdkQuery: fakeSdkQuery("")
    });

    const result = await compiler.compile({ prose: "x" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/empty/u);
  });

  it("surfaces SDK stream errors as ok=false", async () => {
    const repo = await makeTempRoot();
    const errorSdk = ((): unknown => ({
      [Symbol.asyncIterator](): AsyncIterator<unknown> {
        return {
          async next(): Promise<IteratorResult<unknown>> {
            throw new Error("network down");
          }
        };
      }
    })) as unknown as SdkQueryFn;
    const compiler = new FleetCompiler({ repoRoot: repo, sdkQuery: errorSdk });

    const result = await compiler.compile({ prose: "x" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/network down/u);
  });
});
