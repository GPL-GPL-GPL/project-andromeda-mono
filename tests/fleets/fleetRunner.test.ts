import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  FleetRunner
} from "../../packages/runtime/src/fleets/fleetRunner";
import { InMemoryFleetStore } from "../../packages/runtime/src/fleets/fleetStore";
import { InMemoryMissionAuditLog } from "../../packages/runtime/src/missions/auditLog";
import { InMemoryMissionStore } from "../../packages/runtime/src/missions/missionStore";
import { InMemoryRuntimeRegistry } from "../../packages/runtime/src/runtime/runtimeRegistry";
import {
  FilesystemWorktreeManager,
  type ProjectPathResolver
} from "../../packages/runtime/src/missions/worktreeManager";
import type {
  AndromedaEvent,
  FilesystemRealm,
  FleetRunStatus,
  Mission,
  RuntimeAdapter,
  RuntimeCapabilities,
  WorkerUnit
} from "../../packages/shared/src/domain/types";

const execFileAsync = promisify(execFile);

const tempRoots: string[] = [];
afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "fleet-runner-"));
  tempRoots.push(root);
  return root;
}

async function initializeRepoWithSpec(repo: string, spec: string): Promise<void> {
  await mkdir(repo, { recursive: true });
  await runGit(repo, ["init"]);
  await runGit(repo, ["-c", "user.name=Andromeda Test", "-c", "user.email=t@e.com", "commit", "--allow-empty", "-m", "init"]);
  await mkdir(path.join(repo, "docs"), { recursive: true });
  await writeFile(path.join(repo, "docs", "spec.md"), spec, "utf8");
  await runGit(repo, ["add", "-A"]);
  await runGit(repo, ["-c", "user.name=Andromeda Test", "-c", "user.email=t@e.com", "commit", "-m", "add spec"]);
}

async function runGit(cwd: string, args: readonly string[]): Promise<void> {
  await execFileAsync("git", [...args], {
    cwd,
    timeout: 30_000,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024
  });
}

const TWO_LANE_CHAINED_SPEC = `# Test fleet-spec

## Lane decomposition

## Lane S1 — first lane

### Scope

Write a marker file.

### File boundary

Allowed:
- \`_smoke/a.txt\`

### Dependencies

None.

### Agent brief

> Create _smoke/a.txt with content "a".

## Lane S2 — second lane depends on S1

### Scope

Read S1's file and write a follow-up.

### File boundary

Allowed:
- \`_smoke/b.txt\`

### Dependencies

Hard deps on Lane S1.

### Agent brief

> Read _smoke/a.txt; write _smoke/b.txt with content "b".
`;

const ONE_LANE_SPEC = `# Test fleet-spec

## Lane decomposition

## Lane S1 - only lane

### Scope

Write a marker file.

### File boundary

Allowed:
- \`_smoke/a.txt\`

### Dependencies

None.

### Agent brief

> Create _smoke/a.txt with content "a".
`;

/**
 * Fake adapter that, on spawn, immediately emits a TURN_END marker so the
 * FleetRunner sees the lane as `awaiting` (treated as success).
 */
function makeQuickFinishAdapter(opts: {
  onSpawn?: (mission: Mission) => Promise<void>;
  beforeTerminalEvent?: () => Promise<void>;
} = {}): RuntimeAdapter {
  return {
    id: "andromeda-agent",
    async detect(): Promise<RuntimeCapabilities | null> {
      return {
        supportsStreaming: true,
        supportsWorktrees: true,
        supportsArtifactCollection: false,
        supportsCostEstimation: false
      };
    },
    async spawn(mission: Mission): Promise<WorkerUnit> {
      if (opts.onSpawn) await opts.onSpawn(mission);
      return {
        id: `worker-${mission.id}`,
        runtime: "andromeda-agent",
        provider: "anthropic",
        role: mission.role,
        status: "running",
        currentMissionId: mission.id,
        currentStarId: mission.targetStarId,
        route: [],
        invokedSkills: [],
        controlGroupId: null,
        safetyPolicyId: "default"
      };
    },
    async stop(_workerId: string): Promise<void> {
      // No-op for tests
    },
    streamEvents(workerId: string): AsyncIterable<AndromedaEvent> {
      const event: AndromedaEvent = {
        id: `${workerId}-evt`,
        kind: "telemetry",
        occurredAt: new Date().toISOString(),
        projectId: null,
        missionId: null,
        workerId,
        payload: { __andromedaTurnEnd: true }
      };
      return (async function* (): AsyncIterable<AndromedaEvent> {
        if (opts.beforeTerminalEvent !== undefined) {
          await opts.beforeTerminalEvent();
        }
        yield event;
      })();
    },
    async sendPrompt(): Promise<void> {},
    async collectArtifacts(): Promise<readonly string[]> { return []; },
    async estimateCost(): Promise<number | null> { return null; },
    describeCapabilities(): RuntimeCapabilities {
      return {
        supportsStreaming: true,
        supportsWorktrees: true,
        supportsArtifactCollection: false,
        supportsCostEstimation: false
      };
    }
  };
}

