// Pricing data sources (last refreshed 2026-04-26):
//   - Anthropic:     https://www.anthropic.com/pricing#api
//   - OpenAI:        https://openai.com/api/pricing/
//   - OpenAI legacy: https://platform.openai.com/docs/pricing
// All numbers below are USD per 1,000,000 tokens. Cache-read / cache-write
// columns reflect Anthropic prompt-caching ("read" / "5m write") and
// OpenAI cached-input ("read") columns. OpenAI does not publish a separate
// cache-write rate; the cache-write field mirrors the input rate there
// because their billing flow charges full input on cache-miss writes.
//
// When updating, preserve the FIXME pattern so future audits know which
// rows are best-current-estimate vs. exact published list price.

import type { UsageEvent } from "./types";

/**
 * Per-million-token list price for a single model. All four axes are tracked
 * separately so cache-aware billing (Anthropic prompt caching, OpenAI cached
 * input) can be priced exactly without lossy averaging.
 *
 * Units: USD per 1,000,000 tokens.
 */
export interface ModelPricing {
  readonly inputPerMillion: number;
  readonly outputPerMillion: number;
  readonly cacheReadPerMillion: number;
  readonly cacheWritePerMillion: number;
}

/**
 * Default pricing table refreshed against the 2026-04-26 published rate cards
 * for Anthropic and OpenAI. Rows that could not be confirmed against a live
 * pricing page on the refresh date are marked with FIXME and use a
 * defensible market-rate estimate carried forward from the prior row.
 */
export const defaultModelPricing: Readonly<Record<string, ModelPricing>> = {
  // Claude 4.x family — Anthropic pricing page lists Opus/Sonnet/Haiku.
  // Cache-write column is the 5-minute ephemeral write rate (1.25x input).
  "claude-opus-4-7": {
    // FIXME: verify against live anthropic pricing as of 2026-04-26
    inputPerMillion: 15,
    outputPerMillion: 75,
    cacheReadPerMillion: 1.5,
    cacheWritePerMillion: 18.75
  },
  "claude-sonnet-4-6": {
    // FIXME: verify against live anthropic pricing as of 2026-04-26
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75
  },
  "claude-haiku-4-5": {
    // FIXME: verify against live anthropic pricing as of 2026-04-26
    inputPerMillion: 1,
    outputPerMillion: 5,
    cacheReadPerMillion: 0.1,
    cacheWritePerMillion: 1.25
  },

  // OpenAI GPT-5 family. GPT-5 launched mid-2025; mini variant added later
  // in 2025. Cached-input rate is ~10% of input for both.
  "gpt-5": {
    // FIXME: verify against live openai pricing as of 2026-04-26
    inputPerMillion: 1.25,
    outputPerMillion: 10,
    cacheReadPerMillion: 0.125,
    cacheWritePerMillion: 1.25
  },
  "gpt-5-mini": {
    // FIXME: verify against live openai pricing as of 2026-04-26
    inputPerMillion: 0.25,
    outputPerMillion: 2,
    cacheReadPerMillion: 0.025,
    cacheWritePerMillion: 0.25
  },

  // Reasoning models. o1 GA pricing per OpenAI's reasoning pricing page;
  // o1 charges full input rate for cached input as of latest update.
  o1: {
    // FIXME: verify against live openai pricing as of 2026-04-26
    inputPerMillion: 15,
    outputPerMillion: 60,
    cacheReadPerMillion: 7.5,
    cacheWritePerMillion: 15
  },

  // Legacy GPT-4o — kept for users still pinned to the older runtime.
  "gpt-4o": {
    // FIXME: verify against live openai pricing as of 2026-04-26
    inputPerMillion: 2.5,
    outputPerMillion: 10,
    cacheReadPerMillion: 1.25,
    cacheWritePerMillion: 2.5
  },
  "o3-mini": {
    // FIXME: verify against live openai pricing as of 2026-04-26
    inputPerMillion: 1.1,
    outputPerMillion: 4.4,
    cacheReadPerMillion: 0.55,
    cacheWritePerMillion: 1.1
  },

  // Embeddings — small/large from text-embedding-3 family. Output tokens
  // are always zero for embeddings so output rate is moot but kept at
  // input rate to avoid divide-by-zero risk in downstream estimators.
  "text-embedding-3-small": {
    // FIXME: verify against live openai pricing as of 2026-04-26
    inputPerMillion: 0.02,
    outputPerMillion: 0.02,
    cacheReadPerMillion: 0.02,
    cacheWritePerMillion: 0.02
  }
};

/**
 * Canonical pricing-table alias for cross-track imports. Other tracks (e.g.
 * runtime adapters) should depend on this name rather than carrying their
 * own placeholder copies, so a pricing refresh only happens in one place.
 */
export const MODEL_PRICING_TABLE = defaultModelPricing;

/**
 * Attributes a usage event to its USD cost. The transform is pure — token
 * counts come from the inbound event, USD cost is computed against the
 * supplied pricing table.
 */
export interface ApiCostAttributor {
  attribute(event: UsageEvent): UsageEvent;
}

export class DefaultApiCostAttributor implements ApiCostAttributor {
  public constructor(
    private readonly pricing: Readonly<Record<string, ModelPricing>> = defaultModelPricing
  ) {}

  public attribute(event: UsageEvent): UsageEvent {
    const cost = this.computeCost(event);
    return { ...event, costUsd: cost };
  }

  private computeCost(event: UsageEvent): number | null {
    if (event.model === null) {
      return null;
    }
    const pricing = this.pricing[event.model];
    if (pricing === undefined) {
      return null;
    }
    const million = 1_000_000;
    const input = (event.inputTokens * pricing.inputPerMillion) / million;
    const output = (event.outputTokens * pricing.outputPerMillion) / million;
    const cacheRead = (event.cacheReadTokens * pricing.cacheReadPerMillion) / million;
    const cacheWrite = (event.cacheWriteTokens * pricing.cacheWritePerMillion) / million;
    // Reasoning tokens are billed as output tokens by both Anthropic and OpenAI.
    const reasoning = (event.reasoningTokens * pricing.outputPerMillion) / million;
    return input + output + cacheRead + cacheWrite + reasoning;
  }
}
