import { describe, expect, it } from "vitest";

import type {
  AndromedaEvent,
  ExecutionRunCreateInput,
  MissionAuditEntry
} from "@andromeda/shared/domain/types";

import { InMemoryMissionAuditLog } from "../missions/auditLog";
import { ANDROMEDA_TURN_END_MARKER } from "../runtime/adapters";
import {
  AgentSessionService,
  type AgentSessionStatusController,
  type ConsumeAgentSessionInput,
  type ConsumeAgentSessionResult
} from "../runtime/agentSessionService";

import { InMemoryExecutionRunStore } from "./executionRunStore";
import { ExecutionRunService } from "./executionRunService";
import {
  ExecutionSessionDriver,
  type ExecutionNodeSessionCompleteInput,
  type ExecutionNodeSessionFollowUpInput,
  type ExecutionNodeSessionPort,
  type ExecutionNodeSessionStartInput,
  type ExecutionNodeSessionStartResult,
  type ExecutionNodeSessionStopInput
} from "./executionSessionDriver";

const runInput: ExecutionRunCreateInput = {
  kind: "single",
  title: "Runtime-backed execution",
  target: { kind: "project", starId: "star-1" },
  topology: {
    kind: "single",
    rootNodeIds: [],
    waves: [{ index: 0, nodeIds: [], dependsOnWaveIndexes: [] }]
  }
};

const nodeInput = {
  kind: "mission" as const,
  targetStarId: "star-1",
  prompt: "Do work",
  runtime: "andromeda-agent" as const,
  role: "implementer" as const,
  sandboxMode: "workspace-write" as const,
  worktreePath: null,
  waveIndex: 0,
  laneId: null,
  dependsOnNodeIds: [],
  legacyMissionId: "mission-legacy"
};

class RecordingNodeSessions implements ExecutionNodeSessionPort {
  public readonly starts: ExecutionNodeSessionStartInput[] = [];
  public readonly followUps: ExecutionNodeSessionFollowUpInput[] = [];
  public readonly completions: ExecutionNodeSessionCompleteInput[] = [];

  public constructor(private readonly events: readonly AndromedaEvent[] = []) {}

  public async start(
    input: ExecutionNodeSessionStartInput
  ): Promise<ExecutionNodeSessionStartResult> {
    this.starts.push(input);
    return {
      workerId: "worker-1",
      stream: stream(this.events)
    };
  }

  public async followUp(input: ExecutionNodeSessionFollowUpInput): Promise<void> {
    this.followUps.push(input);
  }

  public async complete(input: ExecutionNodeSessionCompleteInput): Promise<void> {
    this.completions.push(input);
  }
}

class FailingStartNodeSessions extends RecordingNodeSessions {
  public override async start(
    input: ExecutionNodeSessionStartInput
  ): Promise<ExecutionNodeSessionStartResult> {
    this.starts.push(input);
    throw new Error("runtime unavailable");
  }
}

class StopCapableNodeSessions extends RecordingNodeSessions {
  public readonly stops: ExecutionNodeSessionStopInput[] = [];

  public async stop(input: ExecutionNodeSessionStopInput): Promise<void> {
    this.stops.push(input);
  }
}

class CapturingAgentSessions implements Pick<AgentSessionService, "consume"> {
  public status: AgentSessionStatusController | null = null;

  public consume(input: ConsumeAgentSessionInput): Promise<ConsumeAgentSessionResult> {
    this.status = input.status;
    return new Promise<ConsumeAgentSessionResult>(() => undefined);
  }
}

class DeferredAgentSessions implements Pick<AgentSessionService, "consume"> {
  public status: AgentSessionStatusController | null = null;
  private resolveConsume: ((result: ConsumeAgentSessionResult) => void) | null = null;

  public consume(input: ConsumeAgentSessionInput): Promise<ConsumeAgentSessionResult> {
    this.status = input.status;
    if (this.resolveConsume !== null) {
      throw new Error("consume is already pending");
    }
    return new Promise<ConsumeAgentSessionResult>((resolve) => {
      this.resolveConsume = resolve;
    });
  }

  public resolve(
    result: ConsumeAgentSessionResult = {
      finalStatus: "awaiting",
      sawBlocker: false,
      sawTurnEnd: true,
      sawSessionClosed: false
    }
  ): void {
    const resolve = this.resolveConsume;
    if (resolve === null) {
      throw new Error("consume is not pending");
    }
    this.resolveConsume = null;
    resolve(result);
  }
}

function telemetry(payload: Record<string, unknown>): AndromedaEvent {
  return {
    id: `event-${Object.keys(payload).join("-") || "plain"}`,
    kind: "telemetry",
    occurredAt: "2026-04-28T10:00:00.000Z",
    projectId: "star-1",
    missionId: "mission-legacy",
    workerId: "worker-1",
    payload
  };
}

