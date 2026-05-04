import type { RendererDiagnostics } from "@andromeda/shared/domain/types";

export type RendererHealthSeverity = "info" | "warning" | "critical";

export type RendererHealthIssueId =
  | "render.fps.low"
  | "render.frame.spike"
  | "render.drawCalls.high"
  | "render.triangles.high"
  | "render.dpr.clamped"
  | "render.shipCount.correlated"
  | "render.materials.growing"
  | "render.programs.growing"
  | "render.textures.growing";

export interface RendererHealthWindow {
  readonly sampleCount: number;
  readonly averageFrameMs: number;
  readonly averageFps: number;
  readonly maxFrameMs: number;
  readonly maxDrawCalls: number;
  readonly maxTriangleCount: number;
  readonly maxActiveShipCount: number;
  readonly minMaterialCount: number;
  readonly maxMaterialCount: number;
  readonly minShaderProgramCount: number;
  readonly maxShaderProgramCount: number;
  readonly minTextureCount: number;
  readonly maxTextureCount: number;
}

export interface RendererHealthIssue {
  readonly id: RendererHealthIssueId;
  readonly severity: RendererHealthSeverity;
  readonly message: string;
  readonly likelyCause: string;
  readonly observedAt: string;
  readonly diagnostics: RendererDiagnostics;
  readonly window: RendererHealthWindow;
}

export interface RendererHealthSessionSummary {
  readonly sampleCount: number;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly worstFrameMs: number;
  readonly averageFrameMs: number;
  readonly averageFps: number;
  readonly maxDrawCalls: number;
  readonly maxTriangleCount: number;
  readonly maxActiveShipCount: number;
  readonly maxMaterialCount: number;
  readonly maxShaderProgramCount: number;
  readonly maxTextureCount: number;
  readonly issueCounts: Readonly<Record<string, number>>;
  readonly mostCommonIssueId: string | null;
}

export interface RendererHealthThresholds {
  readonly lowFpsWarning: number;
  readonly lowFpsCritical: number;
  readonly frameSpikeWarningMs: number;
  readonly frameSpikeCriticalMs: number;
  readonly frameSpikeMultiplier: number;
  readonly drawCallsWarning: number;
  readonly drawCallsCritical: number;
  readonly trianglesWarning: number;
  readonly trianglesCritical: number;
  readonly dprClampedInfo: number;
  readonly shipCountWarning: number;
  readonly shipCountCritical: number;
  readonly shipFrameWarningMs: number;
  readonly shipFrameCriticalMs: number;
  readonly materialGrowthWarning: number;
  readonly shaderProgramGrowthWarning: number;
  readonly textureGrowthWarning: number;
}

export interface RendererHealthMonitorOptions {
  readonly windowSize?: number;
  readonly cooldownMs?: number;
  readonly thresholds?: Partial<RendererHealthThresholds>;
}

interface LastEmission {
  readonly severity: RendererHealthSeverity;
  readonly emittedAtMs: number;
}

const DEFAULT_WINDOW_SIZE = 12;
const DEFAULT_COOLDOWN_MS = 30_000;

const DEFAULT_THRESHOLDS: RendererHealthThresholds = {
  lowFpsWarning: 45,
  lowFpsCritical: 30,
  frameSpikeWarningMs: 42,
  frameSpikeCriticalMs: 80,
  frameSpikeMultiplier: 2.1,
  drawCallsWarning: 80,
  drawCallsCritical: 140,
  trianglesWarning: 150_000,
  trianglesCritical: 300_000,
  dprClampedInfo: 1.5,
  shipCountWarning: 12,
  shipCountCritical: 24,
  shipFrameWarningMs: 22,
  shipFrameCriticalMs: 30,
  materialGrowthWarning: 6,
  shaderProgramGrowthWarning: 3,
  textureGrowthWarning: 2
};

const SEVERITY_RANK: Readonly<Record<RendererHealthSeverity, number>> = {
  info: 0,
  warning: 1,
  critical: 2
};

