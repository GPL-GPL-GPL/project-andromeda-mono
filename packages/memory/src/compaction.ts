import { randomUUID } from "node:crypto";

import type { ContextPolicy } from "@andromeda/shared/domain/types";
import type { CompactionSnapshot } from "@andromeda/shared/memory/types";

import type { EmbeddingProvider } from "./embeddingProvider";

export interface CompactionPromptTemplate {
  readonly id: string;
  readonly system: string;
  readonly userTemplate: string;
  readonly tokenBudget: number;
}

export const defaultCompactionPromptTemplate: CompactionPromptTemplate = {
  id: "andromeda.compaction.default.v1",
  system:
    "You are Andromeda's compaction summarizer. Preserve mission intent, " +
    "open questions, and unresolved blockers. Drop resolved scaffolding chatter.",
  userTemplate:
    "Mission: {{missionId}}\n" +
    "Policy: {{policyId}}\n" +
    "Source nodes:\n{{nodes}}\n\n" +
    "Produce a compact, faithful summary under {{tokenBudget}} tokens.",
  tokenBudget: 2048
};

export interface CompactionInput {
  readonly context: string;
  readonly policy: ContextPolicy;
  readonly provider?: EmbeddingProvider;
  /** Optional mission id stamped into the rendered prompt. */
  readonly missionId?: string;
}

/**
 * Heuristic token estimator. English text averages ~4 chars/token; this is a
 * placeholder until a real tokenizer (tiktoken for OpenAI, the Anthropic
 * counter for Claude) is wired in. Per-runtime swap point: callers should
 * replace this when constructing a `Compactor` with the appropriate tokenizer.
 *
 * `DefaultCompactor` uses `countTokensViaAnthropic` (network) when an API key
 * is available, falling back to this function on error or no key.
 */
export function estimateTokens(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  return Math.ceil(text.length / 4);
}

/**
 * Substitute placeholder slots in the prompt template's `userTemplate`. Used
 * by `Compactor.compact` when wiring the LLM call. Exposed so tests
 * and external callers can preview the rendered prompt without invoking a
 * provider.
 */
export function renderCompactionPrompt(
  template: CompactionPromptTemplate,
  vars: {
    readonly missionId: string;
    readonly policyId: string;
    readonly nodes: string;
    readonly tokenBudget: number;
  }
): string {
  return template.userTemplate
    .replace("{{missionId}}", vars.missionId)
    .replace("{{policyId}}", vars.policyId)
    .replace("{{nodes}}", vars.nodes)
    .replace("{{tokenBudget}}", String(vars.tokenBudget));
}

export interface Compactor {
  compact(input: CompactionInput): Promise<CompactionSnapshot>;
}

// ---------------------------------------------------------------------------
// Anthropic LLM call (Round 4)
// ---------------------------------------------------------------------------

const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_COUNT_TOKENS_URL = "https://api.anthropic.com/v1/messages/count_tokens";
const ANTHROPIC_VERSION = "2023-06-01";
/** Cheap model for compaction work. */
const COMPACTION_MODEL = "claude-haiku-4-5";

export interface DefaultCompactorOptions {
  /** Override `fetch` (used by tests to mock the Anthropic call). */
  readonly fetchImpl?: typeof fetch;
  /** Override `process.env.ANTHROPIC_API_KEY` (used by tests). */
  readonly apiKey?: string | null;
  /** Override the LLM model used for compaction. */
  readonly model?: string;
}

interface AnthropicMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
}

/**
 * Aggregate an Anthropic SSE stream of `messages` events into a single text
 * string. Duplicated locally — intentionally NOT importing
 * `apiClient.iterateSseEvents` so the memory module stays self-contained and
 * can be swapped onto a different provider without rewiring imports.
 */
async function aggregateAnthropicStream(response: Response): Promise<string> {
  if (response.body === null) {
    throw new Error("compaction: anthropic response body was null");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let aggregated = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let boundary = findEventBoundary(buffer);
      while (boundary !== null) {
        const rawEvent = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary.length);
        const text = extractTextFromSseEvent(rawEvent);
        if (text !== null) {
          aggregated += text;
        }
        boundary = findEventBoundary(buffer);
      }
    }
    const tail = buffer.trim();
    if (tail.length > 0) {
      const text = extractTextFromSseEvent(tail);
      if (text !== null) {
        aggregated += text;
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignored
    }
  }
  return aggregated;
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
 * Pull the streamed `text_delta` (or top-level `content[].text`) from one SSE
 * event. Returns null when the event has no useful text payload (start
 * markers, ping events, terminal `[DONE]`, etc.).
 */
