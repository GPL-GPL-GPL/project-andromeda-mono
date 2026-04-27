import { describe, expect, it } from "vitest";

import type { ContextPolicy } from "@andromeda/shared/domain/types";

import {
  DefaultCompactor,
  defaultCompactionPromptTemplate,
  estimateTokens,
  renderCompactionPrompt
} from "./compaction";

function policyWithBudget(budget: number, id = "policy-test-001"): ContextPolicy {
  return {
    id,
    compactionTrigger: "token-budget",
    promptTemplateId: defaultCompactionPromptTemplate.id,
    tokenBudget: budget,
    memoryRetrievalRules: [],
    excludedPaths: [],
    missionOverrideIds: []
  };
}

describe("DefaultCompactor.compact (no API key fallback)", () => {
  it("emits a CompactionSnapshot with the expected placeholder shape", async () => {
    const compactor = new DefaultCompactor({ apiKey: null });
    const context = "alpha bravo charlie ".repeat(50); // 1000 chars => 250 tokens
    const policy = policyWithBudget(2048, "policy-shape-001");

    const snapshot = await compactor.compact({ context, policy });

    expect(snapshot.policyId).toBe("policy-shape-001");
    expect(snapshot.inputNodeIds).toEqual([]);
    expect(snapshot.tokensBefore).toBe(estimateTokens(context));
    expect(snapshot.outputSummary).toContain("placeholder summary pending LLM wiring");
    expect(snapshot.outputSummary).toContain(`policy ${policy.id}`);
    expect(snapshot.outputSummary).toContain(`${snapshot.tokensBefore} -> targeted ${policy.tokenBudget}`);
    // id and createdAt should be well-formed.
    expect(snapshot.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(Number.isFinite(Date.parse(snapshot.createdAt))).toBe(true);
    // Placeholder fits in budget here, so tokensAfter should be derived from the summary, not held.
    expect(snapshot.tokensAfter).toBeLessThanOrEqual(policy.tokenBudget);
    expect(snapshot.tokensAfter).toBe(estimateTokens(snapshot.outputSummary));
  });

  it("holds tokensAfter at tokensBefore when placeholder exceeds an extremely small budget", async () => {
    const compactor = new DefaultCompactor({ apiKey: null });
    // Force a budget so small that the placeholder summary itself overruns it.
    const context = "x".repeat(40); // tokensBefore = 10
    const tinyBudget = 1;
    const policy = policyWithBudget(tinyBudget, "policy-tiny-001");

    const snapshot = await compactor.compact({ context, policy });

    expect(snapshot.tokensBefore).toBe(estimateTokens(context));
    // Placeholder summary > tinyBudget => tokensAfter held at tokensBefore.
    expect(snapshot.tokensAfter).toBe(snapshot.tokensBefore);
    expect(snapshot.outputSummary).toContain("WARN");
  });
});

describe("renderCompactionPrompt", () => {
  it("substitutes all template slots", () => {
    const rendered = renderCompactionPrompt(defaultCompactionPromptTemplate, {
      missionId: "mission-001",
      policyId: "policy-001",
      nodes: "node a\nnode b",
      tokenBudget: 1024
    });

    expect(rendered).toContain("Mission: mission-001");
    expect(rendered).toContain("Policy: policy-001");
    expect(rendered).toContain("node a\nnode b");
    expect(rendered).toContain("under 1024 tokens");
  });
});

// ---------------------------------------------------------------------------
// LLM-call path (mocked Anthropic responses)
// ---------------------------------------------------------------------------

interface MockCall {
  readonly url: string;
  readonly body: Readonly<Record<string, unknown>>;
}

function buildSseStream(events: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller): void {
      for (const event of events) {
        controller.enqueue(encoder.encode(event));
      }
      controller.close();
    }
  });
}

function makeStreamingResponse(events: readonly string[]): Response {
  return new Response(buildSseStream(events), {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  });
}

function makeJsonResponse(body: Readonly<Record<string, unknown>>): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

