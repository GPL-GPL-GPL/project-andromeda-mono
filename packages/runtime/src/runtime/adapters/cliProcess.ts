import { execFile, spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { promisify } from "node:util";

import type {
  AndromedaEvent,
  AndromedaEventKind,
  Mission,
  WorkerProvider,
  WorkerRole,
  WorkerRuntime,
  WorkerUnit
} from "@andromeda/shared/domain/types";

const execFileAsync = promisify(execFile);

const SIGTERM_GRACE_MS = 3_000;
const GIT_STATUS_TIMEOUT_MS = 10_000;

export interface CliSpawnOptions {
  readonly binaryPath: string;
  readonly args: readonly string[];
  readonly mission: Mission;
  readonly cwd: string;
  readonly provider: WorkerProvider;
  readonly role: WorkerRole;
  readonly runtime: WorkerRuntime;
  readonly logScope: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface CliWorkerHandle {
  readonly worker: WorkerUnit;
  readonly mission: Mission;
  readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
  readonly logScope: string;
  readonly spawnedAt: Date;
}

/**
 * Spawn a CLI child process for a mission. The mission prompt is written to the
 * child's stdin and stdin is closed (one-shot/non-interactive mode). stdout and
 * stderr are piped so the caller can stream JSONL output via {@link iterateChildJsonl}.
 *
 * Cross-platform notes:
 * - Uses {@link spawn} with an argv array (no shell), avoiding Windows quoting
 *   pitfalls when paths contain spaces.
 * - `windowsHide: true` keeps the spawned console window suppressed on Windows.
 */
export function spawnCliWorker(options: CliSpawnOptions): CliWorkerHandle {
  const { binaryPath, args, mission, cwd, provider, role, runtime, logScope, env } = options;

  const child = spawn(binaryPath, [...args], {
    cwd,
    env: env ?? process.env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  }) as ChildProcessByStdio<Writable, Readable, Readable>;

  child.on("error", (err) => {
    console.error(`[${logScope}] child process error`, err);
  });

  // Write the prompt over stdin in non-interactive mode, then close.
  try {
    child.stdin.write(mission.prompt);
    child.stdin.end();
  } catch (err) {
    console.error(`[${logScope}] failed to write prompt to stdin`, err);
  }

  const worker: WorkerUnit = {
    id: randomUUID(),
    runtime,
    provider,
    role,
    status: "running",
    currentMissionId: mission.id,
    currentStarId: mission.targetStarId,
    route: [],
    invokedSkills: [],
    controlGroupId: null,
    safetyPolicyId: ""
  };

  return {
    worker,
    mission,
    child,
    logScope,
    spawnedAt: new Date()
  };
}

/**
 * Stop a CLI worker. Sends SIGTERM, waits up to {@link SIGTERM_GRACE_MS}, then
 * escalates to SIGKILL. Returns once the child has exited (or the kill calls
 * succeed best-effort on Windows where SIGTERM is implemented as termination).
 */
export async function stopCliWorker(handle: CliWorkerHandle): Promise<void> {
  const { child, logScope } = handle;
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once("exit", () => resolve());
    child.once("close", () => resolve());
  });

  try {
    child.kill("SIGTERM");
  } catch (err) {
    console.error(`[${logScope}] SIGTERM failed`, err);
  }

  const timeout = new Promise<"timeout">((resolve) => {
    setTimeout(() => resolve("timeout"), SIGTERM_GRACE_MS).unref();
  });

  const result = await Promise.race([exited.then(() => "exited" as const), timeout]);

  if (result === "timeout" && child.exitCode === null && child.signalCode === null) {
    try {
      child.kill("SIGKILL");
    } catch (err) {
      console.error(`[${logScope}] SIGKILL failed`, err);
    }
    await exited;
  }
}

/**
 * Async-iterate the child's stdout/stderr as line-delimited JSON events. Each
 * line is parsed and mapped to an {@link AndromedaEvent}. Lines that fail to
 * parse are still emitted as `kind: "telemetry"` events with the raw text in
 * the payload (so we never silently drop signal). The generator yields a final
 * `kind: "telemetry"` event with `{ exit: code, signal }` when the child closes.
 *
 * The mapping from JSONL line shape to event kind is conservative:
 * - `type: "tool_use"` or `tool_calls` present -> kind `telemetry` with `subkind: tool-use`
 * - `usage` field present -> kind `usage`
 * - `error`/`is_error` present -> kind `blocker`
 * - everything else -> kind `telemetry`.
 */
