export const filesystemRealms = [
  "agent-home",
  "project-catalog",
  "project-star",
  "mission-worktree",
  "history-store",
  "memory-graph"
] as const;

export type FilesystemRealm = (typeof filesystemRealms)[number];

export type ProjectLifecycleState = "selected" | "pinned" | "dormant";

export interface GitState {
  readonly branch: string | null;
  readonly remoteUrl: string | null;
  readonly hasUncommittedChanges: boolean;
  readonly aheadBy: number;
  readonly behindBy: number;
}

export interface ProjectStackSummary {
  readonly languages: readonly string[];
  readonly frameworks: readonly string[];
  readonly packageManagers: readonly string[];
  readonly runtimes: readonly string[];
}

export interface ProjectMetrics {
  readonly linesOfCode: number;
  readonly fileCount: number;
  readonly lastScannedAt: string;
  readonly linesByLanguage: Readonly<Record<string, number>>;
}

export interface DevAction {
  readonly id: string;
  readonly label: string;
  readonly command: readonly string[];
  readonly workingDirectory: string;
}

export interface LocalUrl {
  readonly label: string;
  readonly href: string;
  readonly source: "detected" | "user";
}

export interface ProjectCatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly absolutePath: string;
  readonly stack: ProjectStackSummary;
  readonly gitState: GitState;
  readonly metrics: ProjectMetrics;
  readonly readmeSummary: string | null;
  readonly devActions: readonly DevAction[];
  readonly localUrls: readonly LocalUrl[];
  readonly lifecycle: ProjectLifecycleState;
}

