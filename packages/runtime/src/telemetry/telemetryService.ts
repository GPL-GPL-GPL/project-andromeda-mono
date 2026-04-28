import { randomUUID } from "node:crypto";

import type { EventLedger } from "@andromeda/shared/db/eventLedger";
import type {
  AndromedaEvent,
  AndromedaEventKind,
  TelemetryCorrelation
} from "@andromeda/shared/domain/types";

export interface TelemetryEventInput<TPayload extends Record<string, unknown>> {
  readonly kind: AndromedaEventKind;
  readonly projectId: string | null;
  readonly missionId: string | null;
  readonly workerId: string | null;
  readonly payload: TPayload;
  readonly correlation: TelemetryCorrelation;
  readonly occurredAt?: string;
  readonly id?: string;
}

export interface TelemetryService {
  record<TPayload extends Record<string, unknown>>(
    input: TelemetryEventInput<TPayload>
  ): Promise<AndromedaEvent<TPayload>>;
}

export interface LedgerTelemetryServiceDependencies {
  readonly ledger: EventLedger;
  readonly now?: () => string;
  readonly idFactory?: () => string;
}

/**
 * Enterprise telemetry entry point. The event ledger is the durable source of
 * truth; usage, audit, and UI read models are projections from these records.
 */
export class LedgerTelemetryService implements TelemetryService {
  private readonly now: () => string;
  private readonly idFactory: () => string;

  public constructor(private readonly deps: LedgerTelemetryServiceDependencies) {
    this.now = deps.now ?? defaultNow;
    this.idFactory = deps.idFactory ?? randomUUID;
  }

  public async record<TPayload extends Record<string, unknown>>(
    input: TelemetryEventInput<TPayload>
  ): Promise<AndromedaEvent<TPayload>> {
    const event: AndromedaEvent<TPayload> = {
      id: input.id ?? this.idFactory(),
      kind: input.kind,
      occurredAt: input.occurredAt ?? this.now(),
      projectId: input.projectId,
      missionId: input.missionId,
      workerId: input.workerId,
      correlation: input.correlation,
      payload: input.payload
    };
    await this.deps.ledger.append(event);
    return event;
  }
}

function defaultNow(): string {
  return new Date().toISOString();
}
