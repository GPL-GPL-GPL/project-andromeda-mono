import { randomUUID } from "node:crypto";

import {
  unstable_v2_createSession as createSession,
  type SDKMessage,
  type SDKSession
} from "@anthropic-ai/claude-agent-sdk";

import type {
  AndromedaEvent,
  AndromedaEventKind,
  Mission,
  RuntimeAdapter,
  RuntimeCapabilities,
  WorkerUnit
} from "@andromeda/shared/domain/types";

import { isBashCommandReadOnly, policyForMission } from "./sandboxToolPermissions";

const LOG_SCOPE = "andromeda-agent";
const DEFAULT_MODEL = "claude-sonnet-4-6";

/**
 * Sentinel telemetry payload key signaling that an SDK turn ended (the model
 * emitted `end_turn` with no further tool calls). Phase A3's missionIpc
 * watchStream branches on this to transition the mission `running -> awaiting`
 * for andromeda-agent runtimes (instead of the legacy `running -> complete`).
 */
export const ANDROMEDA_TURN_END_MARKER = "__andromedaTurnEnd";

/**
 * Sentinel telemetry payload key signaling the SDK session was closed (via
 * `stop(workerId)`). Phase A3 treats this as the trigger to transition
 * `awaiting -> complete` for andromeda-agent runtimes.
 */
export const ANDROMEDA_SESSION_CLOSED_MARKER = "__andromedaSessionClosed";

interface PendingEvent {
  readonly event: AndromedaEvent | null;
  readonly done: boolean;
}

interface AgentSessionHandle {
  readonly worker: WorkerUnit;
  readonly mission: Mission;
  readonly session: SDKSession;
  readonly queue: PendingEvent[];
  readonly resolvers: Array<(value: PendingEvent) => void>;
  readonly errorListeners: Array<(error: Error) => void>;
  closed: boolean;
  pumpDone: boolean;
}

/**
 * Claude Agent SDK runtime adapter.
 *
 * Replaces the previous `claude-code-cli` and `anthropic-api` adapters with an
 * in-process agent loop. Each mission gets one long-lived `SDKSession` that
 * persists across turns: the initial prompt is sent at spawn, follow-ups via
 * `sendPrompt` reuse the same session, and the session only closes when the
 * caller invokes `stop(workerId)` (which Andromeda's mission UI does on
 * "Complete" or "Discard").
 *
 * Sandbox enforcement: per-mission tool allow/deny lists from
 * `sandboxToolPermissions.policyForMission`. Read-only missions additionally
 * gate Bash invocations via the SDK's `canUseTool` callback against the
 * allow-listed read-only command prefixes.
 *
 * Auth: the SDK reuses the user's Claude Code credential cache. `claude /login`
 * once and missions run against the user's Max subscription (no API key
 * required). The adapter does not surface a separate credential check — auth
 * failures arrive as `SDKAssistantMessageError` events on the stream.
 */
export class AndromedaAgentAdapter implements RuntimeAdapter {
  public readonly id = "andromeda-agent" as const;

  private readonly handles = new Map<string, AgentSessionHandle>();
  private readonly sessionFactory: typeof createSession;

  /**
   * Test seam: inject a custom session factory to mock SDK behavior in
   * unit tests. Production wiring relies on the default
   * `unstable_v2_createSession` import.
   */
  public constructor(sessionFactory: typeof createSession = createSession) {
    this.sessionFactory = sessionFactory;
  }

  public async detect(): Promise<RuntimeCapabilities | null> {
    // The SDK doesn't expose a synchronous auth probe. We optimistically
    // return capabilities; if auth fails at spawn, the SDK surfaces an
    // `authentication_failed` error event which downstream code reports
    // through the audit log + mission `blocked` transition.
    return this.describeCapabilities();
  }

  public describeCapabilities(): RuntimeCapabilities {
    return {
      supportsStreaming: true,
      supportsWorktrees: true,
      supportsArtifactCollection: true,
      supportsCostEstimation: false
    };
  }

