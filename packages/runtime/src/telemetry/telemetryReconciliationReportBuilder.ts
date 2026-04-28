export const TELEMETRY_RECONCILIATION_REPORT_VERSION =
  "telemetry-reconciliation.v1" as const;

const REQUIRED_PERCENTAGE = 100;

export type TelemetryReconciliationStatus = "pass" | "fail";

export type TelemetryReconciliationFailureCode =
  | "missing-run-correlation"
  | "missing-node-correlation"
  | "missing-usage-source-traceability"
  | "missing-audit-source-traceability"
  | "uncorrelated-required-event";

export interface TelemetryReconciliationReportBuilderDependencies {
  readonly now?: () => string;
}

export interface TelemetryReconciliationScope {
  readonly projectId?: string;
  readonly missionId?: string;
  readonly executionRunId?: string;
  readonly since?: string;
  readonly until?: string;
}

export interface TelemetryReconciliationCounters {
  readonly ledgerAppendCount: number;
  readonly runScopedEventCount: number;
  readonly runCorrelatedEventCount: number;
  readonly nodeScopedEventCount: number;
  readonly nodeCorrelatedEventCount: number;
  readonly usageProjectionCount: number;
  readonly usageProjectionSourceIdCount: number;
  readonly auditProjectionCount: number;
  readonly auditProjectionSourceIdCount: number;
}

export interface TelemetryReconciliationEvidenceReference {
  readonly id: string;
  readonly kind: "recovery" | "audit" | "ledger" | "release-gate";
  readonly label: string;
  readonly uri?: string;
  readonly occurredAt?: string;
}

export interface TelemetryReconciliationReportInput {
  readonly generatedAt?: string;
  readonly scope?: TelemetryReconciliationScope;
  readonly counters: TelemetryReconciliationCounters;
  readonly uncorrelatedRequiredEventIds?: readonly string[];
  readonly missingUsageSourceProjectionIds?: readonly string[];
  readonly missingAuditSourceProjectionIds?: readonly string[];
  readonly recoveryReferences?: readonly TelemetryReconciliationEvidenceReference[];
  readonly auditReferences?: readonly TelemetryReconciliationEvidenceReference[];
}

export interface TelemetryReconciliationThresholds {
  readonly runCorrelationPercentage: number;
  readonly nodeCorrelationPercentage: number;
  readonly usageSourceTraceabilityPercentage: number;
  readonly auditSourceTraceabilityPercentage: number;
  readonly uncorrelatedRequiredEventCount: number;
}

export interface TelemetryReconciliationMetric {
  readonly numerator: number;
  readonly denominator: number;
  readonly percentage: number;
  readonly missingCount: number;
  readonly status: TelemetryReconciliationStatus;
}

export interface TelemetryReconciliationMetrics {
  readonly ledgerAppends: {
    readonly count: number;
  };
  readonly runCorrelation: TelemetryReconciliationMetric;
  readonly nodeCorrelation: TelemetryReconciliationMetric;
  readonly usageSourceTraceability: TelemetryReconciliationMetric;
  readonly auditSourceTraceability: TelemetryReconciliationMetric;
}

export interface TelemetryReconciliationFailure {
  readonly code: TelemetryReconciliationFailureCode;
  readonly message: string;
  readonly expected: number;
  readonly actual: number;
  readonly missingCount: number;
  readonly ids: readonly string[];
}

export interface TelemetryReconciliationEvidence {
  readonly uncorrelatedRequiredEventIds: readonly string[];
  readonly missingUsageSourceProjectionIds: readonly string[];
  readonly missingAuditSourceProjectionIds: readonly string[];
  readonly recoveryReferences: readonly TelemetryReconciliationEvidenceReference[];
  readonly auditReferences: readonly TelemetryReconciliationEvidenceReference[];
}

export interface TelemetryReconciliationReport {
  readonly reportVersion: typeof TELEMETRY_RECONCILIATION_REPORT_VERSION;
  readonly generatedAt: string;
  readonly status: TelemetryReconciliationStatus;
  readonly scope: TelemetryReconciliationScope;
  readonly thresholds: TelemetryReconciliationThresholds;
  readonly counters: TelemetryReconciliationCounters;
  readonly metrics: TelemetryReconciliationMetrics;
  readonly failures: readonly TelemetryReconciliationFailure[];
  readonly evidence: TelemetryReconciliationEvidence;
}

