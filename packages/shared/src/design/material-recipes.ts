import type { MaterialRecipe } from "@andromeda/shared/domain/types";

export const materialRecipes = {
  agentHomeCore: {
    id: "agent-home-core",
    baseColorToken: "galaxyRealms.agentHomeCore",
    emissiveColorToken: "galaxyRealms.agentHomeHalo",
    metalness: 0.16,
    roughness: 0.38,
    opacity: 1,
    glowIntensity: 1.35,
    shaderUniformTokens: {
      uCoreColor: "galaxyRealms.agentHomeCore",
      uRimColor: "galaxyRealms.agentHomeHalo",
      uMistColor: "galaxyRealms.memoryGraphMist"
    }
  },
  agentHomeHalo: {
    id: "agent-home-halo",
    baseColorToken: "galaxyRealms.agentHomeHalo",
    emissiveColorToken: "galaxyRealms.agentHomeCore",
    metalness: 0,
    roughness: 0.88,
    opacity: 0.2,
    glowIntensity: 1.7,
    shaderUniformTokens: {
      uCoreColor: "galaxyRealms.agentHomeHalo",
      uRimColor: "galaxyRealms.agentHomeCore"
    }
  },
  selectedProjectStar: {
    id: "selected-project-star",
    baseColorToken: "mechanicalWorlds.selectedProjectCore",
    emissiveColorToken: "mechanicalWorlds.activeProjectRim",
    metalness: 0.38,
    roughness: 0.42,
    opacity: 1,
    glowIntensity: 1.4,
    shaderUniformTokens: {
      uCoreColor: "mechanicalWorlds.selectedProjectCore",
      uRimColor: "mechanicalWorlds.activeProjectRim",
      uRouteColor: "missionRoutes.activePath"
    }
  },
  dormantProjectStar: {
    id: "dormant-project-star",
    baseColorToken: "mechanicalWorlds.dormantProjectShell",
    emissiveColorToken: "galaxyRealms.backgroundNebula",
    metalness: 0.18,
    roughness: 0.72,
    opacity: 0.76,
    glowIntensity: 0.28,
    shaderUniformTokens: {
      uCoreColor: "mechanicalWorlds.dormantProjectShell",
      uRimColor: "galaxyRealms.projectCatalogField"
    }
  },
  infrastructureWorld: {
    id: "infrastructure-world",
    baseColorToken: "mechanicalWorlds.infrastructureWorldCore",
    emissiveColorToken: "galaxyRealms.agentHomeCore",
    metalness: 0.22,
    roughness: 0.5,
    opacity: 0.92,
    glowIntensity: 1.1,
    shaderUniformTokens: {
      uCoreColor: "mechanicalWorlds.infrastructureWorldCore",
      uMemoryColor: "galaxyRealms.memoryGraphMist"
    }
  },
  missionRoute: {
    id: "mission-route",
    baseColorToken: "missionRoutes.activePath",
    emissiveColorToken: "missionRoutes.planningPath",
    metalness: 0.08,
    roughness: 0.34,
    opacity: 0.88,
    glowIntensity: 1.8,
    shaderUniformTokens: {
      uRouteColor: "missionRoutes.activePath",
      uPlanningColor: "missionRoutes.planningPath",
      uSafetyColor: "safetyStates.approvalRequired"
    }
  }
} as const satisfies Readonly<Record<string, MaterialRecipe>>;

export type MaterialRecipeId = keyof typeof materialRecipes;

export function getMaterialRecipe(recipeId: MaterialRecipeId): MaterialRecipe {
  return materialRecipes[recipeId];
}
