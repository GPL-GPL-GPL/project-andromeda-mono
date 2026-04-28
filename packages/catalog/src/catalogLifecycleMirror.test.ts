import { describe, expect, it } from "vitest";

import type { SelectedStarListOptions, SelectedStarRecord, SelectedStarRepository } from "@andromeda/shared/db/repository";

import { mirrorCatalogLifecycleToSelectedStars } from "./catalogLifecycleMirror";

class RecordingSelectedStarRepository implements SelectedStarRepository {
  public record: SelectedStarRecord | null = {
    projectId: "alpha",
    selectedAt: "2026-04-26T00:00:00.000Z",
    pinned: true,
    dormant: true,
    hidden: false,
    archived: false
  };

  public async select(projectId: string, selectedAt: string): Promise<void> {
    this.record = {
      projectId,
      selectedAt,
      pinned: this.record?.pinned ?? false,
      dormant: this.record?.dormant ?? false,
      hidden: this.record?.hidden ?? false,
      archived: this.record?.archived ?? false
    };
  }

  public async deselect(projectId: string): Promise<void> {
    if (this.record?.projectId === projectId) {
      this.record = null;
    }
  }

  public async pin(projectId: string): Promise<void> {
    this.setFlag(projectId, "pinned", true);
  }

  public async unpin(projectId: string): Promise<void> {
    this.setFlag(projectId, "pinned", false);
  }

  public async markDormant(projectId: string, dormant: boolean): Promise<void> {
    this.setFlag(projectId, "dormant", dormant);
  }

  public async markHidden(projectId: string, hidden: boolean): Promise<void> {
    this.setFlag(projectId, "hidden", hidden);
  }

  public async markArchived(projectId: string, archived: boolean): Promise<void> {
    this.setFlag(projectId, "archived", archived);
  }

  public async list(options?: SelectedStarListOptions): Promise<readonly SelectedStarRecord[]> {
    void options;
    return this.record === null ? [] : [this.record];
  }

  private setFlag(
    projectId: string,
    column: "pinned" | "dormant" | "hidden" | "archived",
    value: boolean
  ): void {
    const current = this.record ?? {
      projectId,
      selectedAt: "2026-04-26T00:00:00.000Z",
      pinned: false,
      dormant: false,
      hidden: false,
      archived: false
    };
    this.record = { ...current, projectId, [column]: value };
  }
}

describe("mirrorCatalogLifecycleToSelectedStars", () => {
  it("marks dormant projects dormant and clears pinned state", async () => {
    const repository = new RecordingSelectedStarRepository();
    repository.record = {
      projectId: "alpha",
      selectedAt: "2026-04-26T00:00:00.000Z",
      pinned: true,
      dormant: false,
      hidden: false,
      archived: false
    };

    await mirrorCatalogLifecycleToSelectedStars({
      selectedStarRepository: repository,
      projectId: "alpha",
      lifecycle: "dormant",
      nowIso: "2026-04-27T00:00:00.000Z"
    });

    expect(repository.record?.dormant).toBe(true);
    expect(repository.record?.pinned).toBe(false);
  });

  it("restores selected projects by clearing dormant and pinned state", async () => {
    const repository = new RecordingSelectedStarRepository();

    await mirrorCatalogLifecycleToSelectedStars({
      selectedStarRepository: repository,
      projectId: "alpha",
      lifecycle: "selected",
      nowIso: "2026-04-27T00:00:00.000Z"
    });

    expect(repository.record).toMatchObject({
      selectedAt: "2026-04-27T00:00:00.000Z",
      dormant: false,
      pinned: false
    });
  });

  it("pins projects by clearing dormant and setting pinned state", async () => {
    const repository = new RecordingSelectedStarRepository();

    await mirrorCatalogLifecycleToSelectedStars({
      selectedStarRepository: repository,
      projectId: "alpha",
      lifecycle: "pinned",
      nowIso: "2026-04-27T00:00:00.000Z"
    });

    expect(repository.record).toMatchObject({
      selectedAt: "2026-04-27T00:00:00.000Z",
      dormant: false,
      pinned: true
    });
  });
});