function buildFetchMock(
  handler: (call: MockCall) => Response
): { calls: MockCall[]; fetchImpl: typeof fetch } {
  const calls: MockCall[] = [];
  const fetchImpl = ((async (
    input: string | URL | Request,
    init?: RequestInit
  ): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const rawBody = typeof init?.body === "string" ? init.body : "";
    let parsed: Record<string, unknown> = {};
    if (rawBody.length > 0) {
      try {
        parsed = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
    }
    const call: MockCall = { url, body: parsed };
    calls.push(call);
    return handler(call);
  }) as unknown) as typeof fetch;
  return { calls, fetchImpl };
}

describe("DefaultCompactor.compact (Anthropic LLM call)", () => {
  it("aggregates streamed text deltas into outputSummary and counts tokens via API", async () => {
    const compactionSummary = "Mission focused on persistence wiring; LLM call now real.";
    const { calls, fetchImpl } = buildFetchMock((call) => {
      if (call.url.endsWith("/v1/messages/count_tokens")) {
        const messages = call.body["messages"] as ReadonlyArray<Record<string, unknown>>;
        const content = String(messages[0]?.["content"] ?? "");
        // Return a deterministic count tied to the input length.
        return makeJsonResponse({ input_tokens: Math.max(1, Math.ceil(content.length / 5)) });
      }
      // Streaming messages call: emit two text deltas + a stop event.
      const events = [
        `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_1", model: "claude-haiku-4-5" } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: "content_block_delta",
          delta: { type: "text_delta", text: compactionSummary.slice(0, 20) }
        })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: "content_block_delta",
          delta: { type: "text_delta", text: compactionSummary.slice(20) }
        })}\n\n`,
        `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`
      ];
      return makeStreamingResponse(events);
    });

    const compactor = new DefaultCompactor({
      apiKey: "test-key-abc",
      fetchImpl
    });
    const policy = policyWithBudget(4096, "policy-llm-001");
    const context = "Some accumulated mission context; many bytes of detail.";

    const snapshot = await compactor.compact({ context, policy, missionId: "mission-xyz" });

    expect(snapshot.outputSummary).toBe(compactionSummary);
    expect(snapshot.tokensBefore).toBeGreaterThan(0);
    expect(snapshot.tokensAfter).toBeGreaterThan(0);
    expect(snapshot.tokensAfter).toBeLessThanOrEqual(policy.tokenBudget);

    // Verify the messages call carried the rendered prompt + system + model.
    const messagesCall = calls.find((c) => c.url.endsWith("/v1/messages"));
    expect(messagesCall).toBeDefined();
    expect(messagesCall?.body["model"]).toBe("claude-haiku-4-5");
    expect(messagesCall?.body["stream"]).toBe(true);
    expect(messagesCall?.body["system"]).toBe(defaultCompactionPromptTemplate.system);
    const messages = messagesCall?.body["messages"] as ReadonlyArray<Record<string, unknown>>;
    expect(messages[0]?.["role"]).toBe("user");
    expect(String(messages[0]?.["content"] ?? "")).toContain("Mission: mission-xyz");
    expect(String(messages[0]?.["content"] ?? "")).toContain("Policy: policy-llm-001");

    // count_tokens should have been called twice: input + output.
    const countCalls = calls.filter((c) => c.url.endsWith("/v1/messages/count_tokens"));
    expect(countCalls).toHaveLength(2);
  });

  it("falls back to placeholder summary when the LLM call returns a non-OK status", async () => {
    const { fetchImpl } = buildFetchMock((call) => {
      if (call.url.endsWith("/v1/messages/count_tokens")) {
        return makeJsonResponse({ input_tokens: 42 });
      }
      return new Response("server overloaded", {
        status: 529,
        headers: { "content-type": "text/plain" }
      });
    });

    const compactor = new DefaultCompactor({ apiKey: "test-key-abc", fetchImpl });
    const policy = policyWithBudget(4096, "policy-llm-fallback");
    const context = "context body";

    const snapshot = await compactor.compact({ context, policy });

    // Fallback path uses the post-failure placeholder text.
    expect(snapshot.outputSummary).toContain("placeholder summary after LLM failure");
    expect(snapshot.outputSummary).toContain(`policy ${policy.id}`);
    // tokensBefore came from count_tokens (= 42).
    expect(snapshot.tokensBefore).toBe(42);
    expect(snapshot.tokensAfter).toBeGreaterThan(0);
  });
});
