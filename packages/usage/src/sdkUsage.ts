import type {
  SdkToolCallUsageConversionInput,
  SdkToolCallUsagePayload,
  SdkTurnUsagePayload,
  SdkUsageConversionInput,
  UsageEvent
} from "./types";
import type { UsageStore } from "./usageStore";

const USAGE_SOURCE = "anthropic-agent-sdk" as const;

interface NormalizedSdkMetadata {
  readonly subtype: string | null;
  readonly sessionId: string | null;
  readonly resultUuid: string | null;
  readonly numTurns: number | null;
  readonly stopReason: string | null;
  readonly durationMs: number | null;
  readonly durationApiMs: number | null;
  readonly totalCostUsd: number | null;
}

interface UsageMetrics {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly reasoningTokens: number;
  readonly costUsd: number | null;
}

export interface SdkUsageRecorder {
  recordSdkTurn(input: SdkUsageConversionInput): void;
  recordSdkToolCalls(input: SdkToolCallUsageConversionInput): void;
}

export function createSdkUsageRecorder(usageStore: UsageStore): SdkUsageRecorder {
  return {
    recordSdkTurn(input: SdkUsageConversionInput): void {
      usageStore.addBatch(sdkResultToUsageEvents(input));
    },
    recordSdkToolCalls(input: SdkToolCallUsageConversionInput): void {
      usageStore.addBatch(sdkToolCallsToUsageEvents(input));
    }
  };
}

export function sdkResultToUsageEvents(
  input: SdkUsageConversionInput
): readonly UsageEvent[] {
  const metadata = normalizeSdkMetadata(input.result);
  const events: UsageEvent[] = [];
  const modelUsage = asRecord(input.result.modelUsage);
  const modelEntries = modelUsage === null
    ? []
    : Object.entries(modelUsage)
        .filter((entry): entry is [string, Readonly<Record<string, unknown>>] =>
          typeof entry[0] === "string" && asRecord(entry[1]) !== null
        )
        .map(([model, usage]) => [model, usage] as const)
        .sort(([a], [b]) => a.localeCompare(b));

  for (const [model, usage] of modelEntries) {
    events.push(
      buildUsageEvent({
        input,
        metadata,
        model,
        metrics: metricsFromModelUsage(usage),
        rawUsage: usage,
        missingTelemetry: false
      })
    );
  }

  if (events.length > 0) {
    return events;
  }

  const aggregateUsage = asRecord(input.result.usage);
  if (aggregateUsage !== null) {
    return [
      buildUsageEvent({
        input,
        metadata,
        model: null,
        metrics: metricsFromAggregateUsage(aggregateUsage, metadata.totalCostUsd),
        rawUsage: aggregateUsage,
        missingTelemetry: false
      })
    ];
  }

  return [
    buildUsageEvent({
      input,
      metadata,
      model: null,
      metrics: zeroMetrics(metadata.totalCostUsd),
      rawUsage: null,
      missingTelemetry: true
    })
  ];
}

export function sdkUsageEventId(input: SdkUsageConversionInput, model: string | null): string {
  const metadata = normalizeSdkMetadata(input.result);
  return buildUsageEventId(input, metadata, model);
}

export function sdkToolCallsToUsageEvents(
  input: SdkToolCallUsageConversionInput
): readonly UsageEvent[] {
  return input.toolCalls.map((toolCall, fallbackIndex) =>
    buildToolCallUsageEvent(input, toolCall, fallbackIndex)
  );
}

export function sdkToolCallUsageEventId(
  input: SdkToolCallUsageConversionInput,
  toolCall: SdkToolCallUsagePayload,
  fallbackIndex = 0
): string {
  return buildToolCallUsageEventId(input, toolCall, fallbackIndex);
}

function buildUsageEvent(args: {
  readonly input: SdkUsageConversionInput;
  readonly metadata: NormalizedSdkMetadata;
  readonly model: string | null;
  readonly metrics: UsageMetrics;
  readonly rawUsage: Readonly<Record<string, unknown>> | null;
  readonly missingTelemetry: boolean;
}): UsageEvent {
  const payload = buildPayload(args);
  return {
    id: buildUsageEventId(args.input, args.metadata, args.model),
    kind: "sdk-turn",
    runtime: "andromeda-agent",
    provider: "anthropic",
    missionId: args.input.missionId,
    projectId: args.input.projectId,
    occurredAt: args.input.occurredAt,
    inputTokens: args.metrics.inputTokens,
    outputTokens: args.metrics.outputTokens,
    cacheReadTokens: args.metrics.cacheReadTokens,
    cacheWriteTokens: args.metrics.cacheWriteTokens,
    reasoningTokens: args.metrics.reasoningTokens,
    costUsd: args.metrics.costUsd,
    model: args.model,
    payload
  };
}