function extractTextFromSseEvent(rawEvent: string): string | null {
  const lines = rawEvent.split(/\r?\n/);
  const dataLines: string[] = [];
  for (const line of lines) {
    if (line.length === 0 || line.startsWith(":")) {
      continue;
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
    }
  }
  if (dataLines.length === 0) {
    return null;
  }
  const data = dataLines.join("\n");
  if (data === "[DONE]") {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  // Streaming delta: `content_block_delta` -> `delta.text`.
  const delta = obj["delta"];
  if (typeof delta === "object" && delta !== null) {
    const deltaObj = delta as Record<string, unknown>;
    const text = deltaObj["text"];
    if (typeof text === "string") {
      return text;
    }
  }
  // Non-streaming or single-shot fallback: `message.content[0].text`.
  const message = obj["message"];
  if (typeof message === "object" && message !== null) {
    const messageObj = message as Record<string, unknown>;
    const content = messageObj["content"];
    if (Array.isArray(content) && content.length > 0) {
      const first = content[0];
      if (typeof first === "object" && first !== null) {
        const firstObj = first as Record<string, unknown>;
        const text = firstObj["text"];
        if (typeof text === "string") {
          return text;
        }
      }
    }
  }
  return null;
}

/**
 * Call the Anthropic count_tokens endpoint. Returns the input token count or
 * null if the call fails / times out — the caller falls back to the chars/4
 * heuristic in that case. REQUIRES_ANTHROPIC_KEY.
 */
async function countTokensViaAnthropic(
  apiKey: string,
  model: string,
  system: string,
  messages: readonly AnthropicMessage[],
  fetchImpl: typeof fetch
): Promise<number | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetchImpl(ANTHROPIC_COUNT_TOKENS_URL, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
        "content-type": "application/json"
      },
      body: JSON.stringify({ model, system, messages }),
      signal: controller.signal
    });
    if (!response.ok) {
      console.error(
        `compaction.countTokensViaAnthropic: non-OK status ${response.status}`
      );
      return null;
    }
    const json = (await response.json()) as Record<string, unknown>;
    const count = json["input_tokens"];
    if (typeof count === "number" && Number.isFinite(count)) {
      return count;
    }
    return null;
  } catch (error) {
    console.error(
      "compaction.countTokensViaAnthropic failed",
      error instanceof Error ? error.stack ?? error.message : error
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Default compactor.
 *
 * When `ANTHROPIC_API_KEY` is present, performs a real LLM-driven compaction
 * via the Anthropic messages streaming endpoint (REQUIRES_ANTHROPIC_KEY). On
 * any failure (network error, non-OK status, parse error) the compactor falls
 * back to the deterministic placeholder summary so callers stay
 * offline-capable. The LLM call NEVER throws out of `compact`.
 *
 * Token counting uses the Anthropic count_tokens endpoint when the API key is
 * present (REQUIRES_ANTHROPIC_KEY) and falls back to the `estimateTokens`
 * chars/4 heuristic on failure or when offline.
 *
 * `tokensAfter` reflects the produced summary's accurate count where
 * available; if the produced summary exceeds the policy budget we keep
 * `tokensAfter = tokensBefore` and surface a `[WARN]` flag in the summary
 * text so reviewers can spot it.
 */
export class DefaultCompactor implements Compactor {
  private readonly fetchImpl: typeof fetch;
  private readonly apiKeyOverride: string | null | undefined;
  private readonly model: string;

  public constructor(options: DefaultCompactorOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.apiKeyOverride = options.apiKey;
    this.model = options.model ?? COMPACTION_MODEL;
  }

  public async compact(input: CompactionInput): Promise<CompactionSnapshot> {
    const { context, policy } = input;
    const tokenBudget = policy.tokenBudget;
    const policyId = policy.id;
    const apiKey = this.resolveApiKey();
    const missionId = input.missionId ?? "<unknown-mission>";

    // Try Anthropic count_tokens for the input first; fall back to chars/4.
    let tokensBefore: number;
    if (apiKey !== null) {
      // REQUIRES_ANTHROPIC_KEY
      const counted = await countTokensViaAnthropic(
        apiKey,
        this.model,
        defaultCompactionPromptTemplate.system,
        [{ role: "user", content: context }],
        this.fetchImpl
      );
      tokensBefore = counted ?? estimateTokens(context);
    } else {
      tokensBefore = estimateTokens(context);
    }

    let outputSummary: string;
    let tokensAfter: number;

    if (apiKey === null) {
      // Offline / no API key: emit deterministic placeholder so dependent
      // code (graph writes, eval fixtures) has a stable shape to consume.
      // (No provider available — placeholder summary only.)
      const placeholder =
        `[compacted ${tokensBefore} -> targeted ${tokenBudget} tokens via policy ${policyId}; ` +
        `placeholder summary pending LLM wiring]`;
      const placeholderTokens = estimateTokens(placeholder);
      tokensAfter = placeholderTokens > tokenBudget ? tokensBefore : placeholderTokens;
      outputSummary =
        placeholderTokens > tokenBudget
          ? `${placeholder} [WARN: placeholder exceeded budget; tokensAfter held at tokensBefore]`
          : placeholder;
    } else {
      // REQUIRES_ANTHROPIC_KEY
      const userPrompt = renderCompactionPrompt(defaultCompactionPromptTemplate, {
        missionId,
        policyId,
        nodes: context,
        tokenBudget
      });
      const llmSummary = await this.invokeAnthropicCompaction(
        apiKey,
        defaultCompactionPromptTemplate.system,
        userPrompt,
        tokenBudget
      );
      if (llmSummary === null) {
        // LLM call failed; fall back to deterministic placeholder so the
        // overall `compact` surface stays non-throwing.
        const placeholder =
          `[compacted ${tokensBefore} -> targeted ${tokenBudget} tokens via policy ${policyId}; ` +
          `placeholder summary after LLM failure]`;
        const placeholderTokens = estimateTokens(placeholder);
        tokensAfter = placeholderTokens > tokenBudget ? tokensBefore : placeholderTokens;
        outputSummary =
          placeholderTokens > tokenBudget
            ? `${placeholder} [WARN: placeholder exceeded budget; tokensAfter held at tokensBefore]`
            : placeholder;
      } else {
        outputSummary = llmSummary;
        const summaryTokens =
          (await countTokensViaAnthropic(
            apiKey,
            this.model,
            defaultCompactionPromptTemplate.system,
            [{ role: "user", content: outputSummary }],
            this.fetchImpl
          )) ?? estimateTokens(outputSummary);
        if (summaryTokens > tokenBudget) {
          // Hold tokensAfter at tokensBefore and flag the summary so review
          // can spot the budget overrun without re-running the LLM call.
          tokensAfter = tokensBefore;
          outputSummary = `${outputSummary} [WARN: LLM summary exceeded budget; tokensAfter held at tokensBefore]`;
        } else {
          tokensAfter = summaryTokens;
        }
      }
    }

    return {
      id: randomUUID(),
      policyId,
      // No memory-graph node ids are consumed at this surface; callers
      // wiring `MemoryGraphSnapshot` in should populate this.
      inputNodeIds: [],
      outputSummary,
      tokensBefore,
      tokensAfter,
      createdAt: new Date().toISOString()
    };
  }

  /**
   * Returns the resolved API key string, or null when no provider is
   * configured. Honors a constructor override (used by tests) over the env
   * var.
   */
  private resolveApiKey(): string | null {
    if (this.apiKeyOverride !== undefined) {
      if (this.apiKeyOverride === null) {
        return null;
      }
      const trimmed = this.apiKeyOverride.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    const raw = process.env["ANTHROPIC_API_KEY"];
    if (typeof raw !== "string") {
      return null;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  /**
   * REQUIRES_ANTHROPIC_KEY. Issue a streaming messages call and aggregate the
   * SSE deltas into a single string. Returns null on any failure so the
   * caller can fall back without throwing out of `compact`.
   */
  private async invokeAnthropicCompaction(
    apiKey: string,
    system: string,
    userPrompt: string,
    tokenBudget: number
  ): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      const response = await this.fetchImpl(ANTHROPIC_API_URL, {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": ANTHROPIC_VERSION,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: this.model,
          max_tokens: Math.max(256, tokenBudget),
          stream: true,
          system,
          messages: [{ role: "user", content: userPrompt }]
        }),
        signal: controller.signal
      });
      if (!response.ok) {
        let bodyText = "";
        try {
          bodyText = await response.text();
        } catch {
          bodyText = "";
        }
        console.error(
          `compaction.invokeAnthropicCompaction: non-OK status ${response.status}`,
          bodyText.slice(0, 500)
        );
        return null;
      }
      const aggregated = await aggregateAnthropicStream(response);
      const trimmed = aggregated.trim();
      return trimmed.length > 0 ? trimmed : null;
    } catch (error) {
      console.error(
        "compaction.invokeAnthropicCompaction failed",
        error instanceof Error ? error.stack ?? error.message : error
      );
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
