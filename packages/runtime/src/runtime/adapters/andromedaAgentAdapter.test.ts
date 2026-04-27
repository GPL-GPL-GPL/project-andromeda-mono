import { describe, expect, it } from "vitest";

import type { Mission } from "@andromeda/shared/domain/types";

import {
  ANDROMEDA_SESSION_CLOSED_MARKER,
  ANDROMEDA_TURN_END_MARKER,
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
        session_id: "sdk-session-fake",
        message: {
          content: [
            { type: "text", text: "Reading files..." },
            { type: "tool_use", name: "Read", input: { file_path: "/tmp/wt-test/README.md" } }
          ]
        }
      });
    });

    const events = await collectEvents(adapter.streamEvents(worker.id), 1);
    expect(state.sentPrompts).toEqual(["first prompt"]);
    expect(events[0]?.kind).toBe("review");
    expect((events[0]?.payload as { kind: string }).kind).toBe("assistant-turn");
    const payload = events[0]?.payload as {
      toolUses: ReadonlyArray<{ name: string; input: unknown }>;
      text: string;
    };
    expect(payload.toolUses).toEqual([
      { name: "Read", input: { file_path: "/tmp/wt-test/README.md" } }
    ]);
    expect(payload.text).toBe("Reading files...");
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
