import { randomUUID } from "node:crypto";
import path from "node:path";

import type { SafetyPolicy } from "@andromeda/shared/domain/types";

export interface SafetyRequest {
  readonly missionId: string;
  readonly workerId: string | null;
  readonly action: {
    readonly kind: "command" | "file-write" | "file-read" | "network" | "credential" | "cross-project";
    readonly command?: readonly string[];
    readonly path?: string;
    readonly destination?: string;
    readonly crossProjectId?: string;
  };
  readonly requestedAt: string;
}

/**
 * Discriminated union outcome from `SafetyGate.evaluate`.
 *
 * Rationale: avoids `boolean | undefined` traps under `exactOptionalPropertyTypes`.
 * `approvalKey` lets the renderer correlate user prompts back to the originating
 * gate decision without leaking gate-internal state.
 */
export type SafetyDecision =
  | { readonly outcome: "approved" }
  | { readonly outcome: "requires-approval"; readonly reason: string; readonly approvalKey: string }
  | { readonly outcome: "denied"; readonly reason: string };

export interface SafetyGate {
  evaluate(policy: SafetyPolicy, request: SafetyRequest): SafetyDecision;
}

interface CompiledDeniedCommand {
  readonly raw: string;
  readonly kind: "regex" | "token";
  readonly regex: RegExp | null;
  readonly token: string | null;
}

const REGEX_PREFIX = "regex:";

export class PolicySafetyGate implements SafetyGate {
  private readonly compiledCache = new WeakMap<readonly string[], readonly CompiledDeniedCommand[]>();

  public evaluate(policy: SafetyPolicy, request: SafetyRequest): SafetyDecision {
    switch (request.action.kind) {
      case "file-write":
      case "file-read":
        return this.evaluateFileAction(policy, request);
      case "command":
        return this.evaluateCommand(policy, request);
      case "network":
        return this.evaluateNetwork(policy, request);
      case "credential":
        return this.evaluateCredential(policy, request);
      case "cross-project":
        return this.evaluateCrossProject(policy, request);
      default: {
        const exhaustiveCheck: never = request.action.kind;
        return { outcome: "denied", reason: `unknown action kind: ${String(exhaustiveCheck)}` };
      }
    }
  }

  private evaluateFileAction(policy: SafetyPolicy, request: SafetyRequest): SafetyDecision {
    const target = request.action.path;
    if (target === undefined) {
      return { outcome: "denied", reason: `${request.action.kind} request missing path` };
    }

    if (policy.allowedPaths.length === 0) {
      return { outcome: "denied", reason: `policy "${policy.id}" defines no allowed paths` };
    }

    const matched = policy.allowedPaths.some((allowed) => isPathInside(allowed, target));
    if (!matched) {
      return {
        outcome: "denied",
        reason: `path "${target}" is outside policy allowed roots`
      };
    }

    if (request.action.kind === "file-write") {
      const destructiveReason = matchDestructiveRule(policy.destructiveActionRules, target);
      if (destructiveReason !== null) {
        return {
          outcome: "requires-approval",
          reason: `destructive write requires approval: ${destructiveReason}`,
          approvalKey: randomUUID()
        };
      }
    }

    return { outcome: "approved" };
  }

  private evaluateCommand(policy: SafetyPolicy, request: SafetyRequest): SafetyDecision {
    const command = request.action.command;
    if (command === undefined || command.length === 0) {
      return { outcome: "denied", reason: "command request missing argv" };
    }

    const compiled = this.compileDeniedCommands(policy.deniedCommands);
    const head = command[0] ?? "";
    const joined = command.join(" ");

    for (const rule of compiled) {
      if (rule.kind === "regex" && rule.regex !== null && rule.regex.test(joined)) {
        return {
          outcome: "denied",
          reason: `command matches denied pattern: ${rule.raw}`
        };
      }
      if (rule.kind === "token" && rule.token !== null && tokenMatches(head, rule.token)) {
        return {
          outcome: "denied",
          reason: `command "${head}" is denied by policy`
        };
      }
    }

    const destructiveReason = matchDestructiveRule(policy.destructiveActionRules, joined);
    if (destructiveReason !== null) {
      return {
        outcome: "requires-approval",
        reason: `destructive command requires approval: ${destructiveReason}`,
        approvalKey: randomUUID()
      };
    }

    return { outcome: "approved" };
  }

