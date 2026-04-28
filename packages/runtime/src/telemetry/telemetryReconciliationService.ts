import type { EventLedgerFilter } from "@andromeda/shared/db/eventLedger";
import type { AndromedaEvent } from "@andromeda/shared/domain/types";

import {
  LedgerTelemetryProjectionService,
  type TelemetryProjectionBatch,
  type TelemetryProjectionLedgerPort,
  type TelemetryProjectionQuery,
  type TelemetryProjectionRecord
} from "./telemetryProjectionService";
import {
  TelemetryReconciliationReportBuilder,
  type TelemetryReconciliationCounters,
  type TelemetryReconciliationEvidenceReference,
  type TelemetryReconciliationReport,
  type TelemetryReconciliationScope
} from "./telemetryReconciliationReportBuilder";

export interface TelemetryReconciliationProjectionService {
  reconcile(query?: TelemetryProjectionQuery): Promise<TelemetryProjectionBatch>;
}

export interface TelemetryReconciliationServiceDependencies {
  readonly ledger: TelemetryProjectionLedgerPort;
  readonly projectionService?: TelemetryReconciliationProjectionService;
  readonly reportBuilder?: TelemetryReconciliationReportBuilder;
  readonly now?: () => string;
}

export interface TelemetryReconciliationCollectInput {
  readonly generatedAt?: string;
  readonly scope?: TelemetryReconciliationScope;
  readonly ledgerFilter?: EventLedgerFilter;
  readonly projectionQuery?: TelemetryProjectionQuery;
  readonly recoveryReferences?: readonly TelemetryReconciliationEvidenceReference[];
  readonly auditReferences?: readonly TelemetryReconciliationEvidenceReference[];
}

/**
 * Collects release-gate telemetry reconciliation evidence from durable ledger
 * rows and the canonical projection service. Callers provide query scope; this
 * service owns the counter and evidence derivation consumed by the report
 * builder.
 */
export class LedgerTelemetryReconciliationService {
  private readonly projectionService: TelemetryReconciliationProjectionService;
  private readonly reportBuilder: TelemetryReconciliationReportBuilder;

  public constructor(private readonly deps: TelemetryReconciliationServiceDependencies) {
    this.projectionService =
      deps.projectionService ?? new LedgerTelemetryProjectionService({ ledger: deps.ledger });
    this.reportBuilder =
      deps.reportBuilder ??
      new TelemetryReconciliationReportBuilder(
        deps.now === undefined ? {} : { now: deps.now }
      );
  }

  public async collect(
    input: TelemetryReconciliationCollectInput = {}
  ): Promise<TelemetryReconciliationReport> {
    const ledgerFilter = input.ledgerFilter ?? ledgerFilterFromScope(input.scope);
    const projectionQuery =
      input.projectionQuery ?? projectionQueryFromFilter(ledgerFilter, input.scope);
    const events = await collectEvents(this.deps.ledger.query(ledgerFilter));
    const projectionBatch = await this.projectionService.reconcile(projectionQuery);
    const projections = projectionBatch.records;

    return this.reportBuilder.build({
      ...(input.generatedAt !== undefined ? { generatedAt: input.generatedAt } : {}),
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      counters: buildCounters(events, projections),
      uncorrelatedRequiredEventIds: collectUncorrelatedRequiredEventIds(events),
      missingUsageSourceProjectionIds: collectMissingProjectionSourceIds(
        projections,
        "usage"
      ),
      missingAuditSourceProjectionIds: collectMissingProjectionSourceIds(
        projections,
        "audit"
      ),
      ...(input.recoveryReferences !== undefined
        ? { recoveryReferences: input.recoveryReferences }
        : {}),
      ...(input.auditReferences !== undefined ? { auditReferences: input.auditReferences } : {})
    });
  }
}

async function collectEvents(
  events: AsyncIterable<AndromedaEvent>
): Promise<readonly AndromedaEvent[]> {
  const collected: AndromedaEvent[] = [];
  for await (const event of events) {
    collected.push(event);
  }
  return collected;
}

