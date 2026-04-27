import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { SettingsRepository } from "@andromeda/shared/db/repository";
import type { SafetyPolicy } from "@andromeda/shared/domain/types";

// ---------------------------------------------------------------------------
// Public interface
// ---------------------------------------------------------------------------

/**
 * Source of `SafetyPolicy` instances, keyed per-project with a default
 * fallback. Implementations may load from settings, JSON files on disk, a
 * built-in baseline, or any composition thereof.
 *
 * Contract notes:
 * - `loadDefault()` MUST return a working policy or throw. The composite
 *   source is the only call site that catches and falls through.
 * - `loadForProject(projectId)` SHOULD return the default when no per-project
 *   override exists, and MUST NOT throw for routine "no override" misses —
 *   only throw when the entire source is unavailable (e.g. missing file).
 */
export interface SafetyPolicySource {
  loadDefault(): SafetyPolicy;
  loadForProject(projectId: string): SafetyPolicy;
}

// ---------------------------------------------------------------------------
// Built-in default
// ---------------------------------------------------------------------------

/**
 * Built-in baseline policy. Resolved at module load using `os.homedir()` so
 * `~` aliases turn into real absolute paths the gate can compare against.
 *
 * The `<appData>` root is intentionally NOT included here because it is
 * platform/installation specific; callers that want it added should layer a
 * settings-backed or JSON file source on top.
 */
function buildBuiltInDefault(): SafetyPolicy {
  const home = os.homedir();
  return {
    id: "built-in-default",
    allowedPaths: [
      home,
      path.join(home, "projects"),
      path.join(home, "Documents")
    ],
    deniedCommands: [
      "rm -rf /",
      "rm -rf ~",
      "regex:^sudo\\s",
      "regex:^shutdown",
      "regex:^reboot",
      "regex:^mkfs",
      "regex:^dd\\s.*of=/dev/"
    ],
    approvalThresholds: [
      "destructive-write",
      "network-egress-public",
      "credential-access",
      "cross-project-write"
    ],
    networkPolicy: "local-only",
    sandboxMode: "workspace-write",
    destructiveActionRules: [
      "confirm-before-rm-recursive",
      "confirm-before-git-reset-hard"
    ]
  };
}

export const BUILT_IN_DEFAULT_SAFETY_POLICY: SafetyPolicy = buildBuiltInDefault();

// ---------------------------------------------------------------------------
// JSON file source
// ---------------------------------------------------------------------------

/**
 * Shape of the on-disk `<appData>/agent-home/safety-policies.json` file.
 *
 * The `default` block is required and fully-specified; per-project overrides
 * are partial and merged on top of `default` at lookup time.
 */
export interface SafetyPoliciesFileShape {
  readonly default: SafetyPolicy;
  readonly perProject?: Readonly<Record<string, Partial<SafetyPolicy>>>;
}

export interface JsonFileSafetyPolicySourceDependencies {
  readonly filePath: string;
  /** Override file reader for tests. */
  readonly readFile?: (target: string) => string;
}

/**
 * Reads safety policies from a single JSON file. Read is performed lazily on
 * each `loadDefault()` / `loadForProject()` call so a user-edited file takes
 * effect immediately without an app restart. Sync IO is acceptable here
 * because policy lookups happen on the IPC hot path and the file is small.
 */
export class JsonFileSafetyPolicySource implements SafetyPolicySource {
  private readonly filePath: string;
  private readonly readFile: (target: string) => string;

  public constructor(dependencies: JsonFileSafetyPolicySourceDependencies) {
    this.filePath = dependencies.filePath;
    this.readFile =
      dependencies.readFile ?? ((target) => readFileSync(target, { encoding: "utf8" }));
  }

  public loadDefault(): SafetyPolicy {
    const file = this.readAndValidate();
    return file.default;
  }

  public loadForProject(projectId: string): SafetyPolicy {
    const file = this.readAndValidate();
    const override = file.perProject?.[projectId];
    if (override === undefined) {
      return file.default;
    }
    return mergePolicy(file.default, override);
  }