function mergeThresholds(
  overrides: Partial<RendererHealthThresholds> | undefined
): RendererHealthThresholds {
  return {
    ...DEFAULT_THRESHOLDS,
    ...(overrides ?? {})
  };
}

function average(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function maxOf(values: readonly number[]): number {
  return values.length === 0 ? 0 : Math.max(...values);
}

function minOf(values: readonly number[]): number {
  return values.length === 0 ? 0 : Math.min(...values);
}

function issueCountRecord(counts: ReadonlyMap<RendererHealthIssueId, number>): Readonly<Record<string, number>> {
  const result: Record<string, number> = {};
  for (const [key, value] of counts) {
    result[key] = value;
  }
  return result;
}

function mostCommonIssueId(counts: ReadonlyMap<RendererHealthIssueId, number>): string | null {
  let selected: string | null = null;
  let selectedCount = 0;
  for (const [key, count] of counts) {
    if (count > selectedCount) {
      selected = key;
      selectedCount = count;
    }
  }
  return selected;
}

export class RendererHealthMonitor {
  private readonly windowSize: number;
  private readonly cooldownMs: number;
  private readonly thresholds: RendererHealthThresholds;
  private readonly samples: RendererDiagnostics[] = [];
  private readonly lastEmissions = new Map<RendererHealthIssueId, LastEmission>();
  private readonly issueCounts = new Map<RendererHealthIssueId, number>();
  private readonly startedAtMs: number;
  private worstFrameMs = 0;
  private maxDrawCalls = 0;
  private maxTriangleCount = 0;
  private maxActiveShipCount = 0;
  private maxMaterialCount = 0;
  private maxShaderProgramCount = 0;
  private maxTextureCount = 0;

  public constructor(options: RendererHealthMonitorOptions = {}, startedAtMs: number = Date.now()) {
    this.windowSize = Math.max(2, Math.floor(options.windowSize ?? DEFAULT_WINDOW_SIZE));
    this.cooldownMs = Math.max(0, options.cooldownMs ?? DEFAULT_COOLDOWN_MS);
    this.thresholds = mergeThresholds(options.thresholds);
    this.startedAtMs = startedAtMs;
  }

  public record(
    diagnostics: RendererDiagnostics,
    observedAtMs: number = Date.now()
  ): readonly RendererHealthIssue[] {
    this.samples.push(diagnostics);
    if (this.samples.length > this.windowSize) {
      this.samples.shift();
    }
    this.updateSessionExtremes(diagnostics);

    const window = this.buildWindow();
    const candidates = this.detectIssues(diagnostics, window, observedAtMs);
    const emitted: RendererHealthIssue[] = [];
    for (const issue of candidates) {
      this.issueCounts.set(issue.id, (this.issueCounts.get(issue.id) ?? 0) + 1);
      if (this.shouldEmit(issue, observedAtMs)) {
        this.lastEmissions.set(issue.id, {
          severity: issue.severity,
          emittedAtMs: observedAtMs
        });
        emitted.push(issue);
      }
    }
    return emitted;
  }

  public summarize(endedAtMs: number = Date.now()): RendererHealthSessionSummary {
    const window = this.buildWindow();
    return {
      sampleCount: this.samples.length,
      startedAt: new Date(this.startedAtMs).toISOString(),
      endedAt: new Date(endedAtMs).toISOString(),
      worstFrameMs: this.worstFrameMs,
      averageFrameMs: window.averageFrameMs,
      averageFps: window.averageFps,
      maxDrawCalls: this.maxDrawCalls,
      maxTriangleCount: this.maxTriangleCount,
      maxActiveShipCount: this.maxActiveShipCount,
      maxMaterialCount: this.maxMaterialCount,
      maxShaderProgramCount: this.maxShaderProgramCount,
      maxTextureCount: this.maxTextureCount,
      issueCounts: issueCountRecord(this.issueCounts),
      mostCommonIssueId: mostCommonIssueId(this.issueCounts)
    };
  }

  private updateSessionExtremes(diagnostics: RendererDiagnostics): void {
    this.worstFrameMs = Math.max(this.worstFrameMs, diagnostics.lastFrameMs);
    this.maxDrawCalls = Math.max(this.maxDrawCalls, diagnostics.drawCalls);
    this.maxTriangleCount = Math.max(this.maxTriangleCount, diagnostics.triangleCount);
    this.maxActiveShipCount = Math.max(this.maxActiveShipCount, diagnostics.activeShipCount);
    this.maxMaterialCount = Math.max(this.maxMaterialCount, diagnostics.materialCount);
    this.maxShaderProgramCount = Math.max(
      this.maxShaderProgramCount,
      diagnostics.shaderProgramCount
    );
    this.maxTextureCount = Math.max(this.maxTextureCount, diagnostics.textureCount);
  }

  private buildWindow(): RendererHealthWindow {
    const frameTimes = this.samples
      .map((sample) => sample.lastFrameMs > 0 ? sample.lastFrameMs : sample.averageFrameMs)
      .filter((value) => value > 0);
    const averageFrameMs = average(frameTimes);
    return {
      sampleCount: this.samples.length,
      averageFrameMs,
      averageFps: averageFrameMs > 0 ? 1000 / averageFrameMs : 0,
      maxFrameMs: maxOf(frameTimes),
      maxDrawCalls: maxOf(this.samples.map((sample) => sample.drawCalls)),
      maxTriangleCount: maxOf(this.samples.map((sample) => sample.triangleCount)),
      maxActiveShipCount: maxOf(this.samples.map((sample) => sample.activeShipCount)),
      minMaterialCount: minOf(this.samples.map((sample) => sample.materialCount)),
      maxMaterialCount: maxOf(this.samples.map((sample) => sample.materialCount)),
      minShaderProgramCount: minOf(this.samples.map((sample) => sample.shaderProgramCount)),
      maxShaderProgramCount: maxOf(this.samples.map((sample) => sample.shaderProgramCount)),
      minTextureCount: minOf(this.samples.map((sample) => sample.textureCount)),
      maxTextureCount: maxOf(this.samples.map((sample) => sample.textureCount))
    };
  }

  private detectIssues(
    diagnostics: RendererDiagnostics,
    window: RendererHealthWindow,
    observedAtMs: number
  ): readonly RendererHealthIssue[] {
    const issues: RendererHealthIssue[] = [];
    const observedAt = new Date(observedAtMs).toISOString();

    if (
      window.sampleCount >= 2 &&
      window.averageFps > 0 &&
      window.averageFps < this.thresholds.lowFpsWarning
    ) {
      const severity = window.averageFps < this.thresholds.lowFpsCritical ? "critical" : "warning";
      issues.push(this.buildIssue({
        id: "render.fps.low",
        severity,
        message: `Average renderer FPS is ${window.averageFps.toFixed(1)} over the current window.`,
        likelyCause: "Frame cost is consistently high; compare draw calls, active ships, and triangle count in this same issue payload.",
        observedAt,
        diagnostics,
        window
      }));
    }

    if (
      diagnostics.lastFrameMs >= this.thresholds.frameSpikeCriticalMs ||
      (
        diagnostics.lastFrameMs >= this.thresholds.frameSpikeWarningMs &&
        diagnostics.lastFrameMs >= window.averageFrameMs * this.thresholds.frameSpikeMultiplier
      )
    ) {
      const severity =
        diagnostics.lastFrameMs >= this.thresholds.frameSpikeCriticalMs ? "critical" : "warning";
      issues.push(this.buildIssue({
        id: "render.frame.spike",
        severity,
        message: `Last frame took ${diagnostics.lastFrameMs.toFixed(1)}ms.`,
        likelyCause: "A transient update or GPU upload spiked; check whether stars, labels, trails, or backdrop changed near this sample.",
        observedAt,
        diagnostics,
        window
      }));
    }

    if (diagnostics.drawCalls >= this.thresholds.drawCallsWarning) {
      const severity =
        diagnostics.drawCalls >= this.thresholds.drawCallsCritical ? "critical" : "warning";
      issues.push(this.buildIssue({
        id: "render.drawCalls.high",
        severity,
        message: `Renderer draw calls reached ${diagnostics.drawCalls}.`,
        likelyCause: "Too many separate scene objects or materials are rendering; active ships, trails, halos, and backdrop layers are likely contributors.",
        observedAt,
        diagnostics,
        window
      }));
    }

    if (diagnostics.triangleCount >= this.thresholds.trianglesWarning) {
      const severity =
        diagnostics.triangleCount >= this.thresholds.trianglesCritical ? "critical" : "warning";
      issues.push(this.buildIssue({
        id: "render.triangles.high",
        severity,
        message: `Renderer triangle count reached ${diagnostics.triangleCount}.`,
        likelyCause: "Geometry density is high; inspect star count, home/detail meshes, skybox, and any future decorative meshes before adding more visual load.",
        observedAt,
        diagnostics,
        window
      }));
    }

    if (diagnostics.devicePixelRatio >= this.thresholds.dprClampedInfo) {
      issues.push(this.buildIssue({
        id: "render.dpr.clamped",
        severity: "info",
        message: `Renderer DPR is ${diagnostics.devicePixelRatio.toFixed(2)}.`,
        likelyCause: "High-DPI output is expensive; the WebGL2 renderer caps DPR to protect frame time on dense displays.",
        observedAt,
        diagnostics,
        window
      }));
    }

    if (
      diagnostics.activeShipCount >= this.thresholds.shipCountWarning &&
      window.averageFrameMs >= this.thresholds.shipFrameWarningMs
    ) {
      const severity =
        diagnostics.activeShipCount >= this.thresholds.shipCountCritical ||
        window.averageFrameMs >= this.thresholds.shipFrameCriticalMs
          ? "critical"
          : "warning";
      issues.push(this.buildIssue({
        id: "render.shipCount.correlated",
        severity,
        message: `${diagnostics.activeShipCount} active ships are present while average frame time is ${window.averageFrameMs.toFixed(1)}ms.`,
        likelyCause: "Mission ship meshes, tethers, and trail buffers are correlated with the slowdown in this window.",
        observedAt,
        diagnostics,
        window
      }));
    }

    const materialGrowth = window.maxMaterialCount - window.minMaterialCount;
    if (window.sampleCount >= 4 && materialGrowth >= this.thresholds.materialGrowthWarning) {
      issues.push(this.buildIssue({
        id: "render.materials.growing",
        severity: "warning",
        message: `Material count grew by ${materialGrowth} within the rolling window.`,
        likelyCause: "Materials may be leaking or being rebuilt instead of reused during scene updates.",
        observedAt,
        diagnostics,
        window
      }));
    }

    const programGrowth = window.maxShaderProgramCount - window.minShaderProgramCount;
    if (window.sampleCount >= 4 && programGrowth >= this.thresholds.shaderProgramGrowthWarning) {
      issues.push(this.buildIssue({
        id: "render.programs.growing",
        severity: "warning",
        message: `Shader program count grew by ${programGrowth} within the rolling window.`,
        likelyCause: "New shader variants are compiling during interaction; check material option churn.",
        observedAt,
        diagnostics,
        window
      }));
    }

    const textureGrowth = window.maxTextureCount - window.minTextureCount;
    if (window.sampleCount >= 4 && textureGrowth >= this.thresholds.textureGrowthWarning) {
      issues.push(this.buildIssue({
        id: "render.textures.growing",
        severity: "warning",
        message: `Texture count grew by ${textureGrowth} within the rolling window.`,
        likelyCause: "Backdrop or generated textures may be rebuilt too often instead of reused.",
        observedAt,
        diagnostics,
        window
      }));
    }

    return issues;
  }

  private buildIssue(issue: RendererHealthIssue): RendererHealthIssue {
    return issue;
  }

  private shouldEmit(issue: RendererHealthIssue, observedAtMs: number): boolean {
    const previous = this.lastEmissions.get(issue.id);
    if (previous === undefined) {
      return true;
    }
    if (SEVERITY_RANK[issue.severity] !== SEVERITY_RANK[previous.severity]) {
      return true;
    }
    return observedAtMs - previous.emittedAtMs >= this.cooldownMs;
  }
}