export interface GalaxyPosition {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export type LevelOfDetailState = "catalog-only" | "distant" | "standard" | "inspection";

export interface ProjectStarOverlay {
  readonly id: string;
  readonly kind: "mission" | "worker" | "collision" | "memory" | "usage" | "review";
  readonly severity: "info" | "attention" | "blocked";
}

export interface ProjectStar {
  readonly catalogEntry: ProjectCatalogEntry;
  readonly position: GalaxyPosition;
  readonly radius: number;
  readonly surfaceDensity: number;
  readonly lodState: LevelOfDetailState;
  readonly overlays: readonly ProjectStarOverlay[];
  readonly activeMissionIds: readonly string[];
  readonly activeWorkerIds: readonly string[];
  readonly collisionZoneIds: readonly string[];
  readonly memoryNodeIds: readonly string[];
  readonly usageLedgerIds: readonly string[];
}

/**
 * Available worker runtime identifiers.
 *
 * **Live runtime:** `andromeda-agent` — the only runtime with a registered
 * adapter. New missions always spawn against this.
 */
export type WorkerRuntime = "andromeda-agent";
export type WorkerProvider = "anthropic";
export type ModelProvider = WorkerProvider | "openai" | "local" | "custom";
export type WorkerRole = "architect" | "implementer" | "reviewer" | "researcher" | "operator";
export type WorkerStatus = "idle" | "planning" | "running" | "blocked" | "stopped" | "complete";

export interface ModelCapabilityProfile {
  readonly contextWindowTokens: number | null;
  readonly supportsToolUse: boolean;
  readonly supportsVision: boolean;
  readonly supportsReasoningTokens: boolean;
}

export interface ModelPricingMetadata {
  readonly inputUsdPerMillionTokens: number | null;
  readonly outputUsdPerMillionTokens: number | null;
  readonly cacheReadUsdPerMillionTokens: number | null;
  readonly cacheWriteUsdPerMillionTokens: number | null;
}

export interface ModelIdentity {
  readonly id: string;
  readonly provider: ModelProvider;
  readonly displayName: string;
  readonly family: string;
  readonly version: string | null;
  readonly capabilities: ModelCapabilityProfile;
  readonly pricing: ModelPricingMetadata | null;
}

export type ModelRoutingPolicy = "fixed" | "provider-default" | "fallback";

export interface ModelSelection {
  readonly requested: ModelIdentity;
  readonly effective?: ModelIdentity;
  readonly routingPolicy: ModelRoutingPolicy;
  readonly fallbackModelIds: readonly string[];
}

export const DEFAULT_ANTHROPIC_MODEL: ModelIdentity = {
  id: "claude-sonnet-4-6",
  provider: "anthropic",
  displayName: "Claude Sonnet 4.6",
  family: "claude-sonnet",
  version: "4.6",
  capabilities: {
    contextWindowTokens: null,
    supportsToolUse: true,
    supportsVision: false,
    supportsReasoningTokens: false
  },
  pricing: null
};

export const DEFAULT_MODEL_SELECTION: ModelSelection = {
  requested: DEFAULT_ANTHROPIC_MODEL,
  effective: DEFAULT_ANTHROPIC_MODEL,
  routingPolicy: "fixed",
  fallbackModelIds: []
};

export interface WorkerUnit {
  readonly id: string;
  readonly runtime: WorkerRuntime;
  readonly provider: WorkerProvider;
  readonly role: WorkerRole;
  readonly status: WorkerStatus;
  readonly currentMissionId: string | null;
  readonly currentStarId: string | null;
  readonly route: readonly string[];
  readonly invokedSkills: readonly string[];
  readonly controlGroupId: string | null;
  readonly safetyPolicyId: string;
}

/**
 * `awaiting` is the parked-between-turns state for SDK-backed missions. The
 * agent has finished a turn but the user has not yet marked the mission
 * complete; the orbiting ship stays at the planet awaiting follow-up. Only
 * `mission.complete` (explicit user action) can move a mission from
 * `awaiting` to `complete`.
 */
export type MissionStatus =
  | "draft"
  | "planned"
  | "running"
  | "awaiting"
  | "reviewing"
  | "blocked"
  | "complete"
  | "cancelled";

export interface Mission {
  readonly id: string;
  readonly targetStarId: string;
  readonly prompt: string;
  readonly runtime: WorkerRuntime;
  readonly role: WorkerRole;
  readonly modelSelection?: ModelSelection;
  readonly sandboxMode: "read-only" | "workspace-write" | "danger-full-access";
  readonly worktreePath: string | null;
  readonly status: MissionStatus;
  readonly eventStreamId: string;
  readonly reviewBundleId: string | null;
  readonly memoryLinkIds: readonly string[];
  /**
   * ISO timestamp of the most recent SDK turn boundary (model emitted
   * `end_turn` or the user sent a new follow-up). `null` until the first
   * turn completes. Drives "X ago" rendering in the mission row + ordering
   * in the renderer's mission list.
   */
  readonly lastTurnAt: string | null;
  // Fleet-run grouping (undefined for one-off missions).
  readonly fleetRunId?: string;
  readonly laneId?: string;
  readonly waveIndex?: number;
}

export type AndromedaEventKind =
  | "scan"
  | "selection"
  | "layout"
  | "growth"
  | "spawn"
  | "telemetry"
  | "file-touch"
  | "blocker"
  | "collision"
  | "usage"
  | "review"
  | "memory"
  | "compaction";

export interface AndromedaEvent<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  readonly id: string;
  readonly kind: AndromedaEventKind;
  readonly occurredAt: string;
  readonly projectId: string | null;
  readonly missionId: string | null;
  readonly workerId: string | null;
  readonly correlation?: TelemetryCorrelation;
  readonly payload: TPayload;
}

export interface MissionAuditActor {
  readonly kind: "worker" | "user" | "system";
  readonly id: string | null;
}

export interface MissionAuditEntry<TPayload extends Record<string, unknown> = Record<string, unknown>>
  extends AndromedaEvent<TPayload> {
  readonly actor: MissionAuditActor;
  readonly actionKind: string;
}

export interface ContextPolicy {
  readonly id: string;
  readonly compactionTrigger: "manual" | "token-budget" | "mission-transition";
  readonly promptTemplateId: string;
  readonly tokenBudget: number;
  readonly memoryRetrievalRules: readonly string[];
  readonly excludedPaths: readonly string[];
  readonly missionOverrideIds: readonly string[];
}

