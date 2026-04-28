import type {
  GalaxyPosition,
  MaterialRecipe,
  ProjectStar,
  WorkerRuntime
} from "@andromeda/shared/domain/types";
import { getMaterialRecipe } from "@andromeda/shared/design/material-recipes";
import {
  getColorDesignToken,
  type DesignTokenPath
} from "@andromeda/shared/design/tokens";

import type { GalaxyObjectDescriptor } from "./objectRegistry";

export type GalaxyVisualObjectKind =
  | "project-planet"
  | "home-anchor"
  | "active-agent-ship"
  | "mission-trail"
  | "selection-halo"
  | "skybox";

export interface TokenMaterialReference {
  readonly baseColorToken: DesignTokenPath;
  readonly emissiveColorToken?: DesignTokenPath;
  readonly opacity: number;
}

export interface ProjectPlanetVisualState {
  readonly projectId: string;
  readonly position: GalaxyPosition;
  readonly radius: number;
  readonly material: MaterialRecipe;
}

export interface HomeAnchorVisualState {
  readonly position: GalaxyPosition;
  readonly coreMaterial: TokenMaterialReference;
  readonly haloMaterial: TokenMaterialReference;
}

export interface ActiveAgentShipVisualState {
  readonly missionId: string;
  readonly targetStarId: string;
  readonly runtime: WorkerRuntime;
  readonly material: TokenMaterialReference;
  readonly fleetRunId?: string;
}

export interface MissionTrailVisualState {
  readonly missionId: string;
  readonly material: TokenMaterialReference;
}

export interface SelectionHaloVisualState {
  readonly starId: string;
  readonly shellMaterial: TokenMaterialReference;
  readonly ringMaterial: TokenMaterialReference;
}

export interface SkyboxVisualState {
  readonly material: TokenMaterialReference;
}

export type ProjectPlanetVisualDescriptor = GalaxyObjectDescriptor<
  "project-planet",
  ProjectPlanetVisualState
>;
export type HomeAnchorVisualDescriptor = GalaxyObjectDescriptor<
  "home-anchor",
  HomeAnchorVisualState
>;
export type ActiveAgentShipVisualDescriptor = GalaxyObjectDescriptor<
  "active-agent-ship",
  ActiveAgentShipVisualState
>;
export type MissionTrailVisualDescriptor = GalaxyObjectDescriptor<
  "mission-trail",
  MissionTrailVisualState
>;
export type SelectionHaloVisualDescriptor = GalaxyObjectDescriptor<
  "selection-halo",
  SelectionHaloVisualState
>;
export type SkyboxVisualDescriptor = GalaxyObjectDescriptor<
  "skybox",
  SkyboxVisualState
>;

export type GalaxyVisualObjectDescriptor =
  | ProjectPlanetVisualDescriptor
  | HomeAnchorVisualDescriptor
  | ActiveAgentShipVisualDescriptor
  | MissionTrailVisualDescriptor
  | SelectionHaloVisualDescriptor
  | SkyboxVisualDescriptor;

export function buildProjectPlanetDescriptor(star: ProjectStar): ProjectPlanetVisualDescriptor {
  const material =
    star.catalogEntry.lifecycle === "dormant"
      ? getMaterialRecipe("dormantProjectStar")
      : getMaterialRecipe("selectedProjectStar");
  assertMaterialRecipeUsesColorTokens(material);
  return {
    id: `project-planet:${star.catalogEntry.id}`,
    kind: "project-planet",
    state: {
      projectId: star.catalogEntry.id,
      position: star.position,
      radius: star.radius,
      material
    }
  };
}

export function buildHomeAnchorDescriptor(): HomeAnchorVisualDescriptor {
  return {
    id: "home-anchor:andromeda",
    kind: "home-anchor",
    state: {
      position: { x: 0, y: 0, z: 0 },
      coreMaterial: tokenMaterial("galaxyRealms.agentHomeCore", 1),
      haloMaterial: tokenMaterial("galaxyRealms.agentHomeHalo", 0.34)
    }
  };
}

export function buildActiveAgentShipDescriptor(input: {
  readonly missionId: string;
  readonly targetStarId: string;
  readonly runtime: WorkerRuntime;
  readonly fleetRunId?: string;
}): ActiveAgentShipVisualDescriptor {
  return {
    id: `active-agent-ship:${input.missionId}`,
    kind: "active-agent-ship",
    state: {
      missionId: input.missionId,
      targetStarId: input.targetStarId,
      runtime: input.runtime,
      material: tokenMaterial(runtimeIdentityTokenPath(input.runtime), 0.92),
      ...(input.fleetRunId !== undefined ? { fleetRunId: input.fleetRunId } : {})
    }
  };
}

export function buildMissionTrailDescriptor(input: {
  readonly missionId: string;
  readonly runtime: WorkerRuntime;
}): MissionTrailVisualDescriptor {
  return {
    id: `mission-trail:${input.missionId}`,
    kind: "mission-trail",
    state: {
      missionId: input.missionId,
      material: tokenMaterial(runtimeIdentityTokenPath(input.runtime), 0.7)
    }
  };
}

export function buildSelectionHaloDescriptor(starId: string): SelectionHaloVisualDescriptor {
  return {
    id: `selection-halo:${starId}`,
    kind: "selection-halo",
    state: {
      starId,
      shellMaterial: tokenMaterial("mechanicalWorlds.selectedProjectAtmosphere", 0.32),
      ringMaterial: tokenMaterial("missionRoutes.activePath", 0.55)
    }
  };
}

export function buildSkyboxDescriptor(): SkyboxVisualDescriptor {
  return {
    id: "skybox:backdrop",
    kind: "skybox",
    state: {
      material: tokenMaterial("galaxyRealms.skyboxVoid", 1)
    }
  };
}

export function runtimeIdentityTokenPath(runtime: WorkerRuntime): DesignTokenPath {
  switch (runtime) {
    case "andromeda-agent":
      return "runtimeIdentity.andromedaAgent";
  }
}

export function assertTokenMaterialReference(reference: TokenMaterialReference): void {
  getColorDesignToken(reference.baseColorToken);
  if (reference.emissiveColorToken !== undefined) {
    getColorDesignToken(reference.emissiveColorToken);
  }
}

function tokenMaterial(
  baseColorToken: DesignTokenPath,
  opacity: number,
  emissiveColorToken?: DesignTokenPath
): TokenMaterialReference {
  const reference: TokenMaterialReference = {
    baseColorToken,
    opacity,
    ...(emissiveColorToken !== undefined ? { emissiveColorToken } : {})
  };
  assertTokenMaterialReference(reference);
  return reference;
}

function assertMaterialRecipeUsesColorTokens(recipe: MaterialRecipe): void {
  getColorDesignToken(recipe.baseColorToken);
  if (recipe.emissiveColorToken !== null) {
    getColorDesignToken(recipe.emissiveColorToken);
  }
  for (const tokenPath of Object.values(recipe.shaderUniformTokens)) {
    getColorDesignToken(tokenPath);
  }
}
