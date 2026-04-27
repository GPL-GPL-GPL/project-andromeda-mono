/**
 * Review domain types shared between the main process review services and
 * the renderer review UI. Imported via `@andromeda/shared/review/types` only.
 */

/**
 * Coarse lifecycle for a `ReviewBundle`. Controlled by `validReviewTransitions`
 * declared in `@main/review/reviewBundleStore`.
 *
 * - `draft`: bundle is being assembled while a mission is mid-run.
 * - `ready`: bundle is fully assembled and awaiting reviewer attention.
 * - `needs-work`: reviewer has flagged blockers; expected to return to `draft` after rework.
 * - `merge-ready`: reviewer-approved and gated for merge into the project worktree.
 * - `blocked`: external blocker (failed tests, collision, policy denial) prevents progress.
 */
export type ReviewState = "draft" | "ready" | "needs-work" | "merge-ready" | "blocked";

/**
 * Status of a single file inside a review bundle's diff summary.
 */
export type ReviewFileStatus = "added" | "modified" | "deleted";

export interface ReviewDiffSummary {
  readonly filesAdded: number;
  readonly filesChanged: number;
  readonly filesDeleted: number;
  readonly linesAddedTotal: number;
  readonly linesRemovedTotal: number;
}

export interface ReviewChangedFile {
  readonly path: string;
  readonly status: ReviewFileStatus;
  readonly linesAdded: number;
  readonly linesRemoved: number;
}

/**
 * Reference to an entry in a mission audit log so the review UI can replay
 * the worker's narrative without duplicating the underlying event payload.
 */
export interface ReviewLogReference {
  readonly workerId: string;
  readonly ref: string;
}

/**
 * Aggregated artifacts for a mission's review surface. The renderer reads this
 * shape directly; the main-process `ReviewBundleStore` is responsible for
 * constructing it from the worktree, audit log, and runtime adapter outputs.
 */
export interface ReviewBundle {
  readonly id: string;
  readonly missionId: string;
  readonly state: ReviewState;
  readonly diffSummary: ReviewDiffSummary;
  readonly changedFiles: readonly ReviewChangedFile[];
  readonly logs: readonly ReviewLogReference[];
  readonly artifactPaths: readonly string[];
  readonly screenshotPaths: readonly string[];
  readonly testOutputRef: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Reviewer verdict on a side-by-side comparison of two bundles. Starts as
 * `null` until a reviewer commits a decision.
 */
export type ReviewComparisonVerdict =
  | "a-preferred"
  | "b-preferred"
  | "merge-both"
  | "neither";

export interface ReviewComparison {
  readonly bundleAId: string;
  readonly bundleAState: ReviewState;
  readonly bundleBId: string;
  readonly bundleBState: ReviewState;
  readonly divergentFiles: readonly string[];
  readonly commonFiles: readonly string[];
  readonly verdict: ReviewComparisonVerdict | null;
}
