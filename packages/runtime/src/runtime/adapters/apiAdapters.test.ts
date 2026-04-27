import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AndromedaEvent, Mission } from "@andromeda/shared/domain/types";

import { AnthropicApiAdapter } from "./anthropicApiAdapter";
import { OpenAiApiAdapter } from "./openAiApiAdapter";

const baseMission: Mission = {
  id: "mission-api-1",
  targetStarId: "star-api-1",
  prompt: "summarize the README in three bullets",
  runtime: "openai-api",
  role: "researcher",
  sandboxMode: "read-only",
  worktreePath: null,
  status: "running",
  eventStreamId: "stream-api",
  reviewBundleId: null,
  memoryLinkIds: [],
  lastTurnAt: null
};

function streamingResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) {
        const chunk = chunks[i];
        i += 1;
        if (chunk !== undefined) {
          controller.enqueue(encoder.encode(chunk));
        }
      } else {
        controller.close();
      }
    }
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  });
}

async function drain(iter: AsyncIterable<AndromedaEvent>): Promise<AndromedaEvent[]> {
  const out: AndromedaEvent[] = [];
  for await (const event of iter) {
    out.push(event);
  }
  return out;
}

describe("OpenAiApiAdapter.detect", () => {
  const original = process.env["OPENAI_API_KEY"];

  beforeEach(() => {
    delete process.env["OPENAI_API_KEY"];
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env["OPENAI_API_KEY"];
    } else {
      process.env["OPENAI_API_KEY"] = original;
    }
  });

  it("returns null when OPENAI_API_KEY is missing", async () => {
    const adapter = new OpenAiApiAdapter();
    expect(await adapter.detect()).toBeNull();
  });

  it("returns null when OPENAI_API_KEY is whitespace", async () => {
    process.env["OPENAI_API_KEY"] = "   ";
    const adapter = new OpenAiApiAdapter();
    expect(await adapter.detect()).toBeNull();
  });

  it("returns capabilities with supportsWorktrees=false when OPENAI_API_KEY is set", async () => {
    process.env["OPENAI_API_KEY"] = "sk-test";
    const adapter = new OpenAiApiAdapter();
    const caps = await adapter.detect();

    expect(caps).toEqual({
      supportsStreaming: true,
      supportsWorktrees: false,
      supportsArtifactCollection: true,
      supportsCostEstimation: true
    });
  });

  it("describeCapabilities matches the detect() result shape", () => {
    const adapter = new OpenAiApiAdapter();
    expect(adapter.describeCapabilities()).toEqual({
      supportsStreaming: true,
      supportsWorktrees: false,
      supportsArtifactCollection: true,
      supportsCostEstimation: true
    });
  });
});

describe("AnthropicApiAdapter.detect", () => {
  const original = process.env["ANTHROPIC_API_KEY"];

  beforeEach(() => {
    delete process.env["ANTHROPIC_API_KEY"];
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env["ANTHROPIC_API_KEY"];
    } else {
      process.env["ANTHROPIC_API_KEY"] = original;
    }
  });

  it("returns null when ANTHROPIC_API_KEY is missing", async () => {
    const adapter = new AnthropicApiAdapter();
    expect(await adapter.detect()).toBeNull();
  });

  it("returns capabilities with supportsWorktrees=false when ANTHROPIC_API_KEY is set", async () => {
    process.env["ANTHROPIC_API_KEY"] = "sk-ant-test";
    const adapter = new AnthropicApiAdapter();
    const caps = await adapter.detect();

    expect(caps).toEqual({
      supportsStreaming: true,
      supportsWorktrees: false,
      supportsArtifactCollection: true,
      supportsCostEstimation: true
    });
  });
});

