import { randomUUID } from "node:crypto";

import {
  unstable_v2_createSession as createSession,
  type SDKMessage,
  type SDKSession
} from "@anthropic-ai/claude-agent-sdk";

import { DEFAULT_MODEL_SELECTION } from "@andromeda/shared/domain/types";
import type {
  AndromedaEvent,
  AndromedaEventKind,
  Mission,
  ModelSelection,
  RuntimeAdapter,
  RuntimeCapabilities,
  WorkerUnit
} from "@andromeda/shared/domain/types";

import { commitTurn, type CommitTurnResult } from "./commitTurn";
import { isBashCommandReadOnly, policyForMission } from "./sandboxToolPermissions";

const LOG_SCOPE = "andromeda-agent";
const DEFAULT_MODEL = DEFAULT_MODEL_SELECTION.requested.id;

/**
 * Sentinel telemetry payload key signaling that an SDK turn ended (the model
 * emitted `end_turn` with no further tool calls). Phase A3's missionIpc
 * watchStream branches on this to transition the mission `running -> awaiting`
 * for andromeda-agent runtimes.
 */
export const ANDROMEDA_TURN_END_MARKER = "__andromedaTurnEnd";

/**
 * Sentinel telemetry payload key signaling the SDK session was closed (via
 * `stop(workerId)`). Phase A3 treats this as the trigger to transition
 * `awaiting -> complete` for andromeda-agent runtimes.
 */
export const ANDROMEDA_SESSION_CLOSED_MARKER = "__andromedaSessionClosed";

export interface AndromedaAgentUsageRecordInput {
  readonly missionId: string | null;
  readonly projectId: string | null;
  readonly workerId: string | null;
  readonly occurredAt: string;
  readonly result: Readonly<Record<string, unknown>>;
  readonly modelSelection?: ModelSelection;
  readonly source: "live";
}

export interface AndromedaAgentToolCallRecord extends Readonly<Record<string, unknown>> {
  readonly id: string | null;
  readonly index: number;
  readonly name: string;
  readonly input: unknown;
}

export interface AndromedaAgentToolCallUsageRecordInput {
  readonly missionId: string | null;
  readonly projectId: string | null;
  readonly workerId: string | null;
  readonly occurredAt: string;
  readonly sessionId: string | null;
  readonly assistantMessageId: string | null;
  readonly toolCalls: readonly AndromedaAgentToolCallRecord[];
  readonly modelSelection?: ModelSelection;
  readonly source: "live";
}

export interface AndromedaAgentUsageRecorder {
  recordSdkTurn(input: AndromedaAgentUsageRecordInput): void | Promise<void>;
  recordSdkToolCalls(input: AndromedaAgentToolCallUsageRecordInput): void | Promise<void>;
}

export interface AndromedaAgentAdapterDependencies {
  readonly sessionFactory?: typeof createSession;
  readonly usageRecorder?: AndromedaAgentUsageRecorder;
  readonly now?: () => string;
}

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
  /**
   * Resolver that the pump awaits between turns. `sendPrompt` and `stop`
   * fire this to wake the pump so it re-enters its `session.stream()`
   * iteration (or, on stop, exits cleanly). `null` while the pump is
   * actively iterating a stream.
   */
  pumpAwakener: (() => void) | null;
  /**
   * Set when `sendPrompt` arrives during a tiny window after the previous
   * stream iteration ended but before the pump parked on `pumpAwakener`.
   * The pump checks this before parking and skips the await if true.
   */
  pendingWakeUp: boolean;
  /**
   * Last assistant-text fragment seen in the current turn. Captured so the
   * per-turn auto-commit's body can include the agent's own narration of
   * what it did. Cleared when the turn ends and the commit fires.
   */
  lastAssistantText: string | null;
}

/**
 * Claude Agent SDK runtime adapter.
 *
 * Provides the in-process agent loop. Each mission gets one long-lived
 * `SDKSession` that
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
 * Auth: the SDK reuses the user's Claude credential cache. `claude /login`
 * once and missions run against the user's Max subscription (no API key
 * required). The adapter does not surface a separate credential check — auth
 * failures arrive as `SDKAssistantMessageError` events on the stream.
 */
export class AndromedaAgentAdapter implements RuntimeAdapter {
  public readonly id = "andromeda-agent" as const;

