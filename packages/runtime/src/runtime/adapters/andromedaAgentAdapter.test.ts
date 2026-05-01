import { describe, expect, it } from "vitest";

import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_MODEL_SELECTION
} from "@andromeda/shared/domain/types";
import type { Mission, ModelSelection } from "@andromeda/shared/domain/types";

import {
  ANDROMEDA_SESSION_CLOSED_MARKER,
  ANDROMEDA_TURN_END_MARKER,
  type AndromedaAgentToolCallUsageRecordInput,
  type AndromedaAgentUsageRecordInput,
  AndromedaAgentAdapter
} from "./andromedaAgentAdapter";

interface FakeSessionState {
  sentPrompts: string[];
  closeCalled: boolean;
  pendingMessages: Array<unknown>;
  resolvers: Array<(value: IteratorResult<unknown>) => void>;
}

function fakeMission(overrides: Partial<Mission> = {}): Mission {
  return {
    id: "mission-test",
    targetStarId: "star-test",
    prompt: "first prompt",
    runtime: "andromeda-agent",
    role: "implementer",
    sandboxMode: "workspace-write",
    worktreePath: "/tmp/wt-test",
    status: "running",
    eventStreamId: "es-test",
    reviewBundleId: null,
    memoryLinkIds: [],
    lastTurnAt: null,
    ...overrides
  };
}

function makeFakeSession(): { state: FakeSessionState; session: unknown } {
  const state: FakeSessionState = {
    sentPrompts: [],
    closeCalled: false,
    pendingMessages: [],
    resolvers: []
  };

  const stream = async function* (): AsyncGenerator<unknown> {
    while (true) {
      const next = state.pendingMessages.shift();
      if (next !== undefined) {
        if (next === STREAM_DONE) return;
        yield next;
        continue;
      }
      if (state.closeCalled) return;
      const pending = await new Promise<IteratorResult<unknown>>((resolve) => {
        state.resolvers.push(resolve);
      });
      if (pending.done === true) return;
      yield pending.value;
    }
  };

  const session = {
    sessionId: "sdk-session-fake",
    send: async (prompt: string | unknown) => {
      const text = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
      state.sentPrompts.push(text);
    },
    stream,
    close: () => {
      state.closeCalled = true;
      const resolver = state.resolvers.shift();
      if (resolver !== undefined) {
        resolver({ value: undefined, done: true });
      }
    },
    [Symbol.asyncDispose]: async () => {
      state.closeCalled = true;
    }
  };

  return { state, session };
}

const STREAM_DONE = Symbol("stream-done");

const HAIKU_MODEL_SELECTION: ModelSelection = {
  requested: {
    ...DEFAULT_ANTHROPIC_MODEL,
    id: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    family: "claude-haiku",
    version: "4.5"
  },
  effective: {
    ...DEFAULT_ANTHROPIC_MODEL,
    id: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    family: "claude-haiku",
    version: "4.5"
  },
  routingPolicy: "fixed",
  fallbackModelIds: []
};

function pushMessage(state: FakeSessionState, message: unknown): void {
  const resolver = state.resolvers.shift();
  if (resolver !== undefined) {
    resolver({ value: message, done: false });
    return;
  }
  state.pendingMessages.push(message);
}

async function collectEvents(
  iterable: AsyncIterable<{ kind: string; payload: Record<string, unknown> }>,
  count: number
): Promise<Array<{ kind: string; payload: Record<string, unknown> }>> {
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  for await (const event of iterable) {
    events.push(event);
    if (events.length >= count) break;
  }
  return events;
}