function buildCounters(
  events: readonly AndromedaEvent[],
  projections: readonly TelemetryProjectionRecord[]
): TelemetryReconciliationCounters {
  const runScopedEvents = events.filter(isRunScopedEvent);
  const nodeScopedEvents = events.filter(isNodeScopedEvent);
  const usageProjections = projections.filter((record) => record.consumer === "usage");
  const auditProjections = projections.filter((record) => record.consumer === "audit");

  return {
    ledgerAppendCount: events.length,
    runScopedEventCount: runScopedEvents.length,
    runCorrelatedEventCount: runScopedEvents.filter(hasExecutionRunCorrelation).length,
    nodeScopedEventCount: nodeScopedEvents.length,
    nodeCorrelatedEventCount: nodeScopedEvents.filter(hasExecutionNodeCorrelation).length,
    usageProjectionCount: usageProjections.length,
    usageProjectionSourceIdCount: usageProjections.filter(hasSourceEventCorrelation).length,
    auditProjectionCount: auditProjections.length,
    auditProjectionSourceIdCount: auditProjections.filter(hasSourceEventCorrelation).length
  };
}

function collectUncorrelatedRequiredEventIds(
  events: readonly AndromedaEvent[]
): readonly string[] {
  return events
    .filter((event) => event.kind === "telemetry" && event.correlation === undefined)
    .map((event) => event.id);
}

function collectMissingProjectionSourceIds(
  projections: readonly TelemetryProjectionRecord[],
  consumer: TelemetryProjectionRecord["consumer"]
): readonly string[] {
  return projections
    .filter((record) => record.consumer === consumer && !hasSourceEventCorrelation(record))
    .map((record) => record.id);
}

function isRunScopedEvent(_event: AndromedaEvent): boolean {
  return true;
}

function isNodeScopedEvent(event: AndromedaEvent): boolean {
  return (
    event.missionId !== null ||
    event.workerId !== null ||
    hasExecutionNodeCorrelation(event)
  );
}

function hasExecutionRunCorrelation(event: AndromedaEvent): boolean {
  return hasNonEmptyString(event.correlation?.executionRunId);
}

function hasExecutionNodeCorrelation(event: AndromedaEvent): boolean {
  return hasNonEmptyString(event.correlation?.executionNodeId);
}

function hasSourceEventCorrelation(record: TelemetryProjectionRecord): boolean {
  return hasNonEmptyString(record.correlation.sourceEventId);
}

function hasNonEmptyString(value: string | undefined): boolean {
  return typeof value === "string" && value.length > 0;
}

function ledgerFilterFromScope(
  scope: TelemetryReconciliationScope | undefined
): EventLedgerFilter | undefined {
  if (scope === undefined) {
    return undefined;
  }
  const filter: { -readonly [K in keyof EventLedgerFilter]?: EventLedgerFilter[K] } = {};
  if (scope.projectId !== undefined) filter.projectId = scope.projectId;
  if (scope.missionId !== undefined) filter.missionId = scope.missionId;
  if (scope.executionRunId !== undefined) filter.executionRunId = scope.executionRunId;
  if (scope.since !== undefined) filter.since = scope.since;
  if (scope.until !== undefined) filter.until = scope.until;
  return filter;
}

function projectionQueryFromFilter(
  filter: EventLedgerFilter | undefined,
  scope: TelemetryReconciliationScope | undefined
): TelemetryProjectionQuery {
  const query: { -readonly [K in keyof TelemetryProjectionQuery]?: TelemetryProjectionQuery[K] } =
    {};
  if (filter?.kinds !== undefined) query.kinds = filter.kinds;
  if (filter?.projectId !== undefined) query.projectId = filter.projectId;
  if (filter?.missionId !== undefined) query.missionId = filter.missionId;
  if (filter?.workerId !== undefined) query.workerId = filter.workerId;
  if (filter?.executionRunId !== undefined) query.executionRunId = filter.executionRunId;
  if (filter?.executionNodeId !== undefined) {
    query.executionNodeId = filter.executionNodeId;
  }
  if (filter?.sourceEventId !== undefined) query.sourceEventId = filter.sourceEventId;
  if (filter?.traceId !== undefined) query.traceId = filter.traceId;
  if (filter?.fleetRunId !== undefined) query.fleetRunId = filter.fleetRunId;
  if (filter?.laneId !== undefined) query.laneId = filter.laneId;
  if (filter?.since !== undefined) query.since = filter.since;
  if (filter?.until !== undefined) query.until = filter.until;
  if (query.executionRunId === undefined && scope?.executionRunId !== undefined) {
    query.executionRunId = scope.executionRunId;
  }
  return query;
}
