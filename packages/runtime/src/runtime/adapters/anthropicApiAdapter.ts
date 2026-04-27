import type {
  AndromedaEvent,
  Mission,
  RuntimeAdapter,
  RuntimeCapabilities,
  WorkerUnit
} from "@andromeda/shared/domain/types";

import {
  abortApiWorker,
  apiClientDefaults,
  estimatePromptCostUsd,
  iterateSseEvents,
  openApiStream,
  type ApiWorkerHandle
} from "./apiClient";

const CREDENTIAL_ENV_VAR = "ANTHROPIC_API_KEY";
const LOG_SCOPE = "anthropic-api";

/**
 * Anthropic API runtime adapter.
 *
 * Detection plan (phase 3 implementation):
 * - Credential lookup: presence of `ANTHROPIC_API_KEY` env var, optionally an Andromeda config
 *   file under the `agent-home` realm. No binary detection — there is no CLI.
 * - Capability declaration: `supportsWorktrees: false` (HTTP API has no working directory),
 *   `supportsStreaming: true`, `supportsCostEstimation: true` via token-based pricing.
 * - Failure mode: missing credential returns `null` from `detect()`.
 *
 * Streaming: messages endpoint with `stream: true` and `anthropic-version`
 * header. SSE chunks parsed by the shared {@link iterateSseEvents}; aggregated
 * usage (input/output/cache read/cache write) emitted as a final `usage` event.
 */
export class AnthropicApiAdapter implements RuntimeAdapter {
  public readonly id = "anthropic-api" as const;

  private readonly handles = new Map<string, ApiWorkerHandle>();
  private readonly fetchImpl: typeof fetch;

  public constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  public async detect(): Promise<RuntimeCapabilities | null> {
    if (!hasCredential()) {
      return null;
    }

    return this.describeCapabilities();
  }

  public async spawn(mission: Mission): Promise<WorkerUnit> {
    const apiKey = process.env[CREDENTIAL_ENV_VAR];
    if (apiKey === undefined || apiKey.trim().length === 0) {
      throw new Error(`${LOG_SCOPE}: ${CREDENTIAL_ENV_VAR} is not set`);
    }

    const body = {
      model: apiClientDefaults.defaultAnthropicModel,
      max_tokens: apiClientDefaults.defaultAnthropicMaxTokens,
      stream: true,
      messages: [{ role: "user", content: mission.prompt }]
    };

    const handle = await openApiStream({
      mission,
      url: apiClientDefaults.anthropicUrl,
      headers: {
        "x-api-key": apiKey.trim(),
        "anthropic-version": apiClientDefaults.anthropicVersion
      },
      body,
      runtime: this.id,
      provider: "anthropic",
      role: mission.role,
      logScope: LOG_SCOPE,
      fetchImpl: this.fetchImpl
    });

    this.handles.set(handle.worker.id, handle);
    return handle.worker;
  }

  public async stop(workerId: string): Promise<void> {
    const handle = this.handles.get(workerId);
    if (handle === undefined) {
      return;
    }
    abortApiWorker(handle);
    this.handles.delete(workerId);
  }

  public streamEvents(workerId: string): AsyncIterable<AndromedaEvent> {
    const handle = this.handles.get(workerId);
    if (handle === undefined) {
      throw new Error(`${LOG_SCOPE}: no worker registered for id "${workerId}"`);
    }
    return iterateSseEvents(handle);
  }

  public async sendPrompt(_workerId: string, _prompt: string): Promise<void> {
    // Anthropic messages streaming is single-turn — there is no facility
    // to inject a follow-up prompt mid-stream. Reflect this as a structured
    // error so the caller (Phase 4 bridge) can downgrade to a new mission.
    throw new Error(
      `${LOG_SCOPE}: sendPrompt is not supported — API runtime is single-turn per spawn`
    );
  }

  public async collectArtifacts(_missionId: string): Promise<readonly string[]> {
    // API runtime never writes files locally.
    return [];
  }

  public async estimateCost(mission: Mission): Promise<number | null> {
    return estimatePromptCostUsd(mission, apiClientDefaults.defaultAnthropicModel);
  }

  public describeCapabilities(): RuntimeCapabilities {
    return {
      supportsStreaming: true,
      supportsWorktrees: false,
      supportsArtifactCollection: true,
      supportsCostEstimation: true
    };
  }
}

function hasCredential(): boolean {
  const raw = process.env[CREDENTIAL_ENV_VAR];
  return typeof raw === "string" && raw.trim().length > 0;
}