describe("AndromedaAgentAdapter.spawn", () => {
  it("registers a worker, sends the initial prompt, and yields events from the SDK stream", async () => {
    const { state, session } = makeFakeSession();
    const factory = () => session as never;
    const adapter = new AndromedaAgentAdapter(factory);

    const mission = fakeMission();
    const worker = await adapter.spawn(mission);

    expect(worker.runtime).toBe("andromeda-agent");
    expect(worker.currentMissionId).toBe(mission.id);

    // Yield an assistant message after a microtask so the pump's `send` runs first.
    queueMicrotask(() => {
      pushMessage(state, {
        type: "assistant",
        uuid: "assistant-uuid-1",
        session_id: "sdk-session-fake",
        message: {
          content: [
            { type: "text", text: "Reading files..." },
            {
              type: "tool_use",
              id: "tool-use-1",
              name: "Read",
              input: { file_path: "/tmp/wt-test/README.md" }
            }
          ]
        }
      });
    });

    const events = await collectEvents(adapter.streamEvents(worker.id), 1);
    expect(state.sentPrompts).toEqual(["first prompt"]);
    expect(events[0]?.kind).toBe("review");
    expect((events[0]?.payload as { kind: string }).kind).toBe("assistant-turn");
    const payload = events[0]?.payload as {
      toolUses: ReadonlyArray<{ id: string | null; index: number; name: string; input: unknown }>;
      text: string;
      sessionId: string;
      assistantMessageId: string;
    };
    expect(payload.toolUses).toEqual([
      {
        id: "tool-use-1",
        index: 0,
        name: "Read",
        input: { file_path: "/tmp/wt-test/README.md" }
      }
    ]);
    expect(payload.text).toBe("Reading files...");
    expect(payload.sessionId).toBe("sdk-session-fake");
    expect(payload.assistantMessageId).toBe("assistant-uuid-1");
  });

  it("passes the requested model identity into SDK session creation", async () => {
    const { session } = makeFakeSession();
    const sessionOptions: Array<{ readonly model?: string }> = [];
    const factory = (options: { readonly model?: string }) => {
      sessionOptions.push(options);
      return session as never;
    };
    const adapter = new AndromedaAgentAdapter(factory as never);

    await adapter.spawn(fakeMission({ modelSelection: HAIKU_MODEL_SELECTION }));

    expect(sessionOptions[0]?.model).toBe("claude-haiku-4-5");
  });

  it("surfaces visible SDK stream deltas as live review events", async () => {
    const { state, session } = makeFakeSession();
    const adapter = new AndromedaAgentAdapter(() => session as never);
    const worker = await adapter.spawn(fakeMission());

    queueMicrotask(() => {
      pushMessage(state, {
        type: "stream_event",
        uuid: "stream-uuid-1",
        session_id: "sdk-session-fake",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Creating 1.txt" }
        }
      });
    });

    const events = await collectEvents(adapter.streamEvents(worker.id), 1);

    expect(events[0]).toMatchObject({
      kind: "review",
      payload: {
        kind: "assistant-delta",
        streamType: "content_block_delta",
        deltaType: "text_delta",
        text: "Creating 1.txt",
        sessionId: "sdk-session-fake"
      }
    });
  });
});

describe("AndromedaAgentAdapter.sendPrompt", () => {
  it("sends a follow-up prompt to the same SDK session and surfaces subsequent events", async () => {
    const { state, session } = makeFakeSession();
    const factory = () => session as never;
    const adapter = new AndromedaAgentAdapter(factory);

    const worker = await adapter.spawn(fakeMission({ prompt: "initial" }));

    queueMicrotask(() => {
      pushMessage(state, {
        type: "result",
        subtype: "success",
        session_id: "sdk-session-fake",
        stop_reason: "end_turn",
        num_turns: 1,
        total_cost_usd: 0.001,
        duration_ms: 1500
      });
    });

    const firstEvents = await collectEvents(adapter.streamEvents(worker.id), 1);
    expect(firstEvents[0]?.kind).toBe("telemetry");
    expect(firstEvents[0]?.payload[ANDROMEDA_TURN_END_MARKER]).toBe(true);

    await adapter.sendPrompt(worker.id, "follow-up message");
    expect(state.sentPrompts).toEqual(["initial", "follow-up message"]);
  });

  it("rejects sendPrompt on a closed session", async () => {
    const { session } = makeFakeSession();
    const factory = () => session as never;
    const adapter = new AndromedaAgentAdapter(factory);

    const worker = await adapter.spawn(fakeMission());
    await adapter.stop(worker.id);

    // After stop, the worker is removed from the registry, so sendPrompt
    // surfaces the unregistered-worker error rather than the closed-session
    // error. Either is an acceptable failure mode; this assertion documents
    // the actual surface.
    await expect(adapter.sendPrompt(worker.id, "anything")).rejects.toThrow(
      /no worker registered/
    );
  });
});