const STRICT_THRESHOLDS: TelemetryReconciliationThresholds = {
  runCorrelationPercentage: REQUIRED_PERCENTAGE,
  nodeCorrelationPercentage: REQUIRED_PERCENTAGE,
  usageSourceTraceabilityPercentage: REQUIRED_PERCENTAGE,
  auditSourceTraceabilityPercentage: REQUIRED_PERCENTAGE,
  uncorrelatedRequiredEventCount: 0
};

/**
 * Builds a deterministic release-gate evidence object from telemetry counters.
 * Data collection stays outside this class so ledger, audit, and usage stores
 * can evolve without changing the cutover acceptance contract.
 */
export class TelemetryReconciliationReportBuilder {
  private readonly now: () => string;

  public constructor(deps: TelemetryReconciliationReportBuilderDependencies = {}) {
    this.now = deps.now ?? defaultNow;
  }

  public build(input: TelemetryReconciliationReportInput): TelemetryReconciliationReport {
    const counters = normalizeCounters(input.counters);
    const evidence = normalizeEvidence(input);
    const metrics = buildMetrics(counters);
    const failures = buildFailures(metrics, evidence);

    return {
      reportVersion: TELEMETRY_RECONCILIATION_REPORT_VERSION,
      generatedAt: input.generatedAt ?? this.now(),
      status: failures.length === 0 ? "pass" : "fail",
      scope: input.scope ?? {},
      thresholds: STRICT_THRESHOLDS,
      counters,
      metrics,
      failures,
      evidence
    };
  }
}

function buildMetrics(
  counters: TelemetryReconciliationCounters
): TelemetryReconciliationMetrics {
  return {
    ledgerAppends: {
      count: counters.ledgerAppendCount
    },
    runCorrelation: metric(
      counters.runCorrelatedEventCount,
      counters.runScopedEventCount
    ),
    nodeCorrelation: metric(
      counters.nodeCorrelatedEventCount,
      counters.nodeScopedEventCount
    ),
    usageSourceTraceability: metric(
      counters.usageProjectionSourceIdCount,
      counters.usageProjectionCount
    ),
    auditSourceTraceability: metric(
      counters.auditProjectionSourceIdCount,
      counters.auditProjectionCount
    )
  };
}

function buildFailures(
  metrics: TelemetryReconciliationMetrics,
  evidence: TelemetryReconciliationEvidence
): readonly TelemetryReconciliationFailure[] {
  const failures: TelemetryReconciliationFailure[] = [];

  addMetricFailure(
    failures,
    "missing-run-correlation",
    "Every run-scoped telemetry event must carry executionRunId correlation.",
    metrics.runCorrelation,
    []
  );
  addMetricFailure(
    failures,
    "missing-node-correlation",
    "Every node-scoped telemetry event must carry executionNodeId correlation.",
    metrics.nodeCorrelation,
    []
  );
  addMetricFailure(
    failures,
    "missing-usage-source-traceability",
    "Every derived usage projection must preserve its source event id.",
    metrics.usageSourceTraceability,
    evidence.missingUsageSourceProjectionIds
  );
  addMetricFailure(
    failures,
    "missing-audit-source-traceability",
    "Every derived audit projection must preserve its source event id.",
    metrics.auditSourceTraceability,
    evidence.missingAuditSourceProjectionIds
  );

  if (evidence.uncorrelatedRequiredEventIds.length > 0) {
    failures.push({
      code: "uncorrelated-required-event",
      message: "Required telemetry events without correlation are release blockers.",
      expected: STRICT_THRESHOLDS.uncorrelatedRequiredEventCount,
      actual: evidence.uncorrelatedRequiredEventIds.length,
      missingCount: evidence.uncorrelatedRequiredEventIds.length,
      ids: evidence.uncorrelatedRequiredEventIds
    });
  }

  return failures;
}

function addMetricFailure(
  failures: TelemetryReconciliationFailure[],
  code: TelemetryReconciliationFailureCode,
  message: string,
  metricValue: TelemetryReconciliationMetric,
  ids: readonly string[]
): void {
  if (metricValue.status === "pass" && ids.length === 0) {
    return;
  }
  failures.push({
    code,
    message,
    expected: metricValue.denominator,
    actual: metricValue.numerator,
    missingCount: metricValue.missingCount,
    ids
  });
}

function metric(
  numerator: number,
  denominator: number
): TelemetryReconciliationMetric {
  const missingCount = denominator - numerator;
  return {
    numerator,
    denominator,
    percentage: denominator === 0 ? REQUIRED_PERCENTAGE : roundPercentage(numerator, denominator),
    missingCount,
    status: missingCount === 0 ? "pass" : "fail"
  };
}

