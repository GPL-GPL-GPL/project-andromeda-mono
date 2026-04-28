import { describe, expect, it } from "vitest";

import {
  createSdkUsageRecorder,
  sdkToolCallsToUsageEvents,
  sdkToolCallUsageEventId,
  sdkResultToUsageEvents,
  sdkUsageEventId
} from "./sdkUsage";
import { SqliteUsageStore } from "./usageStore";

const sdkResult = {
  type: "result",
  subtype: "success",
  session_id: "session-1",
  uuid: "result-1",
  num_turns: 2,
  total_cost_usd: 0.05,
  duration_ms: 1200,
  duration_api_ms: 900,
  usage: {
    input_tokens: 10,
    output_tokens: 5,
    cache_read_input_tokens: 2,
    cache_creation_input_tokens: 3
  },
  modelUsage: {
    "claude-haiku-4-5": {
      inputTokens: 1,
      outputTokens: 2,
      cacheReadInputTokens: 3,
      cacheCreationInputTokens: 4,
      costUSD: 0.01
    },
    "claude-sonnet-4-6": {
      inputTokens: 10,
      outputTokens: 20,
      cacheReadInputTokens: 30,
      cacheCreationInputTokens: 40,
      costUSD: 0.04
    }
  }
};

describe("sdkResultToUsageEvents", () => {
  it("converts SDK modelUsage rows into deterministic sdk-turn usage events", () => {
    const input = {
      missionId: "mission-1",
      projectId: "project-1",
      workerId: "worker-1",
      occurredAt: "2026-04-26T12:00:00.000Z",
      result: sdkResult,
      source: "live" as const
    };

    const events = sdkResultToUsageEvents(input);

    expect(events.map((event) => event.model)).toEqual([
      "claude-haiku-4-5",
      "claude-sonnet-4-6"
    ]);
    expect(events[0]).toMatchObject({
      id: sdkUsageEventId(input, "claude-haiku-4-5"),
      kind: "sdk-turn",
      runtime: "andromeda-agent",
      provider: "anthropic",
      inputTokens: 1,
      outputTokens: 2,
      cacheReadTokens: 3,
      cacheWriteTokens: 4,
      costUsd: 0.01
    });
    expect(events[0]?.payload).toMatchObject({
      source: "anthropic-agent-sdk",
      recordSource: "live",
      workerId: "worker-1",
      sdk: {
        sessionId: "session-1",
        resultUuid: "result-1",
        numTurns: 2,
        durationMs: 1200,
        durationApiMs: 900,
        totalCostUsd: 0.05
      }
    });
  });

  it("falls back to an aggregate usage row when modelUsage is absent", () => {
    const events = sdkResultToUsageEvents({
      missionId: "mission-1",
      projectId: "project-1",
      occurredAt: "2026-04-26T12:00:00.000Z",
      result: {
        subtype: "success",
        resultUuid: "result-aggregate",
        sessionId: "session-1",
        numTurns: 1,
        totalCostUsd: 0.02,
        usage: {
          input_tokens: 8,
          output_tokens: 9,
          cache_read_input_tokens: 1,
          cache_creation_input_tokens: 2
        }
      }
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      model: null,
      inputTokens: 8,
      outputTokens: 9,
      cacheReadTokens: 1,
      cacheWriteTokens: 2,
      costUsd: 0.02
    });
  });
});

describe("sdkToolCallsToUsageEvents", () => {
  it("converts SDK tool calls into deterministic zero-cost occurrence events", () => {
    const input = {
      missionId: "mission-1",
      projectId: "project-1",
      workerId: "worker-1",
      occurredAt: "2026-04-26T12:00:00.000Z",
      sessionId: "session-1",
      assistantMessageId: "assistant-1",
      toolCalls: [
        {
          id: "tool-1",
          index: 0,
          name: "Read",
          input: { file_path: "README.md" }
        }
      ],
      source: "live" as const
    };

    const events = sdkToolCallsToUsageEvents(input);

    expect(events).toEqual([
      expect.objectContaining({
        id: sdkToolCallUsageEventId(input, input.toolCalls[0]!, 0),
        kind: "sdk-tool-call",
        runtime: "andromeda-agent",
        provider: "anthropic",
        missionId: "mission-1",
        projectId: "project-1",
        occurredAt: "2026-04-26T12:00:00.000Z",
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        costUsd: null,
        model: null
      })
    ]);
    expect(events[0]?.payload).toMatchObject({
      recordSource: "live",
      workerId: "worker-1",
      sdk: {
        sessionId: "session-1",
        assistantMessageId: "assistant-1"
      },
      tool: {
        id: "tool-1",
        index: 0,
        name: "Read",
        input: { file_path: "README.md" }
      }
    });
  });

  it("falls back to session, timestamp, and index when assistant and tool ids are missing", () => {
    const input = {
      missionId: "mission-1",
      projectId: "project-1",
      occurredAt: "2026-04-26T12:00:00.000Z",
      sessionId: "session-1",
      toolCalls: [{ index: 2, name: "Bash", input: { command: "pwd" } }]
    };

    expect(sdkToolCallsToUsageEvents(input)[0]?.id).toBe(
      "sdk-tool-call:session:session-1:at:2026-04-26T12~3A00~3A00.000Z:tool:index-2"
    );
  });
});

describe("createSdkUsageRecorder", () => {
  it("writes live SDK usage to a store and suppresses duplicate result ids", () => {
    const store = new SqliteUsageStore();
    const recorder = createSdkUsageRecorder(store);

    const input = {
      missionId: "mission-1",
      projectId: "project-1",
      occurredAt: "2026-04-26T12:00:00.000Z",
      result: sdkResult,
      source: "live" as const
    };

    recorder.recordSdkTurn(input);
    recorder.recordSdkTurn({
      ...input,
      result: {
        ...sdkResult,
        modelUsage: {
          "claude-sonnet-4-6": {
            inputTokens: 999,
            outputTokens: 999,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            costUSD: 9
          }
        }
      }
    });

    const events = store.query({});
    expect(events.map((event) => event.id)).toEqual([
      "sdk-turn:result:result-1:model~3Aclaude-haiku-4-5",
      "sdk-turn:result:result-1:model~3Aclaude-sonnet-4-6"
    ]);
    expect(events.find((event) => event.model === "claude-sonnet-4-6")?.inputTokens).toBe(10);
  });

  it("writes live SDK tool-call usage and suppresses duplicate tool ids", () => {
    const store = new SqliteUsageStore();
    const recorder = createSdkUsageRecorder(store);
    const input = {
      missionId: "mission-1",
      projectId: "project-1",
      occurredAt: "2026-04-26T12:00:00.000Z",
      sessionId: "session-1",
      assistantMessageId: "assistant-1",
      toolCalls: [
        {
          id: "tool-1",
          index: 0,
          name: "Read",
          input: { file_path: "README.md" }
        }
      ],
      source: "live" as const
    };

    recorder.recordSdkToolCalls(input);
    recorder.recordSdkToolCalls({
      ...input,
      toolCalls: [{ ...input.toolCalls[0]!, name: "Write" }]
    });

    const events = store.query({});
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: "sdk-tool-call:assistant:assistant-1:tool:tool-1",
      kind: "sdk-tool-call"
    });
    expect(events[0]?.payload).toMatchObject({
      tool: { name: "Read" }
    });
  });
});