function makeManager(repoRoot: string): FilesystemWorktreeManager {
  const resolver = {
    resolveRealmPath(_realm: FilesystemRealm, ...segments: readonly string[]): string {
      return path.join(repoRoot, ".andromeda-test", ...segments);
    }
  };
  const projectPathResolver: ProjectPathResolver = {
    async resolveProjectPath() {
      return null;
    }
  };
  return new FilesystemWorktreeManager(resolver, projectPathResolver);
}

function createDeferred(): {
  promise: Promise<void>;
  resolve: () => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function delay(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<false>((resolve) => {
        timeout = setTimeout(() => resolve(false), ms);
      })
    ]);
  } finally {
    if (timeout !== null) {
      clearTimeout(timeout);
    }
  }
}

async function waitForFleetStatus(
  fleetStore: InMemoryFleetStore,
  fleetRunId: string,
  expectedStatus: FleetRunStatus
): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    const fleet = await fleetStore.get(fleetRunId);
    if (fleet?.status === expectedStatus) return;
    if (fleet?.status === "failed" || fleet?.status === "aborted") {
      throw new Error(`Fleet ${fleetRunId} ended with ${fleet.status}.`);
    }
    await delay(25);
  }
  const fleet = await fleetStore.get(fleetRunId);
  throw new Error(
    `Fleet ${fleetRunId} did not reach ${expectedStatus}; last status was ${fleet?.status ?? "missing"}.`
  );
}

async function waitForRunSummary(repo: string, fleetRunId: string): Promise<void> {
  const summaryPath = path.join(repo, ".claude", "fleets", `run-${fleetRunId}.json`);
  for (let i = 0; i < 100; i += 1) {
    try {
      await access(summaryPath);
      return;
    } catch {
      await delay(25);
    }
  }
  throw new Error(`Fleet ${fleetRunId} did not persist a run summary.`);
}

const FLEET_RUNNER_TEST_TIMEOUT_MS = 30_000;