  private evaluateNetwork(policy: SafetyPolicy, request: SafetyRequest): SafetyDecision {
    const destination = request.action.destination ?? "";

    switch (policy.networkPolicy) {
      case "offline":
        return { outcome: "denied", reason: "network policy is offline" };
      case "local-only":
        if (isLocalDestination(destination)) {
          return { outcome: "approved" };
        }
        return {
          outcome: "denied",
          reason: `network destination "${destination}" is not local`
        };
      case "approved":
        return {
          outcome: "requires-approval",
          reason: `network access to "${destination}" requires approval`,
          approvalKey: randomUUID()
        };
      case "open":
        return { outcome: "approved" };
      default: {
        const exhaustive: never = policy.networkPolicy;
        return { outcome: "denied", reason: `unknown network policy: ${String(exhaustive)}` };
      }
    }
  }

  private evaluateCredential(_policy: SafetyPolicy, request: SafetyRequest): SafetyDecision {
    return {
      outcome: "requires-approval",
      reason: `credential access for mission "${request.missionId}" requires approval`,
      approvalKey: randomUUID()
    };
  }

  private evaluateCrossProject(_policy: SafetyPolicy, request: SafetyRequest): SafetyDecision {
    const target = request.action.crossProjectId ?? "<unknown>";
    return {
      outcome: "requires-approval",
      reason: `cross-project access to "${target}" requires approval`,
      approvalKey: randomUUID()
    };
  }

  private compileDeniedCommands(rules: readonly string[]): readonly CompiledDeniedCommand[] {
    const cached = this.compiledCache.get(rules);
    if (cached !== undefined) {
      return cached;
    }
    const compiled = rules.map(compileDeniedCommand);
    this.compiledCache.set(rules, compiled);
    return compiled;
  }
}

function compileDeniedCommand(raw: string): CompiledDeniedCommand {
  if (raw.startsWith(REGEX_PREFIX)) {
    const pattern = raw.slice(REGEX_PREFIX.length);
    try {
      return { raw, kind: "regex", regex: new RegExp(pattern), token: null };
    } catch (error) {
      console.error(`safetyGate: invalid regex denied-command "${raw}"`, error);
      return { raw, kind: "regex", regex: null, token: null };
    }
  }
  return { raw, kind: "token", regex: null, token: raw };
}

function tokenMatches(commandHead: string, token: string): boolean {
  if (commandHead === token) {
    return true;
  }
  // Allow matching basenames so policies can deny "rm" without specifying "/usr/bin/rm".
  const base = path.basename(commandHead);
  if (base === token) {
    return true;
  }
  // Strip a Windows .exe suffix for cross-platform parity.
  if (process.platform === "win32" && base.toLowerCase() === `${token.toLowerCase()}.exe`) {
    return true;
  }
  return false;
}

function isPathInside(allowedRoot: string, candidate: string): boolean {
  const normalizedRoot = normalizePath(path.resolve(allowedRoot));
  const normalizedCandidate = normalizePath(path.resolve(candidate));
  if (normalizedCandidate === normalizedRoot) {
    return true;
  }
  const relative = path.relative(normalizedRoot, normalizedCandidate);
  if (relative === "") {
    return true;
  }
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return false;
  }
  return true;
}

function normalizePath(value: string): string {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

function matchDestructiveRule(rules: readonly string[], target: string): string | null {
  for (const rule of rules) {
    if (rule.startsWith(REGEX_PREFIX)) {
      const pattern = rule.slice(REGEX_PREFIX.length);
      try {
        if (new RegExp(pattern).test(target)) {
          return rule;
        }
      } catch (error) {
        console.error(`safetyGate: invalid destructive-rule regex "${rule}"`, error);
      }
      continue;
    }
    if (target.includes(rule)) {
      return rule;
    }
  }
  return null;
}

function isLocalDestination(destination: string): boolean {
  if (destination === "") {
    return false;
  }
  const lower = destination.toLowerCase();
  return (
    lower.startsWith("http://localhost") ||
    lower.startsWith("https://localhost") ||
    lower.startsWith("http://127.") ||
    lower.startsWith("https://127.") ||
    lower.startsWith("http://[::1]") ||
    lower.startsWith("https://[::1]") ||
    lower.startsWith("file://") ||
    lower === "localhost" ||
    lower.startsWith("localhost:") ||
    lower.startsWith("127.") ||
    lower === "::1"
  );
}
