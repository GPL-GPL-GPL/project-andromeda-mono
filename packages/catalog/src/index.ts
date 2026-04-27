// Phase 1 catalog package — public surface barrel.

export {
  CATALOG_IGNORED_DIRECTORIES,
  CATALOG_IGNORED_GLOBS,
  createProjectScanner
} from "./scanner";
export type { ProjectScanner, ScannerOptions } from "./scanner";

export { createGitStateDetector } from "./gitStateDetector";
export type { GitStateDetector } from "./gitStateDetector";

export { createStackDetector } from "./stackDetector";
export type { StackDetector, StackDetectorInputs } from "./stackDetector";

export { createMetricsCounter } from "./metricsCounter";
export type {
  MetricsCounter,
  MetricsCounterOptions,
  MetricsCountOptions
} from "./metricsCounter";

export {
  createDevCommandParser,
  createLocalUrlDetector
} from "./devCommandParser";
export type { DevCommandParser, LocalUrlDetector } from "./devCommandParser";

export { createReadmeSummarizer } from "./readmeSummarizer";
export type { ReadmeSummarizer } from "./readmeSummarizer";

export {
  createCatalogRefreshService,
  createDefaultCatalogRefreshService
} from "./refreshService";
export type {
  CatalogRefreshDependencies,
  CatalogRefreshOptions,
  CatalogRefreshProgress,
  CatalogRefreshService
} from "./refreshService";

export {
  createProjectActionGate,
  createProjectActionRunner,
  PolicyProjectActionGate
} from "./projectActions";
export type {
  ElectronShellLike,
  ProjectActionGate,
  ProjectActionGateDecision,
  ProjectActionKind,
  ProjectActionRequest,
  ProjectActionResult,
  ProjectActionRunner,
  ProjectActionRunnerDependencies,
  ProjectActionStatus
} from "./projectActions";

export {
  BUILT_IN_DEFAULT_SAFETY_POLICY,
  CompositeSafetyPolicySource,
  JsonFileSafetyPolicySource,
  SETTINGS_DEFAULT_POLICY_KEY,
  SETTINGS_PER_PROJECT_PREFIX,
  SettingsBackedSafetyPolicySource,
  createBuiltInDefaultSafetyPolicy,
  createCompositeSafetyPolicySource,
  createJsonFileSafetyPolicySource,
  createSettingsBackedSafetyPolicySource,
  defaultSafetyPoliciesFilePath
} from "./safetyPolicySource";
export type {
  JsonFileSafetyPolicySourceDependencies,
  SafetyPoliciesFileShape,
  SafetyPolicySource,
  SettingsBackedSafetyPolicySourceDependencies
} from "./safetyPolicySource";

export { CatalogIpc, createDefaultCatalogSafetyPolicy } from "./catalogIpc";
export type { CatalogIpcDependencies } from "./catalogIpc";

export type { LocalAppDataPathResolverShape } from "./types/pathResolver";