  private readAndValidate(): SafetyPoliciesFileShape {
    let raw: string;
    try {
      raw = this.readFile(this.filePath);
    } catch (error) {
      // Don't log here — missing file is a normal "fall through to settings"
      // signal and would be noisy. The composite source decides whether the
      // miss is fatal.
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      console.error(
        `safetyPolicySource: failed to parse ${this.filePath} as JSON`,
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      throw error;
    }
    return assertSafetyPoliciesFile(parsed, this.filePath);
  }
}

function assertSafetyPoliciesFile(
  parsed: unknown,
  filePath: string
): SafetyPoliciesFileShape {
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(
      `safetyPolicySource: ${filePath} root must be an object, got ${typeof parsed}`
    );
  }
  const root = parsed as Record<string, unknown>;
  const defaultPolicy = root["default"];
  if (typeof defaultPolicy !== "object" || defaultPolicy === null) {
    throw new Error(
      `safetyPolicySource: ${filePath} is missing a required "default" policy object`
    );
  }
  assertSafetyPolicy(defaultPolicy, `${filePath}#default`);
  const perProjectRaw = root["perProject"];
  if (perProjectRaw !== undefined) {
    if (typeof perProjectRaw !== "object" || perProjectRaw === null) {
      throw new Error(
        `safetyPolicySource: ${filePath} "perProject" must be an object`
      );
    }
    const perProject = perProjectRaw as Record<string, unknown>;
    for (const [projectId, partial] of Object.entries(perProject)) {
      if (typeof partial !== "object" || partial === null) {
        throw new Error(
          `safetyPolicySource: ${filePath} perProject["${projectId}"] must be an object`
        );
      }
      assertPartialSafetyPolicy(partial as Record<string, unknown>, `${filePath}#perProject.${projectId}`);
    }
  }
  return parsed as SafetyPoliciesFileShape;
}

function assertSafetyPolicy(value: unknown, contextLabel: string): asserts value is SafetyPolicy {
  if (typeof value !== "object" || value === null) {
    throw new Error(`safetyPolicySource: ${contextLabel} must be an object`);
  }
  const policy = value as Record<string, unknown>;
  const requiredStringFields = ["id", "networkPolicy", "sandboxMode"] as const;
  for (const field of requiredStringFields) {
    if (typeof policy[field] !== "string") {
      throw new Error(
        `safetyPolicySource: ${contextLabel} is missing required string field "${field}"`
      );
    }
  }
  const requiredArrayFields = [
    "allowedPaths",
    "deniedCommands",
    "approvalThresholds",
    "destructiveActionRules"
  ] as const;
  for (const field of requiredArrayFields) {
    const fieldValue = policy[field];
    if (!Array.isArray(fieldValue)) {
      throw new Error(
        `safetyPolicySource: ${contextLabel} is missing required array field "${field}"`
      );
    }
    for (const item of fieldValue) {
      if (typeof item !== "string") {
        throw new Error(
          `safetyPolicySource: ${contextLabel}.${field} entries must be strings`
        );
      }
    }
  }
}

