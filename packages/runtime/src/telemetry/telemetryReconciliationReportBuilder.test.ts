import { describe, expect, it } from "vitest";

import {
  TelemetryReconciliationReportBuilder,
  type TelemetryReconciliationCounters
} from "./telemetryReconciliationReportBuilder";

const generatedAt = "2026-04-28T12:00:00.000Z";

describe("TelemetryReconciliationReportBuilder", () => {
  it("builds a passing enterprise reconciliation evidence report", () => {
    const builder = new TelemetryReconciliationReportBuilder({ now: () => generatedAt });

    const report = builder.build({
      scope: {
        projectId: "star-1",
        missionId: "mission-1",
        executionRunId: "run-1",
        since: "2026-04-28T11:00:00.000Z",
        until: "2026-04-28T12:00:00.000Z"
      },
      counters: counters({
        ledgerAppendCount: 12,
        runScopedEventCount: 10,
        runCorrelatedEventCount: 10,
        nodeScopedEventCount: 8,
        nodeCorrelatedEventCount: 8,
        usageProjectionCount: 4,
        usageProjectionSourceIdCount: 4,
        auditProjectionCount: 6,
        auditProjectionSourceIdCount: 6
      }),
      recoveryReferences: [
        {
          id: "recovery-1",
          kind: "recovery",
          label: "Crash recovery replay evidence"
        }
      ],
      auditReferences: [
        {
          id: "audit-1",
          kind: "audit",
          label: "ExecutionRun audit inspection"
        }
      ]
    });

    expect(report.status).toBe("pass");
    expect(report.generatedAt).toBe(generatedAt);
    expect(report.thresholds).toEqual({
      runCorrelationPercentage: 100,
      nodeCorrelationPercentage: 100,
      usageSourceTraceabilityPercentage: 100,
      auditSourceTraceabilityPercentage: 100,
      uncorrelatedRequiredEventCount: 0
    });
    expect(report.metrics).toMatchObject({
      ledgerAppends: { count: 12 },
      runCorrelation: {
        numerator: 10,
        denominator: 10,
        percentage: 100,
        missingCount: 0,
        status: "pass"
      },
      nodeCorrelation: {
        numerator: 8,
        denominator: 8,
        percentage: 100,
        missingCount: 0,
        status: "pass"
      },
      usageSourceTraceability: {
        numerator: 4,
        denominator: 4,
        percentage: 100,
        missingCount: 0,
        status: "pass"
      },
      auditSourceTraceability: {
        numerator: 6,
        denominator: 6,
        percentage: 100,
        missingCount: 0,
        status: "pass"
      }
    });
    expect(report.failures).toEqual([]);
    expect(report.evidence).toMatchObject({
      uncorrelatedRequiredEventIds: [],
      missingUsageSourceProjectionIds: [],
      missingAuditSourceProjectionIds: [],
      recoveryReferences: [{ id: "recovery-1" }],
      auditReferences: [{ id: "audit-1" }]
    });
  });

  it("fails when a node-scoped event is missing executionNodeId correlation", () => {
    const builder = new TelemetryReconciliationReportBuilder({ now: () => generatedAt });

    const report = builder.build({
      counters: counters({
        ledgerAppendCount: 9,
        runScopedEventCount: 9,
        runCorrelatedEventCount: 9,
        nodeScopedEventCount: 4,
        nodeCorrelatedEventCount: 3,
        usageProjectionCount: 2,
        usageProjectionSourceIdCount: 2,
        auditProjectionCount: 3,
        auditProjectionSourceIdCount: 3
      })
    });

    expect(report.status).toBe("fail");
    expect(report.metrics.nodeCorrelation).toEqual({
      numerator: 3,
      denominator: 4,
      percentage: 75,
      missingCount: 1,
      status: "fail"
    });
    expect(report.failures).toEqual([
      expect.objectContaining({
        code: "missing-node-correlation",
        expected: 4,
        actual: 3,
        missingCount: 1
      })
    ]);
  });

  it("fails when usage or audit projections do not preserve source event ids", () => {
    const builder = new TelemetryReconciliationReportBuilder({ now: () => generatedAt });

    const report = builder.build({
      counters: counters({
        ledgerAppendCount: 7,
        runScopedEventCount: 7,
        runCorrelatedEventCount: 7,
        nodeScopedEventCount: 5,
        nodeCorrelatedEventCount: 5,
        usageProjectionCount: 3,
        usageProjectionSourceIdCount: 2,
        auditProjectionCount: 2,
        auditProjectionSourceIdCount: 1
      }),
      missingUsageSourceProjectionIds: ["usage:sdk-turn:turn-2"],
      missingAuditSourceProjectionIds: ["audit:audit-projection:event-3"]
    });

    expect(report.status).toBe("fail");
    expect(report.metrics.usageSourceTraceability).toMatchObject({
      percentage: 66.67,
      missingCount: 1,
      status: "fail"
    });
    expect(report.metrics.auditSourceTraceability).toMatchObject({
      percentage: 50,
      missingCount: 1,
      status: "fail"
    });
    expect(report.failures.map((failure) => failure.code)).toEqual([
      "missing-usage-source-traceability",
      "missing-audit-source-traceability"
    ]);
    expect(report.failures[0]?.ids).toEqual(["usage:sdk-turn:turn-2"]);
    expect(report.failures[1]?.ids).toEqual(["audit:audit-projection:event-3"]);
  });

  it("fails when required telemetry events remain uncorrelated", () => {
    const builder = new TelemetryReconciliationReportBuilder({ now: () => generatedAt });

    const report = builder.build({
      counters: counters({
        ledgerAppendCount: 3,
        runScopedEventCount: 2,
        runCorrelatedEventCount: 2,
        nodeScopedEventCount: 2,
        nodeCorrelatedEventCount: 2,
        usageProjectionCount: 1,
        usageProjectionSourceIdCount: 1,
        auditProjectionCount: 1,
        auditProjectionSourceIdCount: 1
      }),
      uncorrelatedRequiredEventIds: ["event-missing-correlation"]
    });

    expect(report.status).toBe("fail");
    expect(report.failures).toEqual([
      expect.objectContaining({
        code: "uncorrelated-required-event",
        expected: 0,
        actual: 1,
        ids: ["event-missing-correlation"]
      })
    ]);
  });
});

function counters(
  overrides: Partial<TelemetryReconciliationCounters> = {}
): TelemetryReconciliationCounters {
  return {
    ledgerAppendCount: 0,
    runScopedEventCount: 0,
    runCorrelatedEventCount: 0,
    nodeScopedEventCount: 0,
    nodeCorrelatedEventCount: 0,
    usageProjectionCount: 0,
    usageProjectionSourceIdCount: 0,
    auditProjectionCount: 0,
    auditProjectionSourceIdCount: 0,
    ...overrides
  };
}
