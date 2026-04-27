import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";

import type { ActionRepository } from "@andromeda/shared/db/repository";
import type { DevAction, LocalUrl, SafetyPolicy } from "@andromeda/shared/domain/types";

export type ProjectActionKind =
  | "open-folder"
  | "open-terminal"
  | "open-editor"
  | "open-local-url"
  | "open-git-origin"
  | "run-dev-command";

export type ProjectActionRequest =
  | {
      readonly kind: "open-folder";
      readonly projectId: string;
      readonly absolutePath: string;
    }
  | {
      readonly kind: "open-terminal";
      readonly projectId: string;
      readonly absolutePath: string;
    }
  | {
      readonly kind: "open-editor";
      readonly projectId: string;
      readonly absolutePath: string;
      readonly editorId: string | null;
      readonly editorCommand?: string;
    }
  | {
      readonly kind: "open-local-url";
      readonly projectId: string;
      readonly url: LocalUrl;
    }
  | {
      readonly kind: "open-git-origin";
      readonly projectId: string;
      readonly remoteUrl: string;
    }
  | {
      readonly kind: "run-dev-command";
      readonly projectId: string;
      readonly devAction: DevAction;
    };

export type ProjectActionStatus = "executed" | "denied-by-policy" | "failed";

export interface ProjectActionResult {
  readonly kind: ProjectActionKind;
  readonly status: ProjectActionStatus;
  readonly reason?: string;
  readonly actionId?: string;
  readonly pid?: number;
  readonly exitCode?: number | null;
}

export interface ProjectActionGateDecision {
  readonly allowed: boolean;
  readonly reason: string | null;
}

export interface ProjectActionGate {
  evaluate(
    request: ProjectActionRequest,
    policy: SafetyPolicy
  ): Promise<ProjectActionGateDecision>;
}

export interface ProjectActionRunner {
  run(
    request: ProjectActionRequest,
    policy: SafetyPolicy,
    gate: ProjectActionGate
  ): Promise<ProjectActionResult>;
}

// ---------------------------------------------------------------------------
// Electron shell facade
// ---------------------------------------------------------------------------

/**
 * Subset of Electron's `shell` module the runner relies on. Defining a local
 * type lets the runner be tested with a fake — Electron itself can't be
 * imported in a Vitest node environment.
 */
export interface ElectronShellLike {
  openPath(target: string): Promise<string>;
  openExternal(url: string): Promise<void>;
}