  public async spawn(mission: Mission): Promise<WorkerUnit> {
    const policy = policyForMission(mission);
    const cwd = mission.worktreePath ?? process.cwd();

    const session = this.sessionFactory(
      policy.bashReadOnlyMode
        ? {
            model: DEFAULT_MODEL,
            cwd,
            allowedTools: [...policy.allowedTools],
            disallowedTools: [...policy.disallowedTools],
            permissionMode: "bypassPermissions",
            allowDangerouslySkipPermissions: true,
            canUseTool: readOnlyBashGuard
          }
        : {
            model: DEFAULT_MODEL,
            cwd,
            allowedTools: [...policy.allowedTools],
            disallowedTools: [...policy.disallowedTools],
            permissionMode: "bypassPermissions",
            allowDangerouslySkipPermissions: true
          }
    );

    const worker: WorkerUnit = {
      id: randomUUID(),
      runtime: this.id,
      provider: "anthropic",
      role: mission.role,
      status: "running",
      currentMissionId: mission.id,
      currentStarId: mission.targetStarId,
      route: [],
      invokedSkills: [],
      controlGroupId: null,
      safetyPolicyId: mission.sandboxMode
    };

    const handle: AgentSessionHandle = {
      worker,
      mission,
      session,
      queue: [],
      resolvers: [],
      errorListeners: [],
      closed: false,
      pumpDone: false
    };
    this.handles.set(worker.id, handle);

    // Kick off the session: send the initial prompt, then start the pump.
    // Both are awaited inside the pump's setup so any synchronous failure
    // surfaces as a queued blocker event rather than an unhandled rejection.
    void this.startPump(handle, mission.prompt);

    return worker;
  }

  public async stop(workerId: string): Promise<void> {
    const handle = this.handles.get(workerId);
    if (handle === undefined) {
      return;
    }
    handle.closed = true;
    try {
      handle.session.close();
    } catch (error) {
      console.error(`[${LOG_SCOPE}] session.close threw`, error);
    }
    enqueue(handle, telemetryEvent(handle, "session-closed", {
      [ANDROMEDA_SESSION_CLOSED_MARKER]: true
    }));
    enqueueDone(handle);
    this.handles.delete(workerId);
  }

  public streamEvents(workerId: string): AsyncIterable<AndromedaEvent> {
    const handle = this.handles.get(workerId);
    if (handle === undefined) {
      throw new Error(`${LOG_SCOPE}: no worker registered for id "${workerId}"`);
    }
    return iterateHandle(handle);
  }

  public async sendPrompt(workerId: string, prompt: string): Promise<void> {
    const handle = this.handles.get(workerId);
    if (handle === undefined) {
      throw new Error(`${LOG_SCOPE}: no worker registered for id "${workerId}"`);
    }
    if (handle.closed) {
      throw new Error(`${LOG_SCOPE}: cannot sendPrompt to a closed session`);
    }
    await handle.session.send(prompt);
  }

  public async collectArtifacts(_missionId: string): Promise<readonly string[]> {
    // The SDK runs against the worktree directly; artifact collection happens
    // through the existing WorktreeManager.collectArtifacts flow at the
    // missionIpc layer. This adapter has no in-process artifacts to surface.
    return [];
  }

  public async estimateCost(_mission: Mission): Promise<number | null> {
    // Cost estimation against the live Max subscription is meaningless (the
    // user pays a flat fee). For API-keyed callers a future follow-up could
    // call into the SDK's `query` cost-estimate hook; not a launch dependency.
    return null;
  }