function buildPayload(args: {
  readonly input: SdkUsageConversionInput;
  readonly metadata: NormalizedSdkMetadata;
  readonly model: string | null;
  readonly metrics: UsageMetrics;
  readonly rawUsage: Readonly<Record<string, unknown>> | null;
  readonly missingTelemetry: boolean;
}): Readonly<Record<string, unknown>> {
  const modelSelection = args.input.modelSelection ?? args.input.result.modelSelection ?? null;
  const sdk = compactRecord({
    subtype: args.metadata.subtype,
    sessionId: args.metadata.sessionId,
    resultUuid: args.metadata.resultUuid,
    numTurns: args.metadata.numTurns,
    stopReason: args.metadata.stopReason,
    durationMs: args.metadata.durationMs,
    durationApiMs: args.metadata.durationApiMs,
    totalCostUsd: args.metadata.totalCostUsd
  });

  const payload = compactRecord({
    source: USAGE_SOURCE,
    recordSource: args.input.source ?? "live",
    sdk,
    workerId: args.input.workerId ?? null,
    auditEntryId: args.input.auditEntryId ?? null,
    model: args.model,
    requestedModelId:
      modelSelection?.requested.id ?? readString(args.input.result, "requestedModelId"),
    effectiveModelId: modelSelection?.effective?.id ?? args.model,
    modelSelection,
    usage: args.rawUsage,
    missingTelemetry: args.missingTelemetry ? true : null
  });

  if (args.missingTelemetry) {
    return {
      ...payload,
      missingTelemetryReason: "sdk-result-usage-and-modelUsage-absent"
    };
  }

  return payload;
}

function buildToolCallUsageEvent(
  input: SdkToolCallUsageConversionInput,
  toolCall: SdkToolCallUsagePayload,
  fallbackIndex: number
): UsageEvent {
  const toolIndex = readInteger(toolCall, "index") ?? fallbackIndex;
  const toolId = readString(toolCall, "id");
  const toolName = readString(toolCall, "name") ?? "unknown";
  return {
    id: buildToolCallUsageEventId(input, toolCall, fallbackIndex),
    kind: "sdk-tool-call",
    runtime: "andromeda-agent",
    provider: "anthropic",
    missionId: input.missionId,
    projectId: input.projectId,
    occurredAt: input.occurredAt,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    costUsd: null,
    model: null,
    payload: compactRecord({
      source: USAGE_SOURCE,
      recordSource: input.source ?? "live",
      workerId: input.workerId ?? null,
      auditEntryId: input.auditEntryId ?? null,
      sdk: compactRecord({
        sessionId: input.sessionId ?? null,
        assistantMessageId: input.assistantMessageId ?? null
      }),
      requestedModelId: input.modelSelection?.requested.id ?? null,
      effectiveModelId: input.modelSelection?.effective?.id ?? null,
      modelSelection: input.modelSelection ?? null,
      tool: compactRecord({
        id: toolId,
        index: toolIndex,
        name: toolName,
        input: toolCall.input ?? null
      })
    })
  };
}

function buildToolCallUsageEventId(
  input: SdkToolCallUsageConversionInput,
  toolCall: SdkToolCallUsagePayload,
  fallbackIndex: number
): string {
  const toolIndex = readInteger(toolCall, "index") ?? fallbackIndex;
  const toolPart = readString(toolCall, "id") ?? `index-${toolIndex}`;
  const assistantMessageId = input.assistantMessageId ?? null;
  if (assistantMessageId !== null) {
    return joinIdParts("sdk-tool-call", "assistant", assistantMessageId, "tool", toolPart);
  }
  return joinIdParts(
    "sdk-tool-call",
    "session",
    input.sessionId ?? "none",
    "at",
    input.occurredAt,
    "tool",
    toolPart
  );
}