describe("AndromedaAgentAdapter.stop", () => {
  it("closes the SDK session and emits a session-closed telemetry event before terminating the stream", async () => {
    const { state, session } = makeFakeSession();
    const factory = () => session as never;
    const adapter = new AndromedaAgentAdapter(factory);

    const worker = await adapter.spawn(fakeMission());

    // Drive a turn-end event first so the consumer has something to read.
    queueMicrotask(() => {
      pushMessage(state, {
        type: "result",
        subtype: "success",
        session_id: "sdk-session-fake",
        stop_reason: "end_turn",
        num_turns: 1,
        total_cost_usd: 0,
        duration_ms: 1
      });
    });

    const stream = adapter.streamEvents(worker.id);
    const collected: Array<{ kind: string; payload: Record<string, unknown> }> = [];

    const consumer = (async () => {
      for await (const event of stream) {
        collected.push(event);
      }
    })();

    // Wait for the turn-end event to be queued before stopping.
    await new Promise((resolve) => setTimeout(resolve, 10));
    await adapter.stop(worker.id);
    await consumer;

    expect(state.closeCalled).toBe(true);
    const closedEvent = collected.find(
      (event) => event.payload[ANDROMEDA_SESSION_CLOSED_MARKER] === true
    );
    expect(closedEvent).toBeDefined();
    expect(closedEvent?.kind).toBe("telemetry");
  });
});

describe("AndromedaAgentAdapter pump survives stream exhaustion", () => {
  it("does not terminate the consumer iterator when the SDK stream completes naturally; sendPrompt revives the pump and yields more events", async () => {
    const { state, session } = makeFakeSession();
    const factory = () => session as never;
    const adapter = new AndromedaAgentAdapter(factory);

    const worker = await adapter.spawn(fakeMission({ prompt: "first turn" }));
    const stream = adapter.streamEvents(worker.id);
    const collected: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    let consumerEnded = false;

    const consumer = (async () => {
      for await (const event of stream) {
        collected.push(event);
      }
      consumerEnded = true;
    })();

    // First turn: push a message, then end the SDK iterator naturally.
    queueMicrotask(() => {
      pushMessage(state, {
        type: "result",
        subtype: "success",
        session_id: "sdk-session-fake",
        stop_reason: "end_turn",
        num_turns: 1,
        total_cost_usd: 0,
        duration_ms: 1
      });
      pushMessage(state, STREAM_DONE);
    });

    // Wait long enough for the pump to process the first turn and park.
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(collected.length).toBeGreaterThanOrEqual(1);
    expect(collected[0]?.kind).toBe("telemetry");
    expect(collected[0]?.payload[ANDROMEDA_TURN_END_MARKER]).toBe(true);
    // Critical: consumer iterator is still open. The adapter has not
    // emitted a done sentinel because the SDK exit was natural, not via
    // explicit stop().
    expect(consumerEnded).toBe(false);

    // Send a follow-up: pump should wake, iterate the (re-acquired)
    // SDK stream, and yield the next turn's events.
    await adapter.sendPrompt(worker.id, "second turn");
    expect(state.sentPrompts).toEqual(["first turn", "second turn"]);

    queueMicrotask(() => {
      pushMessage(state, {
        type: "result",
        subtype: "success",
        session_id: "sdk-session-fake",
        stop_reason: "end_turn",
        num_turns: 2,
        total_cost_usd: 0,
        duration_ms: 1
      });
    });

    await new Promise((resolve) => setTimeout(resolve, 30));

    const turnEnds = collected.filter(
      (event) => event.payload[ANDROMEDA_TURN_END_MARKER] === true
    );
    expect(turnEnds.length).toBe(2);
    expect(consumerEnded).toBe(false);

    // Explicit stop terminates the consumer iterator.
    await adapter.stop(worker.id);
    await consumer;
    expect(consumerEnded).toBe(true);
  });
});

