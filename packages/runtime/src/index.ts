// Phase 3 + Phase 4 runtime package barrel.
//
// Owns the runtime adapter contract and registry, the mission lifecycle
// (store, audit log, sandbox, safety gate, worktree manager), the route
// planner, and the bridge collaboration orchestrators (pair, adversarial,
// relay, swarm) plus the collision detector and review bundle store.

export * from "./runtime";
export * from "./missions";
export * from "./runs";
export * from "./telemetry";
export * from "./bridge";
export * from "./fleets";

export type { LocalAppDataPathResolverShape } from "./types/pathResolver";
