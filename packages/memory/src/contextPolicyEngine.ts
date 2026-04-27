import type { ContextPolicy } from "@andromeda/shared/domain/types";
import type { MemoryNode, MemoryNodeKind } from "@andromeda/shared/memory/types";

export interface AssembledContextMessage {
  readonly role: string;
  readonly content: string;
}

export interface AssembledContext {
  readonly tokenCount: number;
  readonly messages: readonly AssembledContextMessage[];
  readonly retrievedNodeIds: readonly string[];
}

export const defaultCompactionTrigger = {
  // compact when assembled context >= 80% of budget
  tokenBudgetRatio: 0.8,
  missionTransitionEnabled: true,
  manualOverrideAllowed: true
} as const;

export interface ContextPolicyApplyInput {
  readonly policy: ContextPolicy;
  readonly candidateNodes: readonly MemoryNode[];
  readonly missionId?: string;
}

export interface ContextPolicyApplyResult {
  readonly kept: readonly MemoryNode[];
  readonly dropped: readonly MemoryNode[];
  readonly reasons: Readonly<Record<string, string>>;
}

export interface ContextPolicyEngine {
  applyPolicy(input: ContextPolicyApplyInput): Promise<ContextPolicyApplyResult>;
}

/**
 * Recognized memory node kinds for `kind:<kind>:<include|exclude>` rules.
 * Mirrors `MemoryNodeKind` from `@andromeda/shared/memory/types`. Kept as a
 * runtime set so we can validate rule strings without leaking the type into
 * runtime.
 */
const knownMemoryNodeKinds: ReadonlySet<MemoryNodeKind> = new Set([
  "mission",
  "event",
  "file-touch",
  "review",
  "summary",
  "embedding",
  "compaction-snapshot"
]);

type MemoryRetrievalRule =
  | { readonly kind: "kind"; readonly nodeKind: MemoryNodeKind; readonly mode: "include" | "exclude" };

function parseMemoryRetrievalRule(raw: string): MemoryRetrievalRule | null {
  const parts = raw.split(":");
  if (parts.length !== 3) {
    return null;
  }
  const [scope, value, mode] = parts;
  if (scope !== "kind" || !value || (mode !== "include" && mode !== "exclude")) {
    return null;
  }
  if (!knownMemoryNodeKinds.has(value as MemoryNodeKind)) {
    return null;
  }
  return { kind: "kind", nodeKind: value as MemoryNodeKind, mode };
}

/**
 * Match a payload `path` value against a glob entry. Supports:
 *   - `*`   — match any sequence of non-`/` characters within a segment
 *   - `**` — match any sequence including `/`
 *
 * No external glob dependency. Patterns are escaped, then `*`/`**` markers
 * are replaced with their regex equivalents. Trailing-slash semantics are
 * tolerant: `node_modules/**` matches `node_modules/foo`.
 */
export function matchesGlob(value: string, pattern: string): boolean {
  if (pattern.length === 0) {
    return false;
  }
  // Normalize backslashes so Windows paths work against POSIX-style globs.
  const normalizedValue = value.replace(/\\/g, "/");
  const normalizedPattern = pattern.replace(/\\/g, "/");

  // Build a regex out of the pattern. Tokens are processed left-to-right so
  // `**` is detected before single `*`.
  let regex = "^";
  let i = 0;
  while (i < normalizedPattern.length) {
    const ch = normalizedPattern[i];
    if (ch === "*") {
      if (normalizedPattern[i + 1] === "*") {
        // `**` -> match anything (including `/`)
        regex += ".*";
        i += 2;
        // Consume an optional trailing `/` so `**/foo` and `foo/**` behave.
        if (normalizedPattern[i] === "/") {
          regex += "(?:/|$)";
          i += 1;
        }
        continue;
      }
      regex += "[^/]*";
      i += 1;
      continue;
    }
    if (ch === "?") {
      regex += "[^/]";
      i += 1;
      continue;
    }
    // Escape regex metacharacters.
    if (ch !== undefined && /[.+^${}()|[\]\\]/.test(ch)) {
      regex += `\\${ch}`;
    } else if (ch !== undefined) {
      regex += ch;
    }
    i += 1;
  }
  regex += "$";

  try {
    return new RegExp(regex).test(normalizedValue);
  } catch (error) {
    console.error(
      "matchesGlob: failed to compile pattern",
      { pattern, regex },
      error instanceof Error ? error.stack ?? error.message : error
    );
    return false;
  }
}

