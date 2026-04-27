import { randomUUID } from "node:crypto";

import type {
  AndromedaEvent,
  AndromedaEventKind,
  Mission,
  WorkerProvider,
  WorkerRole,
  WorkerRuntime,
  WorkerUnit
} from "@andromeda/shared/domain/types";

/**
 * Per-million-token list price for a single model. All four axes are tracked
 * separately so cache-aware billing (Anthropic prompt caching, OpenAI cached
 * input) can be priced exactly without lossy averaging.
 *
 * Units: USD per 1,000,000 tokens.
 *
 * Note: in the original (single-package) Andromeda this type lived in
 * `@main/usage/apiCostAttributor`. The monorepo's `@andromeda/usage` package
 * is implemented in a separate phase round; until that lands, the runtime
 * package carries its own minimal pricing table so `estimatePromptCostUsd`
 * does not depend on a not-yet-populated package. Phase 6 will collapse the
 * two by re-exporting from `@andromeda/usage`.
 */
export interface ApiModelPricing {
  readonly inputPerMillion: number;
  readonly outputPerMillion: number;
  readonly cacheReadPerMillion: number;
  readonly cacheWritePerMillion: number;
}

/**
 * Local pricing table mirror. See `apiCostAttributor.defaultModelPricing` in
 * the original package for sourcing notes (last refreshed 2026-04-26 against
 * Anthropic and OpenAI list prices).
 */
export const RUNTIME_MODEL_PRICING_TABLE: Readonly<Record<string, ApiModelPricing>> = {
  "claude-opus-4-7": {
    inputPerMillion: 15,
    outputPerMillion: 75,
    cacheReadPerMillion: 1.5,
    cacheWritePerMillion: 18.75
  },
  "claude-sonnet-4-6": {
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75
  },
  "claude-haiku-4-5": {
    inputPerMillion: 1,
    outputPerMillion: 5,
    cacheReadPerMillion: 0.1,
    cacheWritePerMillion: 1.25
  },
  "gpt-5": {
    inputPerMillion: 1.25,
    outputPerMillion: 10,
    cacheReadPerMillion: 0.125,
    cacheWritePerMillion: 1.25
  },
  "gpt-5-mini": {
    inputPerMillion: 0.25,
    outputPerMillion: 2,
    cacheReadPerMillion: 0.025,
    cacheWritePerMillion: 0.25
  },
  "gpt-4o": {
    inputPerMillion: 2.5,
    outputPerMillion: 10,
    cacheReadPerMillion: 1.25,
    cacheWritePerMillion: 2.5
  },
  "gpt-4o-mini": {
    inputPerMillion: 0.15,
    outputPerMillion: 0.6,
    cacheReadPerMillion: 0.075,
    cacheWritePerMillion: 0.15
  }
};

const DEFAULT_OPENAI_MODEL = "gpt-4o";
const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-6";
const DEFAULT_ANTHROPIC_MAX_TOKENS = 4_096;

export interface ApiSpawnInit {
  readonly mission: Mission;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Readonly<Record<string, unknown>>;
  readonly runtime: WorkerRuntime;
  readonly provider: WorkerProvider;
  readonly role: WorkerRole;
  readonly logScope: string;
  readonly fetchImpl?: typeof fetch;
}

export interface ApiWorkerHandle {
  readonly worker: WorkerUnit;
  readonly mission: Mission;
  readonly response: Response;
  readonly controller: AbortController;
  readonly logScope: string;
  readonly runtime: WorkerRuntime;
}

/**
 * Open a streaming SSE/HTTP request against an LLM provider and return a worker
 * handle. The caller owns event iteration via {@link iterateSseEvents} and stop
 * via {@link abortApiWorker}.
 */
export async function openApiStream(init: ApiSpawnInit): Promise<ApiWorkerHandle> {
  const { mission, url, headers, body, runtime, provider, role, logScope } = init;
  const fetchImpl = init.fetchImpl ?? fetch;
  const controller = new AbortController();

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal
    });
  } catch (err) {
    console.error(`[${logScope}] fetch failed`, err);
    throw err;
  }

  if (!response.ok || response.body === null) {
    const detail = response.body === null ? "empty body" : `status ${response.status}`;
    let bodyText = "";
    try {
      bodyText = await response.text();
    } catch {
      bodyText = "";
    }
    console.error(`[${logScope}] non-streaming response: ${detail}`, bodyText.slice(0, 500));
    throw new Error(`${logScope}: provider returned non-streaming response (${detail})`);
  }

  const worker: WorkerUnit = {
    id: randomUUID(),
    runtime,
    provider,
    role,
    status: "running",
    currentMissionId: mission.id,
    currentStarId: mission.targetStarId,
    route: [],
    invokedSkills: [],
    controlGroupId: null,
    safetyPolicyId: ""
  };

  return { worker, mission, response, controller, logScope, runtime };
}

