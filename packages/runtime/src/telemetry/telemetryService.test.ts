import { describe, expect, it } from "vitest";

import type { AndromedaEvent } from "@andromeda/shared/domain/types";
import type { EventLedger, EventLedgerFilter } from "@andromeda/shared/db/eventLedger";

import { LedgerTelemetryService } from "./telemetryService";

class FakeLedger implements EventLedger {
  public readonly events: AndromedaEvent[] = [];

  public async append(event: AndromedaEvent): Promise<void> {
    this.events.push(event);
  }

  public query(_filter?: EventLedgerFilter): AsyncIterable<AndromedaEvent> {
    const events = this.events;
    return {
      [Symbol.asyncIterator]: async function* (): AsyncGenerator<AndromedaEvent> {
        yield* events;
      }
    };
  }
}

describe("LedgerTelemetryService", () => {
  it("records correlated events into the durable ledger", async () => {
    const ledger = new FakeLedger();
    const service = new LedgerTelemetryService({
      ledger,
      now: () => "2026-04-28T10:00:00.000Z",
      idFactory: () => "event-1"
    });

    const event = await service.record({
      kind: "telemetry",
      projectId: "star-1",
      missionId: "mission-1",
      workerId: "worker-1",
      correlation: {
        traceId: "trace-1",
        executionRunId: "run-1",
        executionNodeId: "node-1",
        actionKind: "runtime.turn-end"
      },
      payload: { ok: true }
    });

    expect(event.id).toBe("event-1");
    expect(event.correlation?.executionRunId).toBe("run-1");
    expect(ledger.events).toEqual([event]);
  });
});