  // -------------------------------------------------------------------
  // Pump implementation
  //
  // `startPump` runs the SDK's async-iterating message stream and converts
  // each message into an `AndromedaEvent`. The pump terminates only when
  // (a) the iterator naturally completes (session closed externally) or
  // (b) `stop()` was invoked, which sets `handle.closed` and closes the
  // session, causing the iterator to wind down.
  // -------------------------------------------------------------------
  private async startPump(handle: AgentSessionHandle, initialPrompt: string): Promise<void> {
    try {
      await handle.session.send(initialPrompt);
      for await (const message of handle.session.stream()) {
        if (handle.closed) {
          break;
        }
        const event = sdkMessageToEvent(handle, message);
        if (event !== null) {
          enqueue(handle, event);
        }
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      enqueue(handle, blockerEvent(handle, "pump-error", {
        message: err.message,
        stack: err.stack ?? null
      }));
      for (const listener of handle.errorListeners) {
        listener(err);
      }
    } finally {
      handle.pumpDone = true;
      if (!handle.closed) {
        // The SDK closed the session on its own (e.g., authentication
        // failure or unrecoverable error). Mirror the explicit-close
        // bookkeeping so the stream consumer terminates cleanly.
        enqueue(handle, telemetryEvent(handle, "session-closed", {
          [ANDROMEDA_SESSION_CLOSED_MARKER]: true,
          reason: "sdk-internal-close"
        }));
        enqueueDone(handle);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * `canUseTool` callback used in read-only sandbox mode. Allows non-Bash tools
 * unconditionally (the allow-list already restricts them) and gates Bash on
 * the allow-listed read-only command prefixes.
 */
const readOnlyBashGuard = async (
  toolName: string,
  input: Record<string, unknown>
): Promise<{ behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string }> => {
  if (toolName !== "Bash") {
    return { behavior: "allow", updatedInput: input };
  }
  const command = typeof input["command"] === "string" ? input["command"] : "";
  if (isBashCommandReadOnly(command)) {
    return { behavior: "allow", updatedInput: input };
  }
  return {
    behavior: "deny",
    message:
      `read-only sandbox: command not allowed. Allowed prefixes are read-only ` +
      `inspections (ls, cat, head, tail, grep, find, git status/log/diff/show, ` +
      `pwd, echo, stat, tree). Got: ${command.slice(0, 120)}`
  };
};

function enqueue(handle: AgentSessionHandle, event: AndromedaEvent): void {
  const resolver = handle.resolvers.shift();
  if (resolver !== undefined) {
    resolver({ event, done: false });
    return;
  }
  handle.queue.push({ event, done: false });
}

function enqueueDone(handle: AgentSessionHandle): void {
  const resolver = handle.resolvers.shift();
  if (resolver !== undefined) {
    resolver({ event: null, done: true });
    return;
  }
  handle.queue.push({ event: null, done: true });
}

function iterateHandle(handle: AgentSessionHandle): AsyncIterable<AndromedaEvent> {
  return {
    [Symbol.asyncIterator]: async function* (): AsyncGenerator<AndromedaEvent> {
      while (true) {
        const next = handle.queue.shift();
        if (next !== undefined) {
          if (next.done) return;
          if (next.event !== null) yield next.event;
          continue;
        }
        if (handle.pumpDone && handle.closed) {
          return;
        }
        const pending = await new Promise<PendingEvent>((resolve) => {
          handle.resolvers.push(resolve);
        });
        if (pending.done) return;
        if (pending.event !== null) yield pending.event;
      }
    }
  };
}

function sdkMessageToEvent(handle: AgentSessionHandle, message: SDKMessage): AndromedaEvent | null {
  switch (message.type) {
    case "assistant": {
      const blocks = message.message.content;
      const toolUses: Array<{ name: string; input: unknown }> = [];
      const textChunks: string[] = [];
      for (const block of blocks) {
        if (block.type === "tool_use") {
          toolUses.push({ name: block.name, input: block.input });
        } else if (block.type === "text") {
          textChunks.push(block.text);
        }
      }
      return baseEvent(handle, "review", {
        kind: "assistant-turn",
        toolUses,
        text: textChunks.join("\n"),
        sessionId: message.session_id
      });
    }
    case "user":
      return baseEvent(handle, "review", {
        kind: "user-message",
        sessionId: message.session_id
      });
    case "result": {
      if (message.subtype === "success") {
        return telemetryEvent(handle, "turn-end", {
          [ANDROMEDA_TURN_END_MARKER]: true,
          subtype: message.subtype,
          stopReason: message.stop_reason,
          numTurns: message.num_turns,
          totalCostUsd: message.total_cost_usd,
          durationMs: message.duration_ms,
          sessionId: message.session_id
        });
      }
      return blockerEvent(handle, "turn-end-error", {
        [ANDROMEDA_TURN_END_MARKER]: true,
        subtype: message.subtype,
        sessionId: message.session_id
      });
    }
    case "system":
      return telemetryEvent(handle, "system", {
        subtype: message.subtype,
        sessionId: message.session_id
      });
    default:
      // `SDKMessage` is a wide union (status, partial assistant, hook events,
      // task notifications, etc.). For Phase A2 we collapse the long tail to
      // a `telemetry` event with the message's discriminant. Phase A5's
      // detail view will surface payloads more precisely.
      return telemetryEvent(handle, "passthrough", {
        type: (message as { type?: unknown }).type ?? "unknown"
      });
  }
}

function baseEvent(
  handle: AgentSessionHandle,
  kind: AndromedaEventKind,
  payload: Record<string, unknown>
): AndromedaEvent {
  return {
    id: randomUUID(),
    kind,
    occurredAt: new Date().toISOString(),
    projectId: handle.mission.targetStarId,
    missionId: handle.mission.id,
    workerId: handle.worker.id,
    payload
  };
}

function telemetryEvent(
  handle: AgentSessionHandle,
  subkind: string,
  extra: Record<string, unknown>
): AndromedaEvent {
  return baseEvent(handle, "telemetry", { subkind, ...extra });
}

function blockerEvent(
  handle: AgentSessionHandle,
  subkind: string,
  extra: Record<string, unknown>
): AndromedaEvent {
  return baseEvent(handle, "blocker", { subkind, ...extra });
}