export function abortApiWorker(handle: ApiWorkerHandle): void {
  if (!handle.controller.signal.aborted) {
    handle.controller.abort();
  }
}

/**
 * Async-iterate a Server-Sent-Events stream, yielding one Andromeda event per
 * `data:` chunk. Recognizes OpenAI's `data: [DONE]` terminator and Anthropic's
 * `event: ...` framing. Aggregated usage is yielded as a final event when the
 * stream closes.
 */
export async function* iterateSseEvents(handle: ApiWorkerHandle): AsyncGenerator<AndromedaEvent> {
  const { response, mission, worker, logScope, runtime } = handle;
  if (response.body === null) {
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  const aggregated = newUsageAggregator();
  let aborted = false;

  const stamp = (kind: AndromedaEventKind, payload: Record<string, unknown>): AndromedaEvent => ({
    id: randomUUID(),
    kind,
    occurredAt: new Date().toISOString(),
    projectId: null,
    missionId: mission.id,
    workerId: worker.id,
    payload
  });

  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (handle.controller.signal.aborted) {
          aborted = true;
          break;
        }
        console.error(`[${logScope}] read error`, err);
        throw err;
      }
      if (chunk.done) {
        break;
      }
      buffer += decoder.decode(chunk.value, { stream: true });

      let boundary = findEventBoundary(buffer);
      while (boundary !== null) {
        const rawEvent = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary.length);
        const parsed = parseSseEvent(rawEvent);
        if (parsed === null) {
          boundary = findEventBoundary(buffer);
          continue;
        }

        if (parsed.data === "[DONE]") {
          // Flush any tail and end.
          buffer = "";
          break;
        }

        const interpreted = interpretSseData(parsed.data, runtime);
        accumulateUsage(aggregated, interpreted);
        yield stamp(interpreted.kind, {
          eventName: parsed.event,
          data: interpreted.data
        });

        boundary = findEventBoundary(buffer);
      }
    }

    // Flush the buffer's trailing partial event if any (rare; provider should
    // always end with a blank line, but be defensive).
    const tail = buffer.trim();
    if (tail.length > 0) {
      const parsed = parseSseEvent(tail);
      if (parsed !== null && parsed.data !== "[DONE]") {
        const interpreted = interpretSseData(parsed.data, runtime);
        accumulateUsage(aggregated, interpreted);
        yield stamp(interpreted.kind, {
          eventName: parsed.event,
          data: interpreted.data
        });
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignored
    }
  }

  yield stamp("usage", {
    aggregated: {
      inputTokens: aggregated.inputTokens,
      outputTokens: aggregated.outputTokens,
      cacheReadTokens: aggregated.cacheReadTokens,
      cacheWriteTokens: aggregated.cacheWriteTokens,
      reasoningTokens: aggregated.reasoningTokens,
      model: aggregated.model
    },
    aborted
  });
}

interface UsageAggregator {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  model: string | null;
}

function newUsageAggregator(): UsageAggregator {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    model: null
  };
}

interface InterpretedSse {
  readonly kind: AndromedaEventKind;
  readonly data: unknown;
}

function interpretSseData(rawData: string, runtime: WorkerRuntime): InterpretedSse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    return { kind: "telemetry", data: { raw: rawData } };
  }

  if (typeof parsed !== "object" || parsed === null) {
    return { kind: "telemetry", data: parsed };
  }

  const obj = parsed as Record<string, unknown>;
  const hasUsage =
    obj["usage"] !== undefined ||
    (obj["message"] !== undefined &&
      typeof obj["message"] === "object" &&
      obj["message"] !== null &&
      (obj["message"] as Record<string, unknown>)["usage"] !== undefined);
  const hasError =
    obj["error"] !== undefined ||
    (obj["type"] === "error" && runtime === "anthropic-api") ||
    obj["is_error"] === true;

  if (hasError) {
    return { kind: "blocker", data: obj };
  }
  if (hasUsage) {
    return { kind: "usage", data: obj };
  }
  return { kind: "telemetry", data: obj };
}