function normalizeCounters(
  counters: TelemetryReconciliationCounters
): TelemetryReconciliationCounters {
  const normalized: TelemetryReconciliationCounters = {
    ledgerAppendCount: readNonNegativeInteger(counters.ledgerAppendCount, "ledgerAppendCount"),
    runScopedEventCount: readNonNegativeInteger(
      counters.runScopedEventCount,
      "runScopedEventCount"
    ),
    runCorrelatedEventCount: readNonNegativeInteger(
      counters.runCorrelatedEventCount,
      "runCorrelatedEventCount"
    ),
    nodeScopedEventCount: readNonNegativeInteger(
      counters.nodeScopedEventCount,
      "nodeScopedEventCount"
    ),
    nodeCorrelatedEventCount: readNonNegativeInteger(
      counters.nodeCorrelatedEventCount,
      "nodeCorrelatedEventCount"
    ),
    usageProjectionCount: readNonNegativeInteger(
      counters.usageProjectionCount,
      "usageProjectionCount"
    ),
    usageProjectionSourceIdCount: readNonNegativeInteger(
      counters.usageProjectionSourceIdCount,
      "usageProjectionSourceIdCount"
    ),
    auditProjectionCount: readNonNegativeInteger(
      counters.auditProjectionCount,
      "auditProjectionCount"
    ),
    auditProjectionSourceIdCount: readNonNegativeInteger(
      counters.auditProjectionSourceIdCount,
      "auditProjectionSourceIdCount"
    )
  };

  assertSubsetCount(
    normalized.runCorrelatedEventCount,
    normalized.runScopedEventCount,
    "runCorrelatedEventCount",
    "runScopedEventCount"
  );
  assertSubsetCount(
    normalized.nodeCorrelatedEventCount,
    normalized.nodeScopedEventCount,
    "nodeCorrelatedEventCount",
    "nodeScopedEventCount"
  );
  assertSubsetCount(
    normalized.usageProjectionSourceIdCount,
    normalized.usageProjectionCount,
    "usageProjectionSourceIdCount",
    "usageProjectionCount"
  );
  assertSubsetCount(
    normalized.auditProjectionSourceIdCount,
    normalized.auditProjectionCount,
    "auditProjectionSourceIdCount",
    "auditProjectionCount"
  );

  return normalized;
}

function normalizeEvidence(
  input: TelemetryReconciliationReportInput
): TelemetryReconciliationEvidence {
  return {
    uncorrelatedRequiredEventIds: normalizeIds(
      input.uncorrelatedRequiredEventIds ?? [],
      "uncorrelatedRequiredEventIds"
    ),
    missingUsageSourceProjectionIds: normalizeIds(
      input.missingUsageSourceProjectionIds ?? [],
      "missingUsageSourceProjectionIds"
    ),
    missingAuditSourceProjectionIds: normalizeIds(
      input.missingAuditSourceProjectionIds ?? [],
      "missingAuditSourceProjectionIds"
    ),
    recoveryReferences: normalizeReferences(input.recoveryReferences ?? [], "recoveryReferences"),
    auditReferences: normalizeReferences(input.auditReferences ?? [], "auditReferences")
  };
}

function normalizeIds(ids: readonly string[], fieldName: string): readonly string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new TypeError(`${fieldName} must contain only non-empty strings`);
    }
    if (!seen.has(id)) {
      seen.add(id);
      normalized.push(id);
    }
  }
  return normalized;
}

function normalizeReferences(
  references: readonly TelemetryReconciliationEvidenceReference[],
  fieldName: string
): readonly TelemetryReconciliationEvidenceReference[] {
  return references.map((reference, index) => {
    if (reference.id.trim().length === 0) {
      throw new TypeError(`${fieldName}[${index}].id must be a non-empty string`);
    }
    if (reference.label.trim().length === 0) {
      throw new TypeError(`${fieldName}[${index}].label must be a non-empty string`);
    }
    return { ...reference };
  });
}

function readNonNegativeInteger(value: number, fieldName: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${fieldName} must be a non-negative integer`);
  }
  return value;
}

function assertSubsetCount(
  actual: number,
  total: number,
  actualName: string,
  totalName: string
): void {
  if (actual > total) {
    throw new RangeError(`${actualName} cannot exceed ${totalName}`);
  }
}

function roundPercentage(numerator: number, denominator: number): number {
  return Number(((numerator / denominator) * REQUIRED_PERCENTAGE).toFixed(2));
}

function defaultNow(): string {
  return new Date().toISOString();
}
