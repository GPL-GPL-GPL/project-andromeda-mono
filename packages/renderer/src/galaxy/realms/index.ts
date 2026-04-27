export type RealmId = "agent-home" | "project-catalog";

export const realmIds: readonly RealmId[] = ["agent-home", "project-catalog"];

export {
  DefaultAgentHomeRealm,
  type AgentHomeCoreLayer,
  type AgentHomeHaloLayer,
  type AgentHomeMemoryMistLayer,
  type AgentHomeRealm,
  type AgentHomeRealmDescription,
  type AgentHomeRealmOptions
} from "./agentHomeRealm";

export {
  DefaultProjectStarRealm,
  type ProjectStarRealm,
  type ProjectStarRealmDescription,
  type ProjectStarRealmOptions,
  type ProjectStarRealmRenderInput
} from "./projectStarRealm";