function accumulateUsage(agg: UsageAggregator, interpreted: InterpretedSse): void {
  if (interpreted.kind !== "usage") {
    if (
      typeof interpreted.data === "object" &&
      interpreted.data !== null &&
      typeof (interpreted.data as Record<string, unknown>)["model"] === "string" &&
      agg.model === null
    ) {
      agg.model = (interpreted.data as Record<string, unknown>)["model"] as string;
    }
    return;
  }

  const data = interpreted.data;
  if (typeof data !== "object" || data === null) {
    return;
  }

  const obj = data as Record<string, unknown>;
  if (typeof obj["model"] === "string" && agg.model === null) {
    agg.model = obj["model"];
  }
  const usage = (obj["usage"] ??
    (typeof obj["message"] === "object" && obj["message"] !== null
      ? (obj["message"] as Record<string, unknown>)["usage"]
      : undefined)) as Record<string, unknown> | undefined;
  if (usage === undefined) {
    return;
  }

  agg.inputTokens += pickNumber(usage, "input_tokens", "prompt_tokens") ?? 0;
  agg.outputTokens += pickNumber(usage, "output_tokens", "completion_tokens") ?? 0;
  agg.cacheReadTokens += pickNumber(usage, "cache_read_input_tokens", "cached_tokens") ?? 0;
  agg.cacheWriteTokens += pickNumber(usage, "cache_creation_input_tokens") ?? 0;
  agg.reasoningTokens += pickNumber(usage, "reasoning_tokens") ?? 0;
}

function pickNumber(
  obj: Record<string, unknown>,
  ...keys: readonly string[]
): number | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }
  return undefined;
}

interface ParsedSseEvent {
  readonly event: string | null;
  readonly data: string;
}

function parseSseEvent(rawEvent: string): ParsedSseEvent | null {
  const lines = rawEvent.split(/\r?\n/);
  let event: string | null = null;
  const dataLines: string[] = [];
  for (const line of lines) {
    if (line.length === 0 || line.startsWith(":")) {
      continue;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") {
      event = value;
    } else if (field === "data") {
      dataLines.push(value);
    }
  }
  if (dataLines.length === 0) {
    return null;
  }
  return { event, data: dataLines.join("\n") };
}

interface EventBoundary {
  readonly index: number;
  readonly length: number;
}

function findEventBoundary(buffer: string): EventBoundary | null {
  const lf = buffer.indexOf("\n\n");
  const crlf = buffer.indexOf("\r\n\r\n");
  if (lf === -1 && crlf === -1) {
    return null;
  }
  if (lf === -1) {
    return { index: crlf, length: 4 };
  }
  if (crlf === -1) {
    return { index: lf, length: 2 };
  }
  return crlf < lf ? { index: crlf, length: 4 } : { index: lf, length: 2 };
}

/**
 * Pre-estimate the cost (USD) of a mission for an API runtime. Uses a
 * `chars / 4` token-count heuristic on the mission prompt — a coarse stand-in
 * for tiktoken/Anthropic counting that lands within ~30% of the real number for
 * typical English/code prompts.
 *
 * Output tokens are unknown ahead of time; we assume 25% of the input tokens as
 * a default expansion. Phase 6 will replace this with a real tokenizer + the
 * mission's actual sampled output, captured by `apiCostAttributor` from
 * streamed usage events.
 */
export function estimatePromptCostUsd(
  mission: Mission,
  defaultModel: string,
  pricing: Readonly<Record<string, ApiModelPricing>> = RUNTIME_MODEL_PRICING_TABLE
): number | null {
  const modelPricing = pricing[defaultModel];
  if (modelPricing === undefined) {
    return null;
  }
  const inputTokens = Math.ceil(mission.prompt.length / 4);
  const outputTokens = Math.ceil(inputTokens * 0.25);
  const million = 1_000_000;
  const input = (inputTokens * modelPricing.inputPerMillion) / million;
  const output = (outputTokens * modelPricing.outputPerMillion) / million;
  return input + output;
}

export const apiClientDefaults = {
  openAiUrl: "https://api.openai.com/v1/chat/completions",
  anthropicUrl: "https://api.anthropic.com/v1/messages",
  anthropicVersion: "2023-06-01",
  defaultOpenAiModel: DEFAULT_OPENAI_MODEL,
  defaultAnthropicModel: DEFAULT_ANTHROPIC_MODEL,
  defaultAnthropicMaxTokens: DEFAULT_ANTHROPIC_MAX_TOKENS
} as const;