interface SpawnedProcessLike {
  readonly pid: number | undefined;
  on(event: "exit", listener: (code: number | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

interface ProcessSpawnerLike {
  spawn(
    command: string,
    args: readonly string[],
    options: { cwd?: string; detached?: boolean; shell?: boolean; stdio?: "ignore" | "inherit" | "pipe" }
  ): SpawnedProcessLike;
}

const NODE_PROCESS_SPAWNER: ProcessSpawnerLike = {
  spawn(command, args, options) {
    return spawn(command, args as string[], {
      cwd: options.cwd,
      detached: options.detached ?? false,
      shell: options.shell ?? false,
      stdio: options.stdio ?? "pipe"
    }) as unknown as SpawnedProcessLike;
  }
};

// ---------------------------------------------------------------------------
// Path containment + denied-command helpers (mirrored from safetyGate.ts to
// keep concerns separated; do NOT import from missions/ — projectActions is
// a Phase 1 concern).
// ---------------------------------------------------------------------------

const REGEX_PREFIX = "regex:";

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

function isCommandDenied(
  command: readonly string[],
  deniedCommands: readonly string[]
): { readonly denied: true; readonly raw: string } | { readonly denied: false } {
  if (command.length === 0) {
    return { denied: false };
  }
  const head = command[0] ?? "";
  const joined = command.join(" ");

  for (const raw of deniedCommands) {
    if (raw.startsWith(REGEX_PREFIX)) {
      const pattern = raw.slice(REGEX_PREFIX.length);
      try {
        if (new RegExp(pattern).test(joined)) {
          return { denied: true, raw };
        }
      } catch (error) {
        console.error(`projectActions: invalid regex denied-command "${raw}"`, error);
      }
      continue;
    }
    if (tokenMatches(head, raw)) {
      return { denied: true, raw };
    }
  }
  return { denied: false };
}

function tokenMatches(commandHead: string, token: string): boolean {
  if (commandHead === token) {
    return true;
  }
  const base = path.basename(commandHead);
  if (base === token) {
    return true;
  }
  if (process.platform === "win32" && base.toLowerCase() === `${token.toLowerCase()}.exe`) {
    return true;
  }
  return false;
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

// ---------------------------------------------------------------------------
// Gate
// ---------------------------------------------------------------------------

export class PolicyProjectActionGate implements ProjectActionGate {
  public async evaluate(
    request: ProjectActionRequest,
    policy: SafetyPolicy
  ): Promise<ProjectActionGateDecision> {
    switch (request.kind) {
      case "open-folder":
      case "open-editor":
      case "open-terminal":
        return this.evaluatePath(request.absolutePath, policy);
      case "open-local-url":
        return this.evaluateNetwork(request.url.href, policy);
      case "open-git-origin":
        return this.evaluateNetwork(request.remoteUrl, policy);
      case "run-dev-command":
        return this.evaluateDevCommand(request.devAction, policy);
      default: {
        const exhaustive: never = request;
        return {
          allowed: false,
          reason: `unknown project action: ${String((exhaustive as { kind?: string }).kind ?? "<missing>")}`
        };
      }
    }
  }

  private evaluatePath(target: string, policy: SafetyPolicy): ProjectActionGateDecision {
    if (policy.allowedPaths.length === 0) {
      return {
        allowed: false,
        reason: `policy "${policy.id}" defines no allowed paths`
      };
    }
    const matched = policy.allowedPaths.some((allowed) => isPathInside(allowed, target));
    if (!matched) {
      return {
        allowed: false,
        reason: `path "${target}" is outside policy allowed roots`
      };
    }
    return { allowed: true, reason: null };
  }

  private evaluateNetwork(destination: string, policy: SafetyPolicy): ProjectActionGateDecision {
    switch (policy.networkPolicy) {
      case "offline":
        return { allowed: false, reason: "network policy is offline" };
      case "local-only":
        if (isLocalDestination(destination)) {
          return { allowed: true, reason: null };
        }
        return {
          allowed: false,
          reason: `destination "${destination}" is not local`
        };
      case "approved":
        // Phase 1 surfaces "approved" as allow-with-flag; the renderer is
        // responsible for prompting the user. The runner appends an audit
        // record either way.
        return { allowed: true, reason: "requires-approval" };
      case "open":
        return { allowed: true, reason: null };
      default: {
        const exhaustive: never = policy.networkPolicy;
        return {
          allowed: false,
          reason: `unknown network policy: ${String(exhaustive)}`
        };
      }
    }
  }

  private evaluateDevCommand(
    devAction: DevAction,
    policy: SafetyPolicy
  ): ProjectActionGateDecision {
    if (devAction.command.length === 0) {
      return { allowed: false, reason: "dev command argv is empty" };
    }
    const denyResult = isCommandDenied(devAction.command, policy.deniedCommands);
    if (denyResult.denied) {
      return {
        allowed: false,
        reason: `command "${devAction.command[0] ?? ""}" denied by policy rule "${denyResult.raw}"`
      };
    }
    if (policy.allowedPaths.length > 0) {
      const matched = policy.allowedPaths.some((allowed) =>
        isPathInside(allowed, devAction.workingDirectory)
      );
      if (!matched) {
        return {
          allowed: false,
          reason: `dev command working directory "${devAction.workingDirectory}" outside policy allowed roots`
        };
      }
    }
    return { allowed: true, reason: null };
  }
}

export function createProjectActionGate(): ProjectActionGate {
  return new PolicyProjectActionGate();
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export interface ProjectActionRunnerDependencies {
  readonly shell: ElectronShellLike;
  readonly spawner?: ProcessSpawnerLike;
  readonly actionRepository?: ActionRepository;
  readonly platform?: NodeJS.Platform;
  readonly clock?: () => Date;
}

class ElectronProjectActionRunner implements ProjectActionRunner {
  private readonly shell: ElectronShellLike;
  private readonly spawner: ProcessSpawnerLike;
  private readonly actionRepository: ActionRepository | null;
  private readonly platform: NodeJS.Platform;
  private readonly clock: () => Date;

  public constructor(dependencies: ProjectActionRunnerDependencies) {
    this.shell = dependencies.shell;
    this.spawner = dependencies.spawner ?? NODE_PROCESS_SPAWNER;
    this.actionRepository = dependencies.actionRepository ?? null;
    this.platform = dependencies.platform ?? process.platform;
    this.clock = dependencies.clock ?? ((): Date => new Date());
  }

  public async run(
    request: ProjectActionRequest,
    policy: SafetyPolicy,
    gate: ProjectActionGate
  ): Promise<ProjectActionResult> {
    const actionId = randomUUID();
    const requestedAtIso = this.clock().toISOString();

    await this.recordRequest(request, actionId, requestedAtIso, policy);

    let decision: ProjectActionGateDecision;
    try {
      decision = await gate.evaluate(request, policy);
    } catch (error) {
      console.error(
        `projectActions: gate evaluation threw for actionId=${actionId} kind=${request.kind}`,
        error
      );
      const message = error instanceof Error ? error.message : String(error);
      await this.recordFailure(actionId);
      return { kind: request.kind, status: "failed", reason: message, actionId };
    }

    if (!decision.allowed) {
      const reason = decision.reason ?? "denied by policy";
      await this.recordDenial(actionId, reason);
      return { kind: request.kind, status: "denied-by-policy", reason, actionId };
    }

    try {
      const outcome = await this.dispatch(request);
      await this.recordCompletion(actionId, "executed");
      const pid = outcome.pid;
      const exitCode = outcome.exitCode;
      const result: ProjectActionResult = {
        kind: request.kind,
        status: "executed",
        actionId,
        ...(pid !== undefined ? { pid } : {}),
        ...(exitCode !== undefined ? { exitCode } : {})
      };
      return result;
    } catch (error) {
      console.error(
        `projectActions: dispatch failed for actionId=${actionId} kind=${request.kind}`,
        error
      );
      const message = error instanceof Error ? error.message : String(error);
      await this.recordCompletion(actionId, "failed");
      return { kind: request.kind, status: "failed", reason: message, actionId };
    }
  }

  private async dispatch(
    request: ProjectActionRequest
  ): Promise<{ readonly pid?: number | undefined; readonly exitCode?: number | null }> {
    switch (request.kind) {
      case "open-folder":
        return this.openShellPath(request.absolutePath);
      case "open-editor":
        return this.openEditor(request);
      case "open-terminal":
        return this.openTerminal(request.absolutePath);
      case "open-local-url":
        await this.shell.openExternal(request.url.href);
        return {};
      case "open-git-origin":
        await this.shell.openExternal(request.remoteUrl);
        return {};
      case "run-dev-command":
        return this.runDevCommand(request.devAction);
      default: {
        const exhaustive: never = request;
        throw new Error(
          `unknown project action: ${String((exhaustive as { kind?: string }).kind ?? "<missing>")}`
        );
      }
    }
  }

  private async openShellPath(target: string): Promise<{ readonly exitCode: null }> {
    const errorMessage = await this.shell.openPath(target);
    if (errorMessage !== "") {
      throw new Error(`shell.openPath failed for "${target}": ${errorMessage}`);
    }
    return { exitCode: null };
  }

  private async openEditor(request: Extract<ProjectActionRequest, { kind: "open-editor" }>): Promise<{
    readonly pid: number | undefined;
  }> {
    const command = request.editorCommand ?? "code";
    const child = this.spawner.spawn(command, [request.absolutePath], {
      detached: true,
      shell: this.platform === "win32",
      stdio: "ignore"
    });
    this.attachChildLogging(child, `open-editor ${command}`);
    return { pid: child.pid };
  }

  private async openTerminal(target: string): Promise<{ readonly pid: number | undefined }> {
    const argv = this.terminalArgvForPlatform(target);
    const child = this.spawner.spawn(argv.command, argv.args, {
      cwd: target,
      detached: true,
      shell: this.platform === "win32",
      stdio: "ignore"
    });
    this.attachChildLogging(child, `open-terminal ${argv.command}`);
    return { pid: child.pid };
  }

  private terminalArgvForPlatform(target: string): {
    readonly command: string;
    readonly args: readonly string[];
  } {
    switch (this.platform) {
      case "win32":
        return { command: "wt", args: ["-d", target] };
      case "darwin":
        return { command: "open", args: ["-a", "Terminal", target] };
      default:
        return { command: "gnome-terminal", args: [`--working-directory=${target}`] };
    }
  }

  private async runDevCommand(
    devAction: DevAction
  ): Promise<{ readonly pid: number | undefined; readonly exitCode: number | null }> {
    if (devAction.command.length === 0) {
      throw new Error("dev command argv is empty");
    }
    const head = devAction.command[0] ?? "";
    const tail = devAction.command.slice(1);
    const child = this.spawner.spawn(head, tail, {
      cwd: devAction.workingDirectory,
      detached: false,
      shell: this.platform === "win32",
      stdio: "pipe"
    });
    this.attachChildLogging(child, `run-dev-command ${devAction.id}`);
    return { pid: child.pid, exitCode: null };
  }

  private attachChildLogging(child: SpawnedProcessLike, label: string): void {
    child.on("error", (error: Error) => {
      console.error(`projectActions: ${label} spawn error`, error);
    });
    child.on("exit", (code: number | null) => {
      if (code !== null && code !== 0) {
        console.error(`projectActions: ${label} exited with code ${code}`);
      }
    });
  }

  private async recordRequest(
    request: ProjectActionRequest,
    actionId: string,
    requestedAtIso: string,
    policy: SafetyPolicy
  ): Promise<void> {
    if (this.actionRepository === null) {
      return;
    }
    try {
      await this.actionRepository.recordRequest({
        id: actionId,
        projectId: request.projectId,
        kind: request.kind,
        payload: this.serializePayload(request, policy.id),
        requestedAt: requestedAtIso,
        status: "requested"
      });
    } catch (error) {
      console.error(
        `projectActions: failed to record request actionId=${actionId} kind=${request.kind}`,
        error
      );
    }
  }

  private async recordCompletion(
    actionId: string,
    status: "executed" | "failed"
  ): Promise<void> {
    if (this.actionRepository === null) {
      return;
    }
    try {
      await this.actionRepository.recordCompletion(actionId, this.clock().toISOString(), status);
    } catch (error) {
      console.error(
        `projectActions: failed to record completion actionId=${actionId} status=${status}`,
        error
      );
    }
  }

  private async recordDenial(actionId: string, reason: string): Promise<void> {
    if (this.actionRepository === null) {
      return;
    }
    try {
      await this.actionRepository.recordDenial(actionId, reason, this.clock().toISOString());
    } catch (error) {
      console.error(
        `projectActions: failed to record denial actionId=${actionId} reason=${reason}`,
        error
      );
    }
  }

  private async recordFailure(actionId: string): Promise<void> {
    if (this.actionRepository === null) {
      return;
    }
    try {
      await this.actionRepository.recordCompletion(actionId, this.clock().toISOString(), "failed");
    } catch (error) {
      console.error(
        `projectActions: failed to record failure actionId=${actionId}`,
        error
      );
    }
  }

  private serializePayload(
    request: ProjectActionRequest,
    policyId: string
  ): Readonly<Record<string, unknown>> {
    const base: Record<string, unknown> = { policyId };
    switch (request.kind) {
      case "open-folder":
      case "open-terminal":
        base["absolutePath"] = request.absolutePath;
        return base;
      case "open-editor":
        base["absolutePath"] = request.absolutePath;
        base["editorId"] = request.editorId;
        if (request.editorCommand !== undefined) {
          base["editorCommand"] = request.editorCommand;
        }
        return base;
      case "open-local-url":
        base["url"] = request.url;
        return base;
      case "open-git-origin":
        base["remoteUrl"] = request.remoteUrl;
        return base;
      case "run-dev-command":
        base["devAction"] = request.devAction;
        return base;
      default: {
        const exhaustive: never = request;
        return { policyId, unknown: String((exhaustive as { kind?: string }).kind ?? "<missing>") };
      }
    }
  }
}

export function createProjectActionRunner(
  dependencies?: ProjectActionRunnerDependencies
): ProjectActionRunner {
  if (dependencies !== undefined) {
    return new ElectronProjectActionRunner(dependencies);
  }
  // Default factory used by the catalog index re-export. Lazy-import Electron
  // so this module can be imported in Vitest without an Electron runtime.
  const lazyShell: ElectronShellLike = {
    async openPath(target) {
      const electron = await import("electron");
      return electron.shell.openPath(target);
    },
    async openExternal(url) {
      const electron = await import("electron");
      await electron.shell.openExternal(url);
    }
  };
  return new ElectronProjectActionRunner({ shell: lazyShell });
}