  private readonly handles = new Map<string, AgentSessionHandle>();
  private readonly sessionFactory: typeof createSession;
  private readonly usageRecorder: AndromedaAgentUsageRecorder | null;
  private readonly now: () => string;

  /**
   * Test seam: inject a custom session factory to mock SDK behavior in
   * unit tests. Production wiring relies on the default
   * `unstable_v2_createSession` import.
   */
  public constructor();
  public constructor(sessionFactory: typeof createSession);
  public constructor(deps: AndromedaAgentAdapterDependencies);
  public constructor(
    sessionFactoryOrDeps: typeof createSession | AndromedaAgentAdapterDependencies = createSession
  ) {
    if (typeof sessionFactoryOrDeps === "function") {
      this.sessionFactory = sessionFactoryOrDeps;
      this.usageRecorder = null;
      this.now = defaultNow;
      return;
    }
    this.sessionFactory = sessionFactoryOrDeps.sessionFactory ?? createSession;
    this.usageRecorder = sessionFactoryOrDeps.usageRecorder ?? null;
    this.now = sessionFactoryOrDeps.now ?? defaultNow;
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
    const model = modelIdForMission(mission);

    const session = this.sessionFactory(
      policy.bashReadOnlyMode
        ? {
            model,
            cwd,
            allowedTools: [...policy.allowedTools],
            disallowedTools: [...policy.disallowedTools],
            permissionMode: "bypassPermissions",
            allowDangerouslySkipPermissions: true,
            canUseTool: readOnlyBashGuard
          }
        : {
            model,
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
      pumpDone: false,
      pumpAwakener: null,
      pendingWakeUp: false,
      lastAssistantText: null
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
    // Wake the pump if it's parked between turns so it can exit its loop
    // and run its finally block. The pump itself does NOT enqueue the
    // close marker on natural exit anymore (that would terminate the
    // iterator and cause watchStream to auto-complete the mission); we
    // emit it here from the explicit-stop path.
    const wake = handle.pumpAwakener;
    handle.pumpAwakener = null;
    if (wake !== null) {
      wake();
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
    // Wake the pump if it's parked between turns. If the pump is currently
    // iterating, the new prompt's events ride along with the active stream
    // — we set `pendingWakeUp` defensively in case the iterator just ended
    // and the pump hasn't yet awaited.
    const wake = handle.pumpAwakener;
    handle.pumpAwakener = null;
    if (wake !== null) {
      wake();
    } else {
      handle.pendingWakeUp = true;
    }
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
  // The pump runs as a long-lived loop, not a one-shot iteration. Each
  // pass through the outer `while` consumes one turn's worth of SDK
  // messages by iterating `session.stream()`. When the iterator
  // exhausts (turn end), the pump parks on `handle.pumpAwakener` until
  // either:
  //   - sendPrompt fires the awakener (next user turn arrived)
  //   - stop() flips `handle.closed` and fires the awakener (terminate)
  //
  // Critically: the pump does NOT enqueue the iterator's `done` sentinel
  // on natural exit. That would tell `iterateHandle` to terminate the
  // queue, which would cause missionIpc's `watchStream` to auto-transition
  // the mission to `complete` — exactly what we want NOT to happen. The
  // done sentinel + close marker fire only from the explicit `stop()`
  // path. This matches the awaiting-until-explicitly-completed product
  // model.
  // -------------------------------------------------------------------
  private async startPump(handle: AgentSessionHandle, initialPrompt: string): Promise<void> {
    try {
      await handle.session.send(initialPrompt);
      while (!handle.closed) {
        try {
          for await (const message of handle.session.stream()) {
            if (handle.closed) {
              break;
            }
            // Snapshot last assistant text so the per-turn auto-commit
            // can use it as the commit body.
            captureAssistantText(handle, message);

            const event = sdkMessageToEvent(handle, message, this.now);
            if (event !== null) {
              enqueue(handle, event);
            }
            if (isAssistantWithToolCalls(message)) {
              await this.recordSdkToolCalls(handle, message, event?.occurredAt ?? this.now());
            }

            // On a successful turn-end, sweep any uncommitted writes the
            // agent made during this turn into a single commit on the
            // mission branch. Without this, `summarizeDiff` shows the
            // mission branch == project HEAD and the merge dialog
            // misleadingly reports "0 files changed" while the agent's
            // edits sit unstaged in the worktree.
            if (isTurnEndSuccess(message)) {
              await this.recordSdkUsage(handle, message, event?.occurredAt ?? this.now());
              await this.commitTurnAndAudit(handle);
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
          // Errors break the current turn's iteration but don't end the
          // session — wait for the next sendPrompt or explicit stop().
        }

        if (handle.closed) {
          break;
        }
        if (handle.pendingWakeUp) {
          // sendPrompt arrived while we were finishing the prior iteration.
          handle.pendingWakeUp = false;
          continue;
        }
        // Park until awakened.
        await new Promise<void>((resolve) => {
          handle.pumpAwakener = resolve;
        });
        handle.pumpAwakener = null;
      }
    } catch (error) {
      // Catastrophic error outside the per-turn try (e.g., initial send
      // threw). Surface as a blocker and exit the pump.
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
      handle.pumpAwakener = null;
      // The done sentinel + close marker are emitted by the explicit
      // `stop()` path; the pump does not emit them on natural exit so
      // the mission stays parked in awaiting until the user marks it
      // complete.
    }
  }

  /**
   * Run `commitTurn` against the mission's worktree at turn-end. Audits
   * a `worktree.committed` event with the new sha + file list on success,
   * a `blocker` with the error message on failure. Never propagates the
   * error — a failed commit shouldn't crash the session; the user can
   * inspect via Open and recover manually if needed.
   */
  private async recordSdkUsage(
    handle: AgentSessionHandle,
    message: SDKMessage,
    occurredAt: string
  ): Promise<void> {
    if (this.usageRecorder === null || message.type !== "result") {
      return;
    }
    try {
      await this.usageRecorder.recordSdkTurn({
        missionId: handle.mission.id,
        projectId: handle.mission.targetStarId,
        workerId: handle.worker.id,
        occurredAt,
        result: message as unknown as Readonly<Record<string, unknown>>,
        modelSelection: modelSelectionForMission(handle.mission),
        source: "live"
      });
    } catch (error) {
      console.error(`[${LOG_SCOPE}] usage recorder failed`, error);
    }
  }

  private async recordSdkToolCalls(
    handle: AgentSessionHandle,
    message: SDKMessage,
    occurredAt: string
  ): Promise<void> {
    if (this.usageRecorder === null || message.type !== "assistant") {
      return;
    }
    const toolCalls = sdkAssistantToolCalls(message);
    if (toolCalls.length === 0) {
      return;
    }
    try {
      await this.usageRecorder.recordSdkToolCalls({
        missionId: handle.mission.id,
        projectId: handle.mission.targetStarId,
        workerId: handle.worker.id,
        occurredAt,
        sessionId: sdkSessionId(message),
        assistantMessageId: sdkMessageUuid(message),
        toolCalls,
        modelSelection: modelSelectionForMission(handle.mission),
        source: "live"
      });
    } catch (error) {
      console.error(`[${LOG_SCOPE}] tool-call usage recorder failed`, error);
    }
  }

  private async commitTurnAndAudit(handle: AgentSessionHandle): Promise<void> {
    const worktreePath = handle.mission.worktreePath;
    if (worktreePath === null) {
      // No worktree was allocated for this mission (shouldn't happen for
      // andromeda-agent runtime, but defensive). Skip silently.
      handle.lastAssistantText = null;
      return;
    }
    const assistantText = handle.lastAssistantText;
    handle.lastAssistantText = null;

    let result: CommitTurnResult;
    try {
      result = await commitTurn({
        worktreePath,
        assistantText,
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      enqueue(handle, blockerEvent(handle, "worktree-commit-failed", {
        message: err.message
      }));
      return;
    }

    if (!result.committed) {
      // No file changes this turn (read-only). Nothing to audit.
      return;
    }

    enqueue(handle, baseEvent(handle, "spawn", {
      subkind: "worktree-committed",
      sha: result.sha,
      shortSha: result.sha.slice(0, 7),
      fileCount: result.fileCount,
      filePaths: result.filePaths
    }));
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Snapshot the latest assistant-text fragment onto the handle so the
 * per-turn commit body can include the agent's narration. Skips messages
 * that aren't assistant turns or that have no text blocks.
 */
function captureAssistantText(handle: AgentSessionHandle, message: SDKMessage): void {
  if (message.type !== "assistant") return;
  const blocks = message.message.content;
  const textChunks: string[] = [];
  for (const block of blocks) {
    if (block.type === "text") {
      textChunks.push(block.text);
    }
  }
  const text = textChunks.join("\n").trim();
  if (text.length > 0) {
    handle.lastAssistantText = text;
  }
}

/**
 * Recognize the SDK's "natural end of turn" signal — a result message with
 * `subtype: "success"`. Triggers the per-turn auto-commit.
 */
function isTurnEndSuccess(message: SDKMessage): boolean {
  return message.type === "result" && message.subtype === "success";
}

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

function isAssistantWithToolCalls(message: SDKMessage): boolean {
  return sdkAssistantToolCalls(message).length > 0;
}

function sdkAssistantToolCalls(message: SDKMessage): readonly AndromedaAgentToolCallRecord[] {
  if (message.type !== "assistant") {
    return [];
  }
  const toolCalls: AndromedaAgentToolCallRecord[] = [];
  let index = 0;
  for (const block of message.message.content) {
    if (block.type !== "tool_use") {
      continue;
    }
    const id = readOptionalString((block as { readonly id?: unknown }).id);
    toolCalls.push({
      id,
      index,
      name: block.name,
      input: block.input
    });
    index += 1;
  }
  return toolCalls;
}

function sdkMessageUuid(message: SDKMessage): string | null {
  return readOptionalString((message as { readonly uuid?: unknown }).uuid);
}

function sdkSessionId(message: SDKMessage): string | null {
  return readOptionalString((message as { readonly session_id?: unknown }).session_id);
}

function readOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function modelMetadataFromModelUsage(
  modelUsage: unknown
): { readonly model: string | null; readonly models: readonly string[] } {
  if (modelUsage === null || typeof modelUsage !== "object" || Array.isArray(modelUsage)) {
    return { model: null, models: [] };
  }
  const models = Object.keys(modelUsage).sort((a, b) => a.localeCompare(b));
  return {
    model: models.length === 1 ? models[0] ?? null : null,
    models
  };
}

function sdkMessageToEvent(
  handle: AgentSessionHandle,
  message: SDKMessage,
  now: () => string
): AndromedaEvent | null {
  switch (message.type) {
    case "assistant": {
      const blocks = message.message.content;
      const toolUses = sdkAssistantToolCalls(message);
      const textChunks: string[] = [];
      for (const block of blocks) {
        if (block.type === "text") {
          textChunks.push(block.text);
        }
      }
      const observedAt = now();
      return baseEvent(handle, "review", {
        kind: "assistant-turn",
        toolUses,
        text: textChunks.join("\n"),
        sessionId: sdkSessionId(message),
        assistantMessageId: sdkMessageUuid(message),
        modelSelection: modelSelectionForMission(handle.mission),
        requestedModelId: modelSelectionForMission(handle.mission).requested.id,
        observedAt
      }, observedAt);
    }
    case "user":
      return baseEvent(handle, "review", {
        kind: "user-message",
        sessionId: message.session_id
      });
    case "result": {
      if (message.subtype === "success") {
        const occurredAt = now();
        return telemetryEvent(handle, "turn-end", {
          [ANDROMEDA_TURN_END_MARKER]: true,
          subtype: message.subtype,
          stopReason: message.stop_reason,
          numTurns: message.num_turns,
          totalCostUsd: message.total_cost_usd,
          durationApiMs: message.duration_api_ms,
          durationMs: message.duration_ms,
          sessionId: message.session_id,
          resultUuid: message.uuid,
          usage: message.usage,
          modelUsage: message.modelUsage,
          modelSelection: modelSelectionForMission(handle.mission),
          requestedModelId: modelSelectionForMission(handle.mission).requested.id,
          ...modelMetadataFromModelUsage(message.modelUsage),
          turnEndedAt: occurredAt
        }, occurredAt);
      }
      const occurredAt = now();
      return blockerEvent(handle, "turn-end-error", {
        [ANDROMEDA_TURN_END_MARKER]: true,
        subtype: message.subtype,
        numTurns: message.num_turns,
        totalCostUsd: message.total_cost_usd,
        durationApiMs: message.duration_api_ms,
        durationMs: message.duration_ms,
        sessionId: message.session_id,
        resultUuid: message.uuid,
        usage: message.usage,
        modelUsage: message.modelUsage,
        modelSelection: modelSelectionForMission(handle.mission),
        requestedModelId: modelSelectionForMission(handle.mission).requested.id,
        ...modelMetadataFromModelUsage(message.modelUsage),
        turnEndedAt: occurredAt
      }, occurredAt);
    }
    case "system":
      return telemetryEvent(handle, "system", {
        subtype: message.subtype,
        sessionId: message.session_id
      });
    case "stream_event": {
      const occurredAt = now();
      return baseEvent(
        handle,
        "review",
        sdkStreamEventPayload(message.event, message.session_id),
        occurredAt
      );
    }
    case "tool_progress":
      return telemetryEvent(handle, "tool-progress", {
        toolUseId: message.tool_use_id,
        toolName: message.tool_name,
        parentToolUseId: message.parent_tool_use_id,
        elapsedTimeSeconds: message.elapsed_time_seconds,
        sessionId: message.session_id
      });
    case "auth_status":
      return telemetryEvent(handle, "auth-status", {
        isAuthenticating: message.isAuthenticating,
        output: message.output,
        error: message.error ?? null,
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

function sdkStreamEventPayload(event: unknown, sessionId: string): Record<string, unknown> {
  const record = event as unknown as Record<string, unknown>;
  const streamType = readOptionalString(record["type"]) ?? "unknown";
  if (streamType === "content_block_delta") {
    const delta = record["delta"];
    if (delta !== null && typeof delta === "object" && !Array.isArray(delta)) {
      const deltaRecord = delta as Record<string, unknown>;
      const deltaType = readOptionalString(deltaRecord["type"]) ?? "unknown";
      if (deltaType === "text_delta") {
        return {
          kind: "assistant-delta",
          streamType,
          deltaType,
          text: readOptionalString(deltaRecord["text"]) ?? "",
          sessionId
        };
      }
      if (deltaType === "input_json_delta") {
        return {
          kind: "tool-input-delta",
          streamType,
          deltaType,
          partialJson: readOptionalString(deltaRecord["partial_json"]) ?? "",
          sessionId
        };
      }
      if (deltaType === "thinking_delta") {
        return {
          kind: "thinking-delta",
          streamType,
          deltaType,
          redacted: true,
          sessionId
        };
      }
      return {
        kind: "stream-delta",
        streamType,
        deltaType,
        sessionId
      };
    }
  }

  if (streamType === "content_block_start") {
    const block = record["content_block"];
    if (block !== null && typeof block === "object" && !Array.isArray(block)) {
      const blockRecord = block as Record<string, unknown>;
      return {
        kind: "content-block-start",
        streamType,
        blockType: readOptionalString(blockRecord["type"]) ?? "unknown",
        name: readOptionalString(blockRecord["name"]),
        id: readOptionalString(blockRecord["id"]),
        sessionId
      };
    }
  }

  if (streamType === "message_delta") {
    const delta = record["delta"];
    const deltaRecord =
      delta !== null && typeof delta === "object" && !Array.isArray(delta)
        ? (delta as Record<string, unknown>)
        : {};
    return {
      kind: "message-delta",
      streamType,
      stopReason: readOptionalString(deltaRecord["stop_reason"]),
      sessionId
    };
  }

  return {
    kind: "stream-event",
    streamType,
    sessionId
  };
}

function baseEvent(
  handle: AgentSessionHandle,
  kind: AndromedaEventKind,
  payload: Record<string, unknown>,
  occurredAt: string = defaultNow()
): AndromedaEvent {
  return {
    id: randomUUID(),
    kind,
    occurredAt,
    projectId: handle.mission.targetStarId,
    missionId: handle.mission.id,
    workerId: handle.worker.id,
    payload
  };
}

function telemetryEvent(
  handle: AgentSessionHandle,
  subkind: string,
  extra: Record<string, unknown>,
  occurredAt?: string
): AndromedaEvent {
  return baseEvent(handle, "telemetry", { subkind, ...extra }, occurredAt);
}

function blockerEvent(
  handle: AgentSessionHandle,
  subkind: string,
  extra: Record<string, unknown>,
  occurredAt?: string
): AndromedaEvent {
  return baseEvent(handle, "blocker", { subkind, ...extra }, occurredAt);
}

function defaultNow(): string {
  return new Date().toISOString();
}

function modelSelectionForMission(mission: Mission): ModelSelection {
  return mission.modelSelection ?? DEFAULT_MODEL_SELECTION;
}

function modelIdForMission(mission: Mission): string {
  const requested = modelSelectionForMission(mission).requested.id.trim();
  return requested.length > 0 ? requested : DEFAULT_MODEL;
}