function stream(events: readonly AndromedaEvent[]): AsyncIterable<AndromedaEvent> {
  return {
    [Symbol.asyncIterator]: async function* (): AsyncGenerator<AndromedaEvent> {
      yield* events;
    }
  };
}

async function collectAudit(log: InMemoryMissionAuditLog): Promise<MissionAuditEntry[]> {
  const entries: MissionAuditEntry[] = [];
  for await (const entry of log.query({})) {
    entries.push(entry);
  }
  return entries;
}

async function createRun(): Promise<{
  readonly service: ExecutionRunService;
  readonly runId: string;
  readonly nodeId: string;
}> {
  const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
  const created = await service.create({ run: runInput, nodes: [nodeInput] });
  const node = created.nodes[0];
  if (node === undefined) {
    throw new Error("missing test node");
  }
  return {
    service,
    runId: created.run.id,
    nodeId: node.id
  };
}

describe("ExecutionSessionDriver", () => {
  it("starts a node and parks it in awaiting through AgentSessionService stream consumption", async () => {
    const { service, runId, nodeId } = await createRun();
    const auditLog = new InMemoryMissionAuditLog();
    const nodeSessions = new RecordingNodeSessions([
      telemetry({ [ANDROMEDA_TURN_END_MARKER]: true })
    ]);
    const driver = new ExecutionSessionDriver({
      runs: service,
      agentSessions: new AgentSessionService({
        auditLog,
        idFactory: () => "audit-1"
      }),
      nodeSessions
    });

    const started = await driver.startNode({ executionRunId: runId, executionNodeId: nodeId });
    const streamResult = await started.streamResult;
    const final = await service.get(runId);
    const entries = await collectAudit(auditLog);

    expect(nodeSessions.starts[0]?.node.id).toBe(nodeId);
    expect(started.state.run.status).toBe("running");
    expect(started.node.status).toBe("running");
    expect(streamResult.finalStatus).toBe("awaiting");
    expect(final?.run.status).toBe("awaiting");
    expect(final?.nodes[0]?.status).toBe("awaiting");
    expect(entries[0]?.missionId).toBe("mission-legacy");
    expect(entries[0]?.correlation?.executionRunId).toBe(runId);
    expect(entries[0]?.correlation?.executionNodeId).toBe(nodeId);
  });

  it("observes runtime stream events before audit consumption", async () => {
    const { service, runId, nodeId } = await createRun();
    const event = telemetry({ note: "streamed" });
    const observed: AndromedaEvent[] = [];
    const driver = new ExecutionSessionDriver({
      runs: service,
      agentSessions: new AgentSessionService({
        auditLog: new InMemoryMissionAuditLog()
      }),
      nodeSessions: new RecordingNodeSessions([event]),
      onSessionEvent: ({ node, event: streamedEvent }) => {
        expect(node.id).toBe(nodeId);
        observed.push(streamedEvent);
      }
    });

    const started = await driver.startNode({ executionRunId: runId, executionNodeId: nodeId });
    await started.streamResult;

    expect(observed).toEqual([event]);
  });

  it("rejects duplicate starts while a node session is active", async () => {
    const { service, runId, nodeId } = await createRun();
    const nodeSessions = new RecordingNodeSessions();
    const driver = new ExecutionSessionDriver({
      runs: service,
      agentSessions: new CapturingAgentSessions(),
      nodeSessions
    });

    await driver.startNode({ executionRunId: runId, executionNodeId: nodeId });

    expect(
      driver.inspectActiveSession({ executionRunId: runId, executionNodeId: nodeId })
    ).toEqual({
      executionRunId: runId,
      executionNodeId: nodeId,
      workerId: "worker-1"
    });
    await expect(
      driver.startNode({ executionRunId: runId, executionNodeId: nodeId })
    ).rejects.toThrow(/already has an active session/);
    expect(nodeSessions.starts).toHaveLength(1);
  });

  it("sends follow-ups through the active worker and completes through the session port", async () => {
    const { service, runId, nodeId } = await createRun();
    const agentSessions = new CapturingAgentSessions();
    const nodeSessions = new RecordingNodeSessions();
    const driver = new ExecutionSessionDriver({
      runs: service,
      agentSessions,
      nodeSessions
    });

    await driver.startNode({ executionRunId: runId, executionNodeId: nodeId });
    if (agentSessions.status === null) {
      throw new Error("missing captured status controller");
    }
    await agentSessions.status.transition("awaiting");

    const followed = await driver.followUpNode({
      executionRunId: runId,
      executionNodeId: nodeId,
      prompt: "  next turn  "
    });
    const completed = await driver.completeNode({
      executionRunId: runId,
      executionNodeId: nodeId
    });

    expect(followed.run.status).toBe("running");
    expect(followed.nodes[0]?.status).toBe("running");
    expect(nodeSessions.followUps[0]?.workerId).toBe("worker-1");
    expect(nodeSessions.followUps[0]?.prompt).toBe("next turn");
    expect(nodeSessions.completions[0]?.workerId).toBe("worker-1");
    expect(
      driver.inspectActiveSession({ executionRunId: runId, executionNodeId: nodeId })
    ).toBeNull();
    expect(completed.run.status).toBe("succeeded");
    expect(completed.nodes[0]?.status).toBe("succeeded");
  });

  it("rejects empty follow-up prompts before touching the active worker", async () => {
    const { service, runId, nodeId } = await createRun();
    const agentSessions = new CapturingAgentSessions();
    const nodeSessions = new RecordingNodeSessions();
    const driver = new ExecutionSessionDriver({
      runs: service,
      agentSessions,
      nodeSessions
    });

    await driver.startNode({ executionRunId: runId, executionNodeId: nodeId });
    if (agentSessions.status === null) {
      throw new Error("missing captured status controller");
    }
    await agentSessions.status.transition("awaiting");

    await expect(
      driver.followUpNode({
        executionRunId: runId,
        executionNodeId: nodeId,
        prompt: "  \n\t  "
      })
    ).rejects.toThrow(/prompt cannot be empty/);
    const final = await service.get(runId);

    expect(nodeSessions.followUps).toHaveLength(0);
    expect(final?.run.status).toBe("awaiting");
    expect(final?.nodes[0]?.status).toBe("awaiting");
  });

  it("completes durable node state without stopping a port when no session is active", async () => {
    const { service, runId, nodeId } = await createRun();
    const nodeSessions = new RecordingNodeSessions();
    const driver = new ExecutionSessionDriver({
      runs: service,
      agentSessions: new CapturingAgentSessions(),
      nodeSessions
    });

    await service.startNode(runId, nodeId);
    const completed = await driver.completeNode({
      executionRunId: runId,
      executionNodeId: nodeId
    });

    expect(nodeSessions.completions).toHaveLength(0);
    expect(completed.run.status).toBe("succeeded");
    expect(completed.nodes[0]?.status).toBe("succeeded");
  });

  it("cleans up active session inspection after the stream result resolves", async () => {
    const { service, runId, nodeId } = await createRun();
    const agentSessions = new DeferredAgentSessions();
    const driver = new ExecutionSessionDriver({
      runs: service,
      agentSessions,
      nodeSessions: new RecordingNodeSessions()
    });

    const started = await driver.startNode({ executionRunId: runId, executionNodeId: nodeId });

    expect(driver.listActiveSessions()).toEqual([
      {
        executionRunId: runId,
        executionNodeId: nodeId,
        workerId: "worker-1"
      }
    ]);
    agentSessions.resolve();
    await expect(started.streamResult).resolves.toMatchObject({ finalStatus: "awaiting" });

    expect(
      driver.inspectActiveSession({ executionRunId: runId, executionNodeId: nodeId })
    ).toBeNull();
    expect(driver.listActiveSessions()).toEqual([]);
  });

  it("aborts an active node after stopping a compatible session port", async () => {
    const { service, runId, nodeId } = await createRun();
    const nodeSessions = new StopCapableNodeSessions();
    const driver = new ExecutionSessionDriver({
      runs: service,
      agentSessions: new CapturingAgentSessions(),
      nodeSessions
    });

    await driver.startNode({ executionRunId: runId, executionNodeId: nodeId });
    const aborted = await driver.abortNode({
      executionRunId: runId,
      executionNodeId: nodeId
    });

    expect(nodeSessions.stops[0]).toMatchObject({
      workerId: "worker-1",
      reason: "abort"
    });
    expect(nodeSessions.completions).toHaveLength(0);
    expect(
      driver.inspectActiveSession({ executionRunId: runId, executionNodeId: nodeId })
    ).toBeNull();
    expect(aborted.run.status).toBe("aborted");
    expect(aborted.nodes[0]?.status).toBe("aborted");
  });

  it("marks the node and run blocked when the session port cannot start", async () => {
    const { service, runId, nodeId } = await createRun();
    const driver = new ExecutionSessionDriver({
      runs: service,
      agentSessions: new AgentSessionService({
        auditLog: new InMemoryMissionAuditLog()
      }),
      nodeSessions: new FailingStartNodeSessions()
    });

    await expect(
      driver.startNode({ executionRunId: runId, executionNodeId: nodeId })
    ).rejects.toThrow(/runtime unavailable/);
    const final = await service.get(runId);

    expect(final?.run.status).toBe("blocked");
    expect(final?.nodes[0]?.status).toBe("blocked");
  });
});