describe("AndromedaAgentAdapter.detect + describeCapabilities", () => {
  it("reports SDK-backed capabilities", async () => {
    const adapter = new AndromedaAgentAdapter();
    const caps = await adapter.detect();
    expect(caps).toEqual({
      supportsStreaming: true,
      supportsWorktrees: true,
      supportsArtifactCollection: true,
      supportsCostEstimation: false
    });
  });
});

describe("AndromedaAgentAdapter sdkMessage projection", () => {
  it("records successful SDK result usage and enriches turn-end telemetry", async () => {
    const { state, session } = makeFakeSession();
    const factory = () => session as never;
    const recorded: AndromedaAgentUsageRecordInput[] = [];
    const adapter = new AndromedaAgentAdapter({
      sessionFactory: factory,
      now: () => "2026-04-26T12:00:00.000Z",
      usageRecorder: {
        recordSdkTurn(input) {
          recorded.push(input);
        },
        recordSdkToolCalls() {
          throw new Error("unexpected tool-call record");
        }
      }
    });

    const worker = await adapter.spawn(fakeMission());

    queueMicrotask(() => {
      pushMessage(state, {
        type: "result",
        subtype: "success",
        uuid: "result-uuid-1",
        session_id: "sdk-session-fake",
        stop_reason: "end_turn",
        num_turns: 1,
        total_cost_usd: 0.012,
        duration_ms: 1500,
        duration_api_ms: 1200,
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 1,
          cache_creation_input_tokens: 2
        },
        modelUsage: {
          "claude-sonnet-4-6": {
            inputTokens: 10,
            outputTokens: 5,
            cacheReadInputTokens: 1,
            cacheCreationInputTokens: 2,
            costUSD: 0.012
          }
        }
      });
    });

    const events = await collectEvents(adapter.streamEvents(worker.id), 1);

    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      missionId: "mission-test",
      projectId: "star-test",
      workerId: worker.id,
      occurredAt: "2026-04-26T12:00:00.000Z",
      modelSelection: DEFAULT_MODEL_SELECTION,
      source: "live"
    });
    expect(recorded[0]?.result).toMatchObject({ uuid: "result-uuid-1" });
    expect(events[0]?.payload).toMatchObject({
      [ANDROMEDA_TURN_END_MARKER]: true,
      subtype: "success",
      sessionId: "sdk-session-fake",
      resultUuid: "result-uuid-1",
      totalCostUsd: 0.012,
      durationMs: 1500,
      durationApiMs: 1200,
      turnEndedAt: "2026-04-26T12:00:00.000Z",
      usage: {
        input_tokens: 10,
        output_tokens: 5
      },
      modelSelection: DEFAULT_MODEL_SELECTION,
      requestedModelId: "claude-sonnet-4-6",
      modelUsage: {
        "claude-sonnet-4-6": {
          inputTokens: 10,
          outputTokens: 5
        }
      },
      model: "claude-sonnet-4-6",
      models: ["claude-sonnet-4-6"]
    });
  });

  it("sets model to null and sorts models for multi-model SDK results", async () => {
    const { state, session } = makeFakeSession();
    const factory = () => session as never;
    const adapter = new AndromedaAgentAdapter({
      sessionFactory: factory,
      now: () => "2026-04-26T12:00:00.000Z"
    });

    const worker = await adapter.spawn(fakeMission());

    queueMicrotask(() => {
      pushMessage(state, {
        type: "result",
        subtype: "success",
        uuid: "result-uuid-multi",
        session_id: "sdk-session-fake",
        stop_reason: "end_turn",
        num_turns: 1,
        total_cost_usd: 0.02,
        duration_ms: 1000,
        modelUsage: {
          "claude-sonnet-4-6": { inputTokens: 6, outputTokens: 2 },
          "claude-haiku-4-5": { inputTokens: 4, outputTokens: 3 }
        }
      });
    });

    const events = await collectEvents(adapter.streamEvents(worker.id), 1);

    expect(events[0]?.payload).toMatchObject({
      [ANDROMEDA_TURN_END_MARKER]: true,
      resultUuid: "result-uuid-multi",
      model: null,
      models: ["claude-haiku-4-5", "claude-sonnet-4-6"]
    });
  });

  it("records assistant tool-call usage and enriches assistant-turn audit payloads", async () => {
    const { state, session } = makeFakeSession();
    const factory = () => session as never;
    const recorded: AndromedaAgentToolCallUsageRecordInput[] = [];
    const adapter = new AndromedaAgentAdapter({
      sessionFactory: factory,
      now: () => "2026-04-26T12:00:00.000Z",
      usageRecorder: {
        recordSdkTurn() {
          throw new Error("unexpected turn record");
        },
        recordSdkToolCalls(input) {
          recorded.push(input);
        }
      }
    });

    const worker = await adapter.spawn(fakeMission());

    queueMicrotask(() => {
      pushMessage(state, {
        type: "assistant",
        uuid: "assistant-uuid-1",
        session_id: "sdk-session-fake",
        message: {
          content: [
            { type: "text", text: "Reading files..." },
            {
              type: "tool_use",
              id: "tool-use-1",
              name: "Read",
              input: { file_path: "/tmp/wt-test/README.md" }
            }
          ]
        }
      });
    });

    const events = await collectEvents(adapter.streamEvents(worker.id), 1);

    expect(recorded).toEqual([
      {
        missionId: "mission-test",
        projectId: "star-test",
        workerId: worker.id,
        occurredAt: "2026-04-26T12:00:00.000Z",
        sessionId: "sdk-session-fake",
        assistantMessageId: "assistant-uuid-1",
        modelSelection: DEFAULT_MODEL_SELECTION,
        source: "live",
        toolCalls: [
          {
            id: "tool-use-1",
            index: 0,
            name: "Read",
            input: { file_path: "/tmp/wt-test/README.md" }
          }
        ]
      }
    ]);
    expect(events[0]?.payload).toMatchObject({
      kind: "assistant-turn",
      sessionId: "sdk-session-fake",
      assistantMessageId: "assistant-uuid-1",
      observedAt: "2026-04-26T12:00:00.000Z",
      modelSelection: DEFAULT_MODEL_SELECTION,
      requestedModelId: "claude-sonnet-4-6",
      toolUses: [
        {
          id: "tool-use-1",
          index: 0,
          name: "Read",
          input: { file_path: "/tmp/wt-test/README.md" }
        }
      ]
    });
  });

  it("projects an SDKResultError into a blocker event", async () => {
    const { state, session } = makeFakeSession();
    const factory = () => session as never;
    const adapter = new AndromedaAgentAdapter(factory);

    const worker = await adapter.spawn(fakeMission());

    queueMicrotask(() => {
      pushMessage(state, {
        type: "result",
        subtype: "error_during_execution",
        session_id: "sdk-session-fake",
        stop_reason: null,
        num_turns: 0,
        total_cost_usd: 0,
        duration_ms: 5
      });
    });

    const events = await collectEvents(adapter.streamEvents(worker.id), 1);
    expect(events[0]?.kind).toBe("blocker");
    expect(events[0]?.payload[ANDROMEDA_TURN_END_MARKER]).toBe(true);
  });

  it("projects a system init message into a telemetry event", async () => {
    const { state, session } = makeFakeSession();
    const factory = () => session as never;
    const adapter = new AndromedaAgentAdapter(factory);

    const worker = await adapter.spawn(fakeMission());

    queueMicrotask(() => {
      pushMessage(state, {
        type: "system",
        subtype: "init",
        session_id: "sdk-session-fake",
        cwd: "/tmp/wt-test",
        apiKeySource: "user"
      });
    });

    const events = await collectEvents(adapter.streamEvents(worker.id), 1);
    expect(events[0]?.kind).toBe("telemetry");
    expect(events[0]?.payload).toMatchObject({ subkind: "system", subtype: "init" });
  });
});
