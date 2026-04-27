import type { LevelOfDetailState, ProjectStar } from "@andromeda/shared/domain/types";

export interface InstanceBudget {
  readonly maxInstances: Readonly<Record<LevelOfDetailState, number>>;
  readonly maxParticles: number;
  readonly maxLights: number;
}

export const defaultInstanceBudget: InstanceBudget = {
  maxInstances: {
    "catalog-only": 0,
    distant: 4096,
    standard: 1024,
    inspection: 64
  },
  maxParticles: 8192,
  maxLights: 32
};

export interface LevelOfDetailClassificationInput {
  readonly star: ProjectStar;
  readonly cameraDistance: number;
  readonly viewportCoverage: number;
}

export interface LevelOfDetailClassification {
  readonly starId: string;
  readonly tier: LevelOfDetailState;
  readonly recommendedInstanceCount: number;
}

const INSPECTION_DISTANCE_THRESHOLD = 80;
const STANDARD_DISTANCE_THRESHOLD = 320;
const DISTANT_DISTANCE_THRESHOLD = 1600;

const INSPECTION_COVERAGE_THRESHOLD = 0.18;
const STANDARD_COVERAGE_THRESHOLD = 0.04;
const DISTANT_COVERAGE_THRESHOLD = 0.0025;

const RECOMMENDED_INSTANCES_PER_TIER: Readonly<Record<LevelOfDetailState, number>> = {
  "catalog-only": 0,
  distant: 8,
  standard: 32,
  inspection: 128
};

function classifyByDistanceAndCoverage(
  cameraDistance: number,
  viewportCoverage: number
): LevelOfDetailState {
  const safeDistance = Number.isFinite(cameraDistance) && cameraDistance >= 0 ? cameraDistance : Number.POSITIVE_INFINITY;
  const safeCoverage = Number.isFinite(viewportCoverage) && viewportCoverage >= 0 ? viewportCoverage : 0;

  if (safeDistance <= INSPECTION_DISTANCE_THRESHOLD || safeCoverage >= INSPECTION_COVERAGE_THRESHOLD) {
    return "inspection";
  }
  if (safeDistance <= STANDARD_DISTANCE_THRESHOLD || safeCoverage >= STANDARD_COVERAGE_THRESHOLD) {
    return "standard";
  }
  if (safeDistance <= DISTANT_DISTANCE_THRESHOLD || safeCoverage >= DISTANT_COVERAGE_THRESHOLD) {
    return "distant";
  }
  return "catalog-only";
}

function tierRank(tier: LevelOfDetailState): number {
  switch (tier) {
    case "inspection":
      return 3;
    case "standard":
      return 2;
    case "distant":
      return 1;
    case "catalog-only":
      return 0;
  }
}

export interface LevelOfDetailController {
  classify(input: LevelOfDetailClassificationInput): LevelOfDetailClassification;
  enforceBudget(
    classifications: readonly LevelOfDetailClassification[],
    budget: InstanceBudget
  ): readonly LevelOfDetailClassification[];
}

export class DefaultLevelOfDetailController implements LevelOfDetailController {
  public classify(input: LevelOfDetailClassificationInput): LevelOfDetailClassification {
    const inferredTier = classifyByDistanceAndCoverage(input.cameraDistance, input.viewportCoverage);
    // Honor lifecycle-driven floors: dormant catalog stars never escape catalog-only.
    const lifecycle = input.star.catalogEntry.lifecycle;
    const tier: LevelOfDetailState = lifecycle === "dormant" ? "catalog-only" : inferredTier;

    return {
      starId: input.star.catalogEntry.id,
      tier,
      recommendedInstanceCount: RECOMMENDED_INSTANCES_PER_TIER[tier]
    };
  }

  public enforceBudget(
    classifications: readonly LevelOfDetailClassification[],
    budget: InstanceBudget
  ): readonly LevelOfDetailClassification[] {
    // Sort by tier rank descending so high-fidelity stars consume budget first; stable across equal ranks.
    const indexedClassifications = classifications.map((classification, originalIndex) => ({
      classification,
      originalIndex
    }));
    indexedClassifications.sort((left, right) => {
      const rankDelta = tierRank(right.classification.tier) - tierRank(left.classification.tier);
      if (rankDelta !== 0) {
        return rankDelta;
      }
      return left.originalIndex - right.originalIndex;
    });

    const remainingByTier: Record<LevelOfDetailState, number> = {
      "catalog-only": budget.maxInstances["catalog-only"],
      distant: budget.maxInstances.distant,
      standard: budget.maxInstances.standard,
      inspection: budget.maxInstances.inspection
    };

    const accepted: LevelOfDetailClassification[] = new Array<LevelOfDetailClassification>(
      classifications.length
    );

    for (const entry of indexedClassifications) {
      const tier = entry.classification.tier;
      const tierBudgetRemaining = remainingByTier[tier];
      const requested = Math.max(0, Math.floor(entry.classification.recommendedInstanceCount));
      const granted = Math.max(0, Math.min(requested, tierBudgetRemaining));
      remainingByTier[tier] = tierBudgetRemaining - granted;

      const downgraded: LevelOfDetailClassification =
        granted === 0 && tier !== "catalog-only"
          ? {
              starId: entry.classification.starId,
              tier: "catalog-only",
              recommendedInstanceCount: 0
            }
          : {
              starId: entry.classification.starId,
              tier,
              recommendedInstanceCount: granted
            };

      accepted[entry.originalIndex] = downgraded;
    }

    // Defensive: if any slot was missed (shouldn't happen since we cover every input), fall back to catalog-only.
    for (let index = 0; index < accepted.length; index += 1) {
      if (accepted[index] === undefined) {
        const source = classifications[index];
        if (source !== undefined) {
          accepted[index] = {
            starId: source.starId,
            tier: "catalog-only",
            recommendedInstanceCount: 0
          };
        }
      }
    }

    return accepted;
  }
}