export interface RuntimeCapabilities {
  readonly supportsStreaming: boolean;
  readonly supportsWorktrees: boolean;
  readonly supportsArtifactCollection: boolean;
  readonly supportsCostEstimation: boolean;
}

export interface RuntimeAdapter {
  readonly id: WorkerRuntime;
  detect(): Promise<RuntimeCapabilities | null>;
  spawn(mission: Mission): Promise<WorkerUnit>;
  stop(workerId: string): Promise<void>;
  streamEvents(workerId: string): AsyncIterable<AndromedaEvent>;
  sendPrompt(workerId: string, prompt: string): Promise<void>;
  collectArtifacts(missionId: string): Promise<readonly string[]>;
  estimateCost(mission: Mission): Promise<number | null>;
  describeCapabilities(): RuntimeCapabilities;
}

export interface SafetyPolicy {
  readonly id: string;
  readonly allowedPaths: readonly string[];
  readonly deniedCommands: readonly string[];
  readonly approvalThresholds: readonly string[];
  readonly networkPolicy: "offline" | "local-only" | "approved" | "open";
  readonly sandboxMode: Mission["sandboxMode"];
  readonly destructiveActionRules: readonly string[];
}

export interface DesignToken {
  readonly path: string;
  readonly kind: "color" | "dimension" | "duration" | "typography" | "opacity";
  readonly value: string;
  readonly role: "base-60" | "support-30" | "signal-10" | "system";
  readonly description: string;
}

export interface MaterialRecipe {
  readonly id: string;
  readonly baseColorToken: string;
  readonly emissiveColorToken: string | null;
  readonly metalness: number;
  readonly roughness: number;
  readonly opacity: number;
  readonly glowIntensity: number;
  readonly shaderUniformTokens: Readonly<Record<string, string>>;
}

export interface RendererDiagnostics {
  readonly framesPerSecond: number;
  readonly lastFrameMs: number;
  readonly averageFrameMs: number;
  readonly frameCount: number;
  readonly drawCalls: number;
  readonly triangleCount: number;
  readonly devicePixelRatio: number;
  readonly starCount: number;
  readonly activeShipCount: number;
  readonly geometryCount: number;
  readonly textureCount: number;
  readonly materialCount: number;
  readonly shaderProgramCount: number;
  readonly geometryMemoryBytes: number;
  readonly textureMemoryBytes: number;
  readonly selectedObjectId: string | null;
  readonly sampledAt: string;
}

export interface LayoutSeed {
  readonly seedHash: string;
  readonly version: number;
}

// ---------------------------------------------------------------------------
// Enterprise execution model
// ---------------------------------------------------------------------------

export type ExecutionRunKind = "single" | "fleet";

export type ExecutionRunStatus =
  | "draft"
  | "running"
  | "awaiting"
  | "blocked"
  | "succeeded"
  | "failed"
  | "aborted"
  | "cancelled";

export type ExecutionNodeKind = "mission" | "fleet-lane";

export type ExecutionNodeStatus =
  | "draft"
  | "planned"
  | "running"
  | "awaiting"
  | "reviewing"
  | "blocked"
  | "succeeded"
  | "failed"
  | "aborted"
  | "cancelled";

export interface ExecutionRunTopology {
  readonly kind: ExecutionRunKind;
  readonly rootNodeIds: readonly string[];
  readonly waves: readonly ExecutionWave[];
}

export interface ExecutionWave {
  readonly index: number;
  readonly nodeIds: readonly string[];
  readonly dependsOnWaveIndexes: readonly number[];
}

export interface ExecutionRun {
  readonly id: string;
  readonly kind: ExecutionRunKind;
  readonly status: ExecutionRunStatus;
  readonly title: string;
  readonly target: FleetTarget;
  readonly topology: ExecutionRunTopology;
  readonly legacyMissionId?: string;
  readonly legacyFleetRunId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly finishedAt?: string;
}