describe("FleetRunner", () => {
  it("happy-path: 2-lane single-wave (no deps) merges both lanes into integration", async () => {
    const root = await makeTempRoot();
    const repo = path.join(root, "repo");
    // Use an independent-deps spec so both lanes run in wave 0.
    const spec = TWO_LANE_CHAINED_SPEC.replace(
      /Hard deps on Lane S1\./u,
      "None."
    );
    await initializeRepoWithSpec(repo, spec);

    const missionStore = new InMemoryMissionStore();
    const fleetStore = new InMemoryFleetStore();
    const worktreeManager = makeManager(repo);
    const adapter = makeQuickFinishAdapter({
      // Drop a file the lane "produced" AND commit it — production
      // andromeda-agent adapter does this via the per-turn auto-commit
      // (commitTurn). FleetRunner doesn't run its own git add/commit,
      // so the fake adapter must do the commit itself or the lane
      // branch stays at the base SHA and the merge is a no-op.
      async onSpawn(mission: Mission) {
        if (mission.worktreePath !== null) {
          await mkdir(path.join(mission.worktreePath, "_smoke"), { recursive: true });
          await writeFile(
            path.join(mission.worktreePath, "_smoke", `${mission.laneId}.txt`),
            mission.laneId ?? "",
            "utf8"
          );
          await execFileAsync(
            "git",
            [
              "-c",
              "user.name=Andromeda Test",
              "-c",
              "user.email=t@e.com",
              "add",
              "-A"
            ],
            { cwd: mission.worktreePath, timeout: 30_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
          );
          await execFileAsync(
            "git",
            [
              "-c",
              "user.name=Andromeda Test",
              "-c",
              "user.email=t@e.com",
              "commit",
              "-m",
              `mission turn @ test ${mission.laneId}`
            ],
            { cwd: mission.worktreePath, timeout: 30_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
          );
        }
      }
    });
    const runtimeRegistry = new InMemoryRuntimeRegistry();
    runtimeRegistry.register(adapter);

    const runner = new FleetRunner({
      missionStore,
      auditLog: new InMemoryMissionAuditLog(),
      fleetStore,
      worktreeManager,
      runtimeRegistry,
      repoRoot: repo,
      worktreeRoot: path.join(root, "fleet-worktrees"),
      runValidationGates: async () => [
        { gate: "stub", ok: true, stdout: "", stderr: "" }
      ]
    });

    const fleet = await runner.start({ path: path.join(repo, "docs", "spec.md") }, {
      kind: "home"
    });

    expect(fleet.status).toBe("succeeded");
    expect(fleet.waves).toHaveLength(1);
    expect(fleet.waves[0]?.merged).toBe(true);
    expect(fleet.missionIds).toHaveLength(2);

    // Each lane mission carries its fleet metadata.
    const m0 = await missionStore.get(fleet.missionIds[0]!);
    expect(m0?.fleetRunId).toBe(fleet.id);
    expect(m0?.waveIndex).toBe(0);

    // Integration branch holds the lane outputs.
    const { stdout: log } = await execFileAsync("git", ["log", "--oneline", "--all"], {
      cwd: repo,
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });
    expect(log).toContain("fleet: merge lane S1 from wave 0");
    expect(log).toContain("fleet: merge lane S2 from wave 0");
  }, FLEET_RUNNER_TEST_TIMEOUT_MS);

  it("startDetached returns after run creation while lane execution continues", async () => {
    const root = await makeTempRoot();
    const repo = path.join(root, "repo");
    await initializeRepoWithSpec(repo, ONE_LANE_SPEC);

    const missionStore = new InMemoryMissionStore();
    const fleetStore = new InMemoryFleetStore();
    const worktreeManager = makeManager(repo);
    const terminal = createDeferred();
    const adapter = makeQuickFinishAdapter({
      beforeTerminalEvent: () => terminal.promise
    });
    const runtimeRegistry = new InMemoryRuntimeRegistry();
    runtimeRegistry.register(adapter);

    const runner = new FleetRunner({
      missionStore,
      auditLog: new InMemoryMissionAuditLog(),
      fleetStore,
      worktreeManager,
      runtimeRegistry,
      repoRoot: repo,
      worktreeRoot: path.join(root, "fleet-worktrees"),
      runValidationGates: async () => [
        { gate: "stub", ok: true, stdout: "", stderr: "" }
      ]
    });

    const startPromise = runner.startDetached(
      { path: path.join(repo, "docs", "spec.md") },
      { kind: "home" }
    );
    let fleetRunId: string | null = null;

    try {
      const settledBeforeTerminal = await settlesWithin(startPromise, 2_000);

      expect(settledBeforeTerminal).toBe(true);
      const fleet = await startPromise;
      fleetRunId = fleet.id;
      expect(fleet.status).toBe("running");

      const persisted = await fleetStore.get(fleet.id);
      expect(persisted?.status).toBe("running");

      terminal.resolve();
      await waitForFleetStatus(fleetStore, fleet.id, "succeeded");
      await waitForRunSummary(repo, fleet.id);
    } finally {
      terminal.resolve();
      const fleet = await startPromise.catch(() => null);
      const id = fleetRunId ?? fleet?.id ?? null;
      if (id !== null) {
        await waitForFleetStatus(fleetStore, id, "succeeded").catch(() => undefined);
        await waitForRunSummary(repo, id).catch(() => undefined);
      }
    }
  }, FLEET_RUNNER_TEST_TIMEOUT_MS);

  it("validation failure aborts wave merge and transitions fleet to failed", async () => {
    const root = await makeTempRoot();
    const repo = path.join(root, "repo");
    const spec = TWO_LANE_CHAINED_SPEC.replace(
      /Hard deps on Lane S1\./u,
      "None."
    );
    await initializeRepoWithSpec(repo, spec);

    const missionStore = new InMemoryMissionStore();
    const fleetStore = new InMemoryFleetStore();
    const worktreeManager = makeManager(repo);
    const adapter = makeQuickFinishAdapter();
    const runtimeRegistry = new InMemoryRuntimeRegistry();
    runtimeRegistry.register(adapter);

    const runner = new FleetRunner({
      missionStore,
      auditLog: new InMemoryMissionAuditLog(),
      fleetStore,
      worktreeManager,
      runtimeRegistry,
      repoRoot: repo,
      worktreeRoot: path.join(root, "fleet-worktrees"),
      runValidationGates: async () => [
        { gate: "fake-gate", ok: false, stdout: "", stderr: "boom" }
      ]
    });

    // Validation gates are opt-in (V1: worktrees don't share node_modules,
    // so npx-style gates fail spuriously). Pass runValidation: true to
    // exercise the failure-path semantics this test was written for.
    const fleet = await runner.start(
      { path: path.join(repo, "docs", "spec.md") },
      { kind: "home" },
      { runValidation: true }
    );

    expect(fleet.status).toBe("failed");
    // No waves merged.
    expect(fleet.waves.every((w) => !w.merged)).toBe(true);

    // No integration merge commit.
    const { stdout: log } = await execFileAsync("git", ["log", "--oneline", "--all"], {
      cwd: repo,
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });
    expect(log).not.toContain("fleet: merge lane");
  }, FLEET_RUNNER_TEST_TIMEOUT_MS);

  it("accepts inline spec content (compiler path) and produces same end state", async () => {
    const root = await makeTempRoot();
    const repo = path.join(root, "repo");
    // Bootstrap repo without writing the spec file — runner persists the
    // inline content to .claude/fleets/inline-<ts>.md itself.
    await mkdir(repo, { recursive: true });
    await runGit(repo, ["init"]);
    await runGit(repo, ["-c", "user.name=Andromeda Test", "-c", "user.email=t@e.com", "commit", "--allow-empty", "-m", "init"]);

    const spec = TWO_LANE_CHAINED_SPEC.replace(
      /Hard deps on Lane S1\./u,
      "None."
    );

    const missionStore = new InMemoryMissionStore();
    const fleetStore = new InMemoryFleetStore();
    const worktreeManager = makeManager(repo);
    const adapter = makeQuickFinishAdapter({
      async onSpawn(mission: Mission) {
        if (mission.worktreePath !== null) {
          await mkdir(path.join(mission.worktreePath, "_smoke"), { recursive: true });
          await writeFile(
            path.join(mission.worktreePath, "_smoke", `${mission.laneId}.txt`),
            mission.laneId ?? "",
            "utf8"
          );
        }
      }
    });
    const runtimeRegistry = new InMemoryRuntimeRegistry();
    runtimeRegistry.register(adapter);

    const runner = new FleetRunner({
      missionStore,
      auditLog: new InMemoryMissionAuditLog(),
      fleetStore,
      worktreeManager,
      runtimeRegistry,
      repoRoot: repo,
      worktreeRoot: path.join(root, "fleet-worktrees"),
      runValidationGates: async () => [
        { gate: "stub", ok: true, stdout: "", stderr: "" }
      ]
    });

    const fleet = await runner.start(
      { content: spec, tmpName: "inline-test.md" },
      { kind: "home" }
    );

    expect(fleet.status).toBe("succeeded");
    expect(fleet.waves[0]?.merged).toBe(true);

    // Persisted inline spec lives where the runner wrote it.
    const fs = await import("node:fs/promises");
    const written = await fs.readFile(
      path.join(repo, ".claude", "fleets", "inline-test.md"),
      "utf8"
    );
    expect(written).toContain("## Lane S1");
  }, FLEET_RUNNER_TEST_TIMEOUT_MS);

  it("rejects newProject target with a clear error", async () => {
    const root = await makeTempRoot();
    const repo = path.join(root, "repo");
    await initializeRepoWithSpec(repo, TWO_LANE_CHAINED_SPEC);

    const runner = new FleetRunner({
      missionStore: new InMemoryMissionStore(),
      auditLog: new InMemoryMissionAuditLog(),
      fleetStore: new InMemoryFleetStore(),
      worktreeManager: makeManager(repo),
      runtimeRegistry: new InMemoryRuntimeRegistry(),
      repoRoot: repo,
      worktreeRoot: path.join(root, "fleet-worktrees"),
      runValidationGates: async () => []
    });

    await expect(
      runner.start({ path: path.join(repo, "docs", "spec.md") }, {
        kind: "newProject",
        name: "x",
        repoLocation: "/tmp/x"
      })
    ).rejects.toThrow(/newProject target not implemented/);
  }, FLEET_RUNNER_TEST_TIMEOUT_MS);
});