describe("OpenAiApiAdapter.spawn (mocked fetch)", () => {
  beforeEach(() => {
    process.env["OPENAI_API_KEY"] = "sk-test-spawn";
  });

  afterEach(() => {
    delete process.env["OPENAI_API_KEY"];
    vi.restoreAllMocks();
  });

  it("posts to chat-completions with stream:true and Bearer auth", async () => {
    const fetchMock = vi.fn().mockResolvedValue(streamingResponse([]));
    const adapter = new OpenAiApiAdapter(fetchMock as unknown as typeof fetch);

    await adapter.spawn(baseMission);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["authorization"]).toBe("Bearer sk-test-spawn");
    expect(headers["content-type"]).toBe("application/json");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body["stream"]).toBe(true);
    expect(body["model"]).toBe("gpt-4o");
    expect(body["messages"]).toEqual([{ role: "user", content: baseMission.prompt }]);
  });

  it("returns a worker with status=running tied to the mission", async () => {
    const fetchMock = vi.fn().mockResolvedValue(streamingResponse([]));
    const adapter = new OpenAiApiAdapter(fetchMock as unknown as typeof fetch);

    const worker = await adapter.spawn(baseMission);

    expect(worker.runtime).toBe("openai-api");
    expect(worker.provider).toBe("openai");
    expect(worker.status).toBe("running");
    expect(worker.currentMissionId).toBe(baseMission.id);
  });

  it("throws when OPENAI_API_KEY is unset at spawn time", async () => {
    delete process.env["OPENAI_API_KEY"];
    const fetchMock = vi.fn();
    const adapter = new OpenAiApiAdapter(fetchMock as unknown as typeof fetch);

    await expect(adapter.spawn(baseMission)).rejects.toThrow(/OPENAI_API_KEY/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("AnthropicApiAdapter.spawn (mocked fetch)", () => {
  beforeEach(() => {
    process.env["ANTHROPIC_API_KEY"] = "sk-ant-spawn";
  });

  afterEach(() => {
    delete process.env["ANTHROPIC_API_KEY"];
    vi.restoreAllMocks();
  });

  it("posts to messages endpoint with anthropic-version header and x-api-key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(streamingResponse([]));
    const adapter = new AnthropicApiAdapter(fetchMock as unknown as typeof fetch);

    await adapter.spawn({ ...baseMission, runtime: "anthropic-api" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-ant-spawn");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body["stream"]).toBe(true);
    expect(typeof body["max_tokens"]).toBe("number");
  });
});

describe("OpenAiApiAdapter.streamEvents (SSE parser)", () => {
  beforeEach(() => {
    process.env["OPENAI_API_KEY"] = "sk-test-stream";
  });

  afterEach(() => {
    delete process.env["OPENAI_API_KEY"];
    vi.restoreAllMocks();
  });

  it("parses two delta chunks plus a [DONE] terminator and emits a final usage event", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":"hi"}}],"model":"gpt-4o"}\n\n',
      'data: {"choices":[{"delta":{"content":" there"}}]}\n\n',
      'data: {"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
      "data: [DONE]\n\n"
    ];
    const fetchMock = vi.fn().mockResolvedValue(streamingResponse(chunks));
    const adapter = new OpenAiApiAdapter(fetchMock as unknown as typeof fetch);

    const worker = await adapter.spawn(baseMission);
    const events = await drain(adapter.streamEvents(worker.id));

    // 3 SSE events + 1 final aggregate usage = 4 events
    expect(events).toHaveLength(4);
    expect(events[0]?.kind).toBe("telemetry");
    expect(events[2]?.kind).toBe("usage");
    const finalUsage = events[events.length - 1];
    expect(finalUsage?.kind).toBe("usage");
    const aggregated = (finalUsage?.payload as Record<string, unknown>)["aggregated"] as Record<
      string,
      unknown
    >;
    expect(aggregated["inputTokens"]).toBe(10);
    expect(aggregated["outputTokens"]).toBe(5);
    expect(aggregated["model"]).toBe("gpt-4o");
  });

  it("handles SSE chunks split across read boundaries", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":"hi"}',
      '}],"model":"gpt-4o"}\n',
      "\n",
      "data: [DONE]\n\n"
    ];
    const fetchMock = vi.fn().mockResolvedValue(streamingResponse(chunks));
    const adapter = new OpenAiApiAdapter(fetchMock as unknown as typeof fetch);

    const worker = await adapter.spawn(baseMission);
    const events = await drain(adapter.streamEvents(worker.id));

    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events[0]?.kind).toBe("telemetry");
    expect(events[events.length - 1]?.kind).toBe("usage");
  });

  it("emits a blocker event when the SSE chunk has an error field", async () => {
    const chunks = [
      'data: {"error":{"message":"rate limited","type":"rate_limit_error"}}\n\n',
      "data: [DONE]\n\n"
    ];
    const fetchMock = vi.fn().mockResolvedValue(streamingResponse(chunks));
    const adapter = new OpenAiApiAdapter(fetchMock as unknown as typeof fetch);

    const worker = await adapter.spawn(baseMission);
    const events = await drain(adapter.streamEvents(worker.id));

    const blockers = events.filter((e) => e.kind === "blocker");
    expect(blockers.length).toBe(1);
  });
});

describe("API adapter stop()", () => {
  beforeEach(() => {
    process.env["OPENAI_API_KEY"] = "sk-test-stop";
    process.env["ANTHROPIC_API_KEY"] = "sk-ant-stop";
  });
  afterEach(() => {
    delete process.env["OPENAI_API_KEY"];
    delete process.env["ANTHROPIC_API_KEY"];
    vi.restoreAllMocks();
  });

  it("OpenAI stop() aborts the controller for the worker", async () => {
    const fetchMock = vi.fn().mockResolvedValue(streamingResponse([]));
    const adapter = new OpenAiApiAdapter(fetchMock as unknown as typeof fetch);

    const worker = await adapter.spawn(baseMission);
    await adapter.stop(worker.id);

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(init?.signal?.aborted).toBe(true);
  });

  it("Anthropic stop() aborts the controller for the worker", async () => {
    const fetchMock = vi.fn().mockResolvedValue(streamingResponse([]));
    const adapter = new AnthropicApiAdapter(fetchMock as unknown as typeof fetch);

    const worker = await adapter.spawn({ ...baseMission, runtime: "anthropic-api" });
    await adapter.stop(worker.id);

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(init?.signal?.aborted).toBe(true);
  });
});

describe("API adapter estimateCost / collectArtifacts / sendPrompt", () => {
  it("OpenAI estimateCost returns a positive USD figure for non-empty prompts", async () => {
    const adapter = new OpenAiApiAdapter();
    const cost = await adapter.estimateCost({ ...baseMission, prompt: "x".repeat(400) });
    expect(cost).not.toBeNull();
    expect((cost ?? 0) > 0).toBe(true);
  });

  it("Anthropic estimateCost returns a positive USD figure for non-empty prompts", async () => {
    const adapter = new AnthropicApiAdapter();
    const cost = await adapter.estimateCost({ ...baseMission, prompt: "x".repeat(400) });
    expect(cost).not.toBeNull();
    expect((cost ?? 0) > 0).toBe(true);
  });

  it("API adapters return [] from collectArtifacts (no local files)", async () => {
    expect(await new OpenAiApiAdapter().collectArtifacts("any")).toEqual([]);
    expect(await new AnthropicApiAdapter().collectArtifacts("any")).toEqual([]);
  });

  it("API adapters reject sendPrompt as unsupported (single-turn)", async () => {
    await expect(new OpenAiApiAdapter().sendPrompt("worker-x", "more")).rejects.toThrow(
      /single-turn/
    );
    await expect(new AnthropicApiAdapter().sendPrompt("worker-x", "more")).rejects.toThrow(
      /single-turn/
    );
  });
});