export interface ExecutionRunNode {
  readonly id: string;
  readonly executionRunId: string;
  readonly kind: ExecutionNodeKind;
  readonly status: ExecutionNodeStatus;
  readonly targetStarId: string;
  readonly prompt: string;
  readonly runtime: WorkerRuntime;
  readonly role: WorkerRole;
  readonly modelSelection: ModelSelection;
  readonly sandboxMode: Mission["sandboxMode"];
  readonly worktreePath: string | null;
  readonly waveIndex: number | null;
  readonly laneId: string | null;
  readonly dependsOnNodeIds: readonly string[];
  readonly legacyMissionId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly finishedAt?: string;
}

export interface ExecutionRunCreateInput {
  readonly kind: ExecutionRunKind;
  readonly title: string;
  readonly target: FleetTarget;
  readonly topology: ExecutionRunTopology;
  readonly legacyMissionId?: string;
  readonly legacyFleetRunId?: string;
}

export interface ExecutionRunNodeCreateInput {
  readonly executionRunId: string;
  readonly kind: ExecutionNodeKind;
  readonly targetStarId: string;
  readonly prompt: string;
  readonly runtime: WorkerRuntime;
  readonly role: WorkerRole;
  readonly modelSelection?: ModelSelection;
  readonly sandboxMode: Mission["sandboxMode"];
  readonly worktreePath: string | null;
  readonly waveIndex: number | null;
  readonly laneId: string | null;
  readonly dependsOnNodeIds: readonly string[];
  readonly legacyMissionId?: string;
}

export type ProjectActivitySignal = "idle" | "active" | "attention" | "blocked";

export interface ProjectModelActivity {
  readonly provider: ModelProvider;
  readonly modelId: string;
  readonly displayName: string;
  readonly activeNodeCount: number;
  readonly totalNodeCount: number;
}

export interface ProjectActivitySummary {
  readonly projectId: string;
  readonly activeRunCount: number;
  readonly totalRunCount: number;
  readonly activeNodeCount: number;
  readonly totalNodeCount: number;
  readonly blockedNodeCount: number;
  readonly awaitingNodeCount: number;
  readonly reviewingNodeCount: number;
  readonly terminalNodeCount: number;
  readonly modelBreakdown: readonly ProjectModelActivity[];
  readonly signal: ProjectActivitySignal;
  readonly updatedAt: string;
}

export interface ProjectExecutionRunActivity {
  readonly run: ExecutionRun;
  readonly nodes: readonly ExecutionRunNode[];
}

export interface ProjectExecutionActivity {
  readonly projectId: string;
  readonly summary: ProjectActivitySummary;
  readonly liveSessionNodeIds: readonly string[];
  readonly runs: readonly ProjectExecutionRunActivity[];
}

export interface TelemetryCorrelation {
  readonly traceId: string;
  readonly executionRunId?: string;
  readonly executionNodeId?: string;
  readonly sourceEventId?: string;
  readonly parentEventId?: string;
  readonly fleetRunId?: string;
  readonly laneId?: string;
  readonly waveIndex?: number;
  readonly actionKind?: string;
}

// ---------------------------------------------------------------------------
// Fleet runtime (multi-mission orchestration from one fleet-spec)
// ---------------------------------------------------------------------------

export type FleetRunStatus = "pending" | "running" | "blocked" | "succeeded" | "failed" | "aborted";

export interface FleetWaveState {
  readonly index: number;
  readonly laneIds: readonly string[];
  readonly missionIds: readonly string[];
  readonly merged: boolean;
}

export interface FleetRun {
  readonly id: string;
  readonly specPath: string;
  readonly integrationBranch: string;
  readonly baseSha: string;
  readonly status: FleetRunStatus;
  readonly waves: readonly FleetWaveState[];
  readonly missionIds: readonly string[];
  readonly target?: FleetTarget;
  readonly createdAt: string;
  readonly finishedAt?: string;
}

export type FleetTarget =
  | { readonly kind: "home" }
  | { readonly kind: "project"; readonly starId: string }
  | { readonly kind: "newProject"; readonly name: string; readonly repoLocation: string };

export interface FleetRunCreateInput {
  readonly specPath: string;
  readonly integrationBranch: string;
  readonly baseSha: string;
  readonly waves: readonly FleetWaveState[];
  readonly target: FleetTarget;
}