function assertPartialSafetyPolicy(
  policy: Record<string, unknown>,
  contextLabel: string
): void {
  const stringFields = ["id", "networkPolicy", "sandboxMode"] as const;
  for (const field of stringFields) {
    const v = policy[field];
    if (v !== undefined && typeof v !== "string") {
      throw new Error(
        `safetyPolicySource: ${contextLabel}.${field} must be a string when present`
      );
    }
  }
  const arrayFields = [
    "allowedPaths",
    "deniedCommands",
    "approvalThresholds",
    "destructiveActionRules"
  ] as const;
  for (const field of arrayFields) {
    const v = policy[field];
    if (v === undefined) {
      continue;
    }
    if (!Array.isArray(v)) {
      throw new Error(
        `safetyPolicySource: ${contextLabel}.${field} must be an array when present`
      );
    }
    for (const item of v) {
      if (typeof item !== "string") {
        throw new Error(
          `safetyPolicySource: ${contextLabel}.${field} entries must be strings`
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Settings-backed source
// ---------------------------------------------------------------------------

export interface SettingsBackedSafetyPolicySourceDependencies {
  readonly settings: SettingsRepository;
}

export const SETTINGS_DEFAULT_POLICY_KEY = "safety.defaultPolicy";
export const SETTINGS_PER_PROJECT_PREFIX = "safety.perProject.";

/**
 * Reads safety policies from the SettingsRepository. Reads are intentionally
 * synchronous-from-the-caller's-perspective via a memoised cache because the
 * `SafetyPolicySource` interface is sync, but the underlying repository is
 * async. The cache is primed on construction (best effort) and then refreshed
 * on every successful settings write that the host wires.
 *
 * For Round 5 we keep this simple: the cache is filled lazily on each call
 * via a fire-and-forget warm; if it's empty we fall back to the built-in
 * default. Future rounds can add live invalidation hooks.
 */
export class SettingsBackedSafetyPolicySource implements SafetyPolicySource {
  private readonly settings: SettingsRepository;
  private cachedDefault: SafetyPolicy | null = null;
  private readonly cachedPerProject = new Map<string, SafetyPolicy | null>();

  public constructor(dependencies: SettingsBackedSafetyPolicySourceDependencies) {
    this.settings = dependencies.settings;
    void this.warmDefault();
  }

  public loadDefault(): SafetyPolicy {
    const cached = this.cachedDefault;
    void this.warmDefault();
    return cached ?? BUILT_IN_DEFAULT_SAFETY_POLICY;
  }

  public loadForProject(projectId: string): SafetyPolicy {
    const cachedDefault = this.cachedDefault ?? BUILT_IN_DEFAULT_SAFETY_POLICY;
    const cachedOverride = this.cachedPerProject.get(projectId);
    void this.warmDefault();
    void this.warmPerProject(projectId);

    if (cachedOverride === undefined || cachedOverride === null) {
      return cachedDefault;
    }
    return mergePolicy(cachedDefault, cachedOverride);
  }

  /**
   * Force a refresh of the in-memory cache. Tests rely on this to avoid the
   * fire-and-forget timing window of the lazy warmers.
   */
  public async refresh(): Promise<void> {
    await this.warmDefault();
  }

  /**
   * Force a refresh of a specific project's override cache. Used by tests
   * and any future settings-write hooks the host wires up.
   */
  public async refreshForProject(projectId: string): Promise<void> {
    await this.warmPerProject(projectId);
  }

  private async warmDefault(): Promise<void> {
    try {
      const stored = await this.settings.get<SafetyPolicy>(SETTINGS_DEFAULT_POLICY_KEY);
      if (stored !== null) {
        this.cachedDefault = stored;
      }
    } catch (error) {
      console.error(
        `safetyPolicySource: failed to read settings key "${SETTINGS_DEFAULT_POLICY_KEY}"`,
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
    }
  }

  private async warmPerProject(projectId: string): Promise<void> {
    const key = `${SETTINGS_PER_PROJECT_PREFIX}${projectId}`;
    try {
      const stored = await this.settings.get<Partial<SafetyPolicy>>(key);
      this.cachedPerProject.set(projectId, stored !== null ? mergePolicy(BUILT_IN_DEFAULT_SAFETY_POLICY, stored) : null);
    } catch (error) {
      console.error(`safetyPolicySource: failed to read settings key "${key}"`, error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Composite source
// ---------------------------------------------------------------------------

/**
 * Tries each underlying source in order and returns the first that succeeds.
 * If every source throws, falls back to `BUILT_IN_DEFAULT_SAFETY_POLICY` so
 * callers never observe a thrown exception out of `loadForProject`.
 */
export class CompositeSafetyPolicySource implements SafetyPolicySource {
  private readonly sources: readonly SafetyPolicySource[];

  public constructor(sources: readonly SafetyPolicySource[]) {
    this.sources = sources;
  }

  public loadDefault(): SafetyPolicy {
    for (const source of this.sources) {
      try {
        return source.loadDefault();
      } catch (error) {
        this.logFallthrough("loadDefault", error);
      }
    }
    return BUILT_IN_DEFAULT_SAFETY_POLICY;
  }

  public loadForProject(projectId: string): SafetyPolicy {
    for (const source of this.sources) {
      try {
        return source.loadForProject(projectId);
      } catch (error) {
        this.logFallthrough(`loadForProject(${projectId})`, error);
      }
    }
    return BUILT_IN_DEFAULT_SAFETY_POLICY;
  }

  private logFallthrough(label: string, error: unknown): void {
    // Missing JSON file is the dominant case here and is normal — log at
    // debug-ish level (still console.error per project conventions, but with
    // an explicit "falling through" prefix so it reads as informational).
    const message = error instanceof Error ? error.message : String(error);
    console.error(`safetyPolicySource: ${label} falling through: ${message}`);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mergePolicy(
  base: SafetyPolicy,
  override: Partial<SafetyPolicy>
): SafetyPolicy {
  return {
    id: override.id ?? base.id,
    allowedPaths: override.allowedPaths ?? base.allowedPaths,
    deniedCommands: override.deniedCommands ?? base.deniedCommands,
    approvalThresholds: override.approvalThresholds ?? base.approvalThresholds,
    networkPolicy: override.networkPolicy ?? base.networkPolicy,
    sandboxMode: override.sandboxMode ?? base.sandboxMode,
    destructiveActionRules: override.destructiveActionRules ?? base.destructiveActionRules
  };
}

// ---------------------------------------------------------------------------
// Factories
// ---------------------------------------------------------------------------

export function createBuiltInDefaultSafetyPolicy(): SafetyPolicy {
  return BUILT_IN_DEFAULT_SAFETY_POLICY;
}

export function createJsonFileSafetyPolicySource(
  dependencies: JsonFileSafetyPolicySourceDependencies
): SafetyPolicySource {
  return new JsonFileSafetyPolicySource(dependencies);
}

export function createSettingsBackedSafetyPolicySource(
  dependencies: SettingsBackedSafetyPolicySourceDependencies
): SafetyPolicySource {
  return new SettingsBackedSafetyPolicySource(dependencies);
}

export function createCompositeSafetyPolicySource(
  sources: readonly SafetyPolicySource[]
): SafetyPolicySource {
  return new CompositeSafetyPolicySource(sources);
}

/**
 * Default file path for the user-editable JSON config. Joins the supplied
 * `<appData>` root with `agent-home/safety-policies.json`.
 */
export function defaultSafetyPoliciesFilePath(appDataRoot: string): string {
  return path.join(appDataRoot, "agent-home", "safety-policies.json");
}
