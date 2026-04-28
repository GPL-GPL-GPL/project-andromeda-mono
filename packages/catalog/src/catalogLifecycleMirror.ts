import type { SelectedStarRepository } from "@andromeda/shared/db/repository";
import type { ProjectLifecycleState } from "@andromeda/shared/domain/types";

export interface CatalogLifecycleMirrorInput {
  readonly selectedStarRepository: SelectedStarRepository;
  readonly projectId: string;
  readonly lifecycle: ProjectLifecycleState;
  readonly nowIso?: string;
}

export async function mirrorCatalogLifecycleToSelectedStars(
  input: CatalogLifecycleMirrorInput
): Promise<void> {
  const { selectedStarRepository, projectId, lifecycle } = input;
  const selectedAt = input.nowIso ?? new Date().toISOString();

  if (lifecycle === "pinned") {
    await selectedStarRepository.select(projectId, selectedAt);
    await selectedStarRepository.markDormant(projectId, false);
    await selectedStarRepository.pin(projectId);
    return;
  }

  if (lifecycle === "dormant") {
    await selectedStarRepository.markDormant(projectId, true);
    await selectedStarRepository.unpin(projectId);
    return;
  }

  await selectedStarRepository.select(projectId, selectedAt);
  await selectedStarRepository.markDormant(projectId, false);
  await selectedStarRepository.unpin(projectId);
}
