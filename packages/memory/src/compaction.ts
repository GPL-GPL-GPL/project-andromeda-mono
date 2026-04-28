import { randomUUID } from "node:crypto";

import type { ContextPolicy } from "@andromeda/shared/domain/types";
import type { CompactionSnapshot } from "@andromeda/shared/memory/types";

import type { EmbeddingProvider } from "./embeddingProvider";

export interface CompactionPromptTemplate {
  readonly id: string;
  readonly system: string;
  readonly userTemplate: string;
  readonly tokenBudget: number;
}

export const defaultCompactionPromptTemplate: CompactionPromptTemplate = {
  id: "andromeda.compaction.default.v1",
  system:
    "You are Andromeda's compaction summarizer. Preserve mission intent, " +
    "open questions, and unresolved blockers. Drop resolved scaffolding chatter.",
  userTemplate:
    "Mission: {{missionId}}\n" +
    "Policy: {{policyId}}\n" +
    "Source nodes:\n{{nodes}}\n\n" +
    "Produce a compact, faithful summary under {{tokenBudget}} tokens.",
  tokenBudget: 2048
};

export interface CompactionInput {
  readonly context: string;
  readonly policy: ContextPolicy;
  readonly provider?: EmbeddingProvider;
  /** Optional mission id stamped into the rendered prompt. */
  readonly missionId?: string;
}

/**
 * Heuristic token estimator. English text averages roughly 4 chars/token.
 * Until compaction is explicitly moved onto an SDK-backed provider, this
 * keeps memory flows deterministic and offline.
 */
export function estimateTokens(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  return Math.ceil(text.length / 4);
}

/**
 * Substitute placeholder slots in the prompt template's `userTemplate`. Used
 * by tests and external callers to preview the prompt that a future SDK-backed
 * compactor will send.
 */
export function renderCompactionPrompt(
  template: CompactionPromptTemplate,
  vars: {
    readonly missionId: string;
    readonly policyId: string;
    readonly nodes: string;
    readonly tokenBudget: number;
  }
): string {
  return template.userTemplate
    .replace("{{missionId}}", vars.missionId)
    .replace("{{policyId}}", vars.policyId)
    .replace("{{nodes}}", vars.nodes)
    .replace("{{tokenBudget}}", String(vars.tokenBudget));
}

export interface Compactor {
  compact(input: CompactionInput): Promise<CompactionSnapshot>;
}

export interface DefaultCompactorOptions {
  readonly idFactory?: () => string;
  readonly now?: () => string;
}

/**
 * Deterministic local compactor. It intentionally performs no network calls:
 * runtime work is handled by the Anthropic SDK agent path, and memory
 * compaction will move to an SDK-backed implementation only when that is a
 * first-class feature.
 */
export class DefaultCompactor implements Compactor {
  private readonly idFactory: () => string;
  private readonly now: () => string;

  public constructor(options: DefaultCompactorOptions = {}) {
    this.idFactory = options.idFactory ?? randomUUID;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  public async compact(input: CompactionInput): Promise<CompactionSnapshot> {
    const { context, policy } = input;
    const tokenBudget = policy.tokenBudget;
    const policyId = policy.id;
    const tokensBefore = estimateTokens(context);

    const summary =
      `[compacted ${tokensBefore} -> targeted ${tokenBudget} tokens via policy ${policyId}; ` +
      `local heuristic summary pending SDK-backed compaction]`;
    const summaryTokens = estimateTokens(summary);
    const exceededBudget = summaryTokens > tokenBudget;
    const outputSummary = exceededBudget
      ? `${summary} [WARN: local summary exceeded budget; tokensAfter held at tokensBefore]`
      : summary;

    return {
      id: this.idFactory(),
      policyId,
      inputNodeIds: [],
      outputSummary,
      tokensBefore,
      tokensAfter: exceededBudget ? tokensBefore : summaryTokens,
      createdAt: this.now()
    };
  }
}