export async function* iterateChildJsonl(handle: CliWorkerHandle): AsyncGenerator<AndromedaEvent> {
  const { child, logScope, mission, worker } = handle;

  const queue: AndromedaEvent[] = [];
  let done = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  let resolver: (() => void) | null = null;

  const stamp = (kind: AndromedaEventKind, payload: Record<string, unknown>): AndromedaEvent => ({
    id: randomUUID(),
    kind,
    occurredAt: new Date().toISOString(),
    projectId: null,
    missionId: mission.id,
    workerId: worker.id,
    payload
  });

  const push = (event: AndromedaEvent): void => {
    queue.push(event);
    if (resolver !== null) {
      resolver();
      resolver = null;
    }
  };

  const consumeStream = (stream: Readable, streamName: "stdout" | "stderr"): void => {
    let buffer = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const rawLine = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const line = rawLine.replace(/\r$/, "").trim();
        if (line.length > 0) {
          push(stamp(...classifyLine(line, streamName)));
        }
        newline = buffer.indexOf("\n");
      }
    });
    stream.on("end", () => {
      const tail = buffer.replace(/\r$/, "").trim();
      if (tail.length > 0) {
        push(stamp(...classifyLine(tail, streamName)));
      }
    });
    stream.on("error", (err) => {
      console.error(`[${logScope}] ${streamName} stream error`, err);
    });
  };

  consumeStream(child.stdout, "stdout");
  consumeStream(child.stderr, "stderr");

  child.on("close", (code, signal) => {
    exitCode = code;
    exitSignal = signal;
    done = true;
    if (resolver !== null) {
      resolver();
      resolver = null;
    }
  });

  while (true) {
    if (queue.length > 0) {
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
      }
      continue;
    }
    if (done) {
      break;
    }
    await new Promise<void>((resolve) => {
      resolver = resolve;
    });
  }

  yield stamp("telemetry", { exit: exitCode, signal: exitSignal });
}

function classifyLine(
  line: string,
  streamName: "stdout" | "stderr"
): [AndromedaEventKind, Record<string, unknown>] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return ["telemetry", { stream: streamName, raw: line }];
  }

  if (typeof parsed !== "object" || parsed === null) {
    return ["telemetry", { stream: streamName, value: parsed }];
  }

  const obj = parsed as Record<string, unknown>;
  const payload: Record<string, unknown> = { stream: streamName, line: obj };

  if (
    obj["type"] === "tool_use" ||
    obj["tool_calls"] !== undefined ||
    obj["tool_use"] !== undefined
  ) {
    return ["telemetry", { ...payload, subkind: "tool-use" }];
  }

  if (obj["usage"] !== undefined) {
    return ["usage", payload];
  }

  if (obj["error"] !== undefined || obj["is_error"] === true) {
    return ["blocker", payload];
  }

  return ["telemetry", payload];
}

/**
 * Send a follow-up prompt to a still-running CLI worker. The default CLI
 * adapters spawn in non-interactive mode (stdin closed after the initial
 * prompt), so this is a no-op-with-warning for those handles. Adapters that
 * keep stdin open can write directly via {@link CliWorkerHandle.child.stdin}.
 */
export async function sendPromptToCli(handle: CliWorkerHandle, prompt: string): Promise<void> {
  if (handle.child.stdin.writable) {
    handle.child.stdin.write(`${prompt}\n`);
    return;
  }
  console.warn(
    `[${handle.logScope}] sendPrompt called on non-interactive worker ${handle.worker.id}; ignoring`
  );
}

/**
 * Collect modified-file artifacts inside a worktree using `git status --porcelain`.
 * Returns absolute paths; failures fall back to an empty array with a logged error.
 */
export async function collectGitWorktreeArtifacts(
  cwd: string,
  logScope: string
): Promise<readonly string[]> {
  try {
    const { stdout } = await execFileAsync("git", ["status", "--porcelain"], {
      cwd,
      timeout: GIT_STATUS_TIMEOUT_MS,
      windowsHide: true
    });
    const lines = stdout.split(/\r?\n/);
    const paths: string[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        continue;
      }
      // Porcelain format: `XY <path>` or `XY <orig> -> <new>` for renames.
      const remainder = trimmed.slice(trimmed.indexOf(" ") + 1).trim();
      const arrow = remainder.indexOf(" -> ");
      const relPath = arrow === -1 ? remainder : remainder.slice(arrow + 4);
      const cleaned = relPath.replace(/^"|"$/g, "");
      paths.push(joinPath(cwd, cleaned));
    }
    return paths;
  } catch (err) {
    console.error(`[${logScope}] git status failed in ${cwd}`, err);
    return [];
  }
}

function joinPath(base: string, rel: string): string {
  // Avoid pulling in node:path in this purely-string helper to keep test mocks simple.
  const sep = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  const trimmedBase = base.replace(/[\\/]$/, "");
  const trimmedRel = rel.replace(/^[\\/]/, "");
  return `${trimmedBase}${sep}${trimmedRel}`;
}