function extractPath(node: MemoryNode): string | null {
  const candidate = node.payload["path"];
  return typeof candidate === "string" ? candidate : null;
}

/**
 * Apply a `ContextPolicy` to a set of candidate memory nodes.
 *
 * Decision order:
 *   1. If `missionId` matches one of `policy.missionOverrideIds`, the policy
 *      is bypassed entirely and every candidate is kept (audit reason
 *      records the override).
 *   2. Else for each node:
 *      a. Drop if its payload `path` matches any `policy.excludedPaths` glob.
 *      b. Drop if a `kind:<kind>:exclude` rule matches.
 *      c. If any `kind:<kind>:include` rule exists, the node must match one
 *         such rule to be kept; otherwise drop ("not in include set").
 *      d. Otherwise keep.
 *
 * Every decision (kept or dropped) lands in `reasons` keyed by node id so the
 * call site can produce an audit trail.
 */
export class DefaultContextPolicyEngine implements ContextPolicyEngine {
  public async applyPolicy(
    input: ContextPolicyApplyInput
  ): Promise<ContextPolicyApplyResult> {
    try {
      const { policy, candidateNodes, missionId } = input;
      const reasons: Record<string, string> = {};

      // (1) mission override bypass
      if (missionId !== undefined && policy.missionOverrideIds.includes(missionId)) {
        for (const node of candidateNodes) {
          reasons[node.id] =
            `kept: mission ${missionId} overrides policy ${policy.id}`;
        }
        return {
          kept: [...candidateNodes],
          dropped: [],
          reasons
        };
      }

      // Pre-parse memory retrieval rules so we don't re-parse per node.
      const parsedRules: readonly MemoryRetrievalRule[] = policy.memoryRetrievalRules
        .map((rule) => parseMemoryRetrievalRule(rule))
        .filter((rule): rule is MemoryRetrievalRule => rule !== null);

      const includeKinds: ReadonlySet<MemoryNodeKind> = new Set(
        parsedRules.filter((r) => r.mode === "include").map((r) => r.nodeKind)
      );
      const excludeKinds: ReadonlySet<MemoryNodeKind> = new Set(
        parsedRules.filter((r) => r.mode === "exclude").map((r) => r.nodeKind)
      );

      const kept: MemoryNode[] = [];
      const dropped: MemoryNode[] = [];

      for (const node of candidateNodes) {
        // (2a) excluded path
        const path = extractPath(node);
        if (path !== null) {
          const matchedGlob = policy.excludedPaths.find((glob) => matchesGlob(path, glob));
          if (matchedGlob !== undefined) {
            dropped.push(node);
            reasons[node.id] = `dropped: path "${path}" matched excluded glob "${matchedGlob}"`;
            continue;
          }
        }

        // (2b) kind exclusion
        if (excludeKinds.has(node.kind)) {
          dropped.push(node);
          reasons[node.id] = `dropped: kind "${node.kind}" excluded by retrieval rule`;
          continue;
        }

        // (2c) kind inclusion (only enforced if any include rule was present)
        if (includeKinds.size > 0 && !includeKinds.has(node.kind)) {
          dropped.push(node);
          reasons[node.id] =
            `dropped: kind "${node.kind}" not in include set { ${Array.from(includeKinds).join(", ")} }`;
          continue;
        }

        kept.push(node);
        reasons[node.id] = `kept: passed ${policy.id} filters`;
      }

      return { kept, dropped, reasons };
    } catch (error) {
      console.error(
        "DefaultContextPolicyEngine.applyPolicy failed",
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }
  }
}