function normalizeSdkMetadata(result: SdkTurnUsagePayload): NormalizedSdkMetadata {
  return {
    subtype: readString(result, "subtype"),
    sessionId: readString(result, "sessionId") ?? readString(result, "session_id"),
    resultUuid: readString(result, "resultUuid") ?? readString(result, "uuid"),
    numTurns: readInteger(result, "numTurns") ?? readInteger(result, "num_turns"),
    stopReason: readString(result, "stopReason") ?? readString(result, "stop_reason"),
    durationMs: readFiniteNumber(result, "durationMs") ?? readFiniteNumber(result, "duration_ms"),
    durationApiMs:
      readFiniteNumber(result, "durationApiMs") ?? readFiniteNumber(result, "duration_api_ms"),
    totalCostUsd:
      readFiniteNumber(result, "totalCostUsd") ?? readFiniteNumber(result, "total_cost_usd")
  };
}

function metricsFromModelUsage(usage: Readonly<Record<string, unknown>>): UsageMetrics {
  return {
    inputTokens: readToken(usage, "inputTokens", "input_tokens"),
    outputTokens: readToken(usage, "outputTokens", "output_tokens"),
    cacheReadTokens: readToken(
      usage,
      "cacheReadInputTokens",
      "cache_read_input_tokens",
      "cacheReadTokens",
      "cache_read_tokens"
    ),
    cacheWriteTokens: readToken(
      usage,
      "cacheCreationInputTokens",
      "cache_creation_input_tokens",
      "cacheWriteTokens",
      "cache_write_tokens"
    ),
    reasoningTokens: readToken(usage, "reasoningTokens", "reasoning_tokens", "thinking_tokens"),
    costUsd: readFiniteNumber(usage, "costUSD") ?? readFiniteNumber(usage, "costUsd") ?? null
  };
}

function metricsFromAggregateUsage(
  usage: Readonly<Record<string, unknown>>,
  totalCostUsd: number | null
): UsageMetrics {
  return {
    inputTokens: readToken(usage, "inputTokens", "input_tokens"),
    outputTokens: readToken(usage, "outputTokens", "output_tokens"),
    cacheReadTokens: readToken(
      usage,
      "cacheReadInputTokens",
      "cache_read_input_tokens",
      "cacheReadTokens",
      "cache_read_tokens"
    ),
    cacheWriteTokens: readToken(
      usage,
      "cacheCreationInputTokens",
      "cache_creation_input_tokens",
      "cacheWriteTokens",
      "cache_write_tokens"
    ),
    reasoningTokens: readToken(usage, "reasoningTokens", "reasoning_tokens", "thinking_tokens"),
    costUsd: totalCostUsd
  };
}

function zeroMetrics(totalCostUsd: number | null): UsageMetrics {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    costUsd: totalCostUsd
  };
}

function buildUsageEventId(
  input: SdkUsageConversionInput,
  metadata: NormalizedSdkMetadata,
  model: string | null
): string {
  const rowPart = model === null ? "aggregate" : `model:${model}`;
  if (metadata.resultUuid !== null) {
    return joinIdParts("sdk-turn", "result", metadata.resultUuid, rowPart);
  }
  if (metadata.sessionId !== null && metadata.numTurns !== null) {
    return joinIdParts(
      "sdk-turn",
      "session",
      metadata.sessionId,
      `turn-${metadata.numTurns}`,
      rowPart
    );
  }
  return joinIdParts(
    "sdk-turn",
    "fallback",
    input.missionId ?? "none",
    input.projectId ?? "none",
    input.occurredAt,
    rowPart
  );
}

function joinIdParts(...parts: readonly string[]): string {
  return parts.map(escapeIdPart).join(":");
}

function escapeIdPart(value: string): string {
  return encodeURIComponent(value).replace(/%/g, "~");
}

function readString(record: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = record[key];
  if (typeof value !== "string") {
    return null;
  }
  return value.length > 0 ? value : null;
}

function readInteger(record: Readonly<Record<string, unknown>>, key: string): number | null {
  const value = readFiniteNumber(record, key);
  if (value === null) {
    return null;
  }
  return Math.trunc(value);
}

function readFiniteNumber(record: Readonly<Record<string, unknown>>, key: string): number | null {
  return toFiniteNumber(record[key]);
}

function readToken(record: Readonly<Record<string, unknown>>, ...keys: readonly string[]): number {
  for (const key of keys) {
    const value = toFiniteNumber(record[key]);
    if (value !== null) {
      return Math.max(0, Math.trunc(value));
    }
  }
  return 0;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Readonly<Record<string, unknown>>;
}

function compactRecord(
  record: Readonly<Record<string, unknown | null>>
): Readonly<Record<string, unknown>> {
  const compact: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== null && value !== undefined) {
      compact[key] = value;
    }
  }
  return compact;
}
