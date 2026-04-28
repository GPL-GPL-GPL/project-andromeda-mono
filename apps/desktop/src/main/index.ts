import { existsSync } from "node:fs";
import path from "node:path";

import { app, BrowserWindow } from "electron";

import {
  CatalogIpc,
  createCatalogRefreshService,
  createDefaultCatalogSafetyPolicy,
  createProjectScanner
} from "@andromeda/catalog";
import { SqlJsMemoryGraph, SqlJsVectorStore } from "@andromeda/memory";
import {
  AgentSessionService,
  AndromedaAgentAdapter,
  CompositeProjectPathResolver,
  ExecutionSessionDriver,
  ExecutionRunService,
  ExecutionRunProjectPathResolver,
  FilesystemWorktreeManager,
  FleetCompiler,
  FleetRunner,
  InMemoryRuntimeRegistry,
  LedgerTelemetryProjectionService,
  LedgerMissionAuditLog,
  LegacyExecutionRunMigrator,
  type LegacyExecutionRunParityReport,
  type LegacyExecutionRunUnmigratedRow,
  MissionStoreProjectPathResolver,
  SqlJsExecutionRunStore,
  SqlJsFleetStore,
  SqlJsMissionStore
} from "@andromeda/runtime";
import {
  createActionRepository,
  createCatalogRepository,
  createEventLedger,
  createScanRepository,
  createSelectedStarRepository,
  type EventLedger
} from "@andromeda/shared/db";
import { andromedaAppDataPolicy } from "@andromeda/shared/platform/appDataPolicy";
import type { FleetRun, Mission } from "@andromeda/shared/domain/types";
import {
  createSdkUsageRecorder,
  DefaultCostBudgetService,
  InMemoryUsageRollupService,
  SqliteUsageStore
} from "@andromeda/usage";

import { AppEnvironmentIpc } from "./app/appEnvironmentIpc";
import { isDevelopmentMode, MainWindowFactory } from "./app/createMainWindow";
import { installApplicationMenu } from "./app/devMenu";
import { ExecutionRunIpc } from "./app/executionRunIpc";
import { RuntimeRegistryExecutionNodeSessionPort } from "./app/executionRunSessionPort";
import { FleetIpc } from "./app/fleetIpc";
import { MissionIpc } from "./app/missionIpc";
import { UsageIpc } from "./app/usageIpc";
import {
  UsageAuditReconciler,
  type UsageAuditReconcileResult,
  type UsageProjectionRecordsPort
} from "./app/usageAuditReconciler";
import {
  bootstrapCatalogDatabase,
  bootstrapMemoryDatabase,
  type CatalogDatabaseHandle,
  type MemoryDatabaseHandle
} from "./db";
import { LocalAppDataPathResolver } from "./platform/localAppDataPathResolver";
import { blockInterruptedFleetRuns, MissionCrashRecoveryService } from "./recovery";
import { RetentionSweeper } from "./retention";

// WebGL2-only renderer per ADR 0002. The original WebGPU enablement switches
// (`enable-unsafe-webgpu`, `enable-features=Vulkan,UseSkiaRenderer,WebGPU`,
// `enable-webgpu-developer-features`, `ignore-gpu-blocklist`) are obsolete
// in this build and are intentionally NOT applied here.

const RETENTION_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const LEGACY_EXECUTION_RUN_REPORT_ROW_LIMIT = 20;

class AndromedaElectronApplication {
  private mainWindow: BrowserWindow | null = null;
  private catalogDatabase: CatalogDatabaseHandle | null = null;
  private memoryDatabase: MemoryDatabaseHandle | null = null;
  private memoryGraph: SqlJsMemoryGraph | null = null;
  private memoryVectorStore: SqlJsVectorStore | null = null;
  private retentionSweepTimer: ReturnType<typeof setInterval> | null = null;
  private shutdownHookRegistered = false;
  /**
   * MissionIpc is constructed during `bootstrapServices`, before the main
   * window exists. We capture the instance here so that once the window is
   * created we can inject the BrowserWindow ref for `mission:event` push
   * broadcasts (skills strip live updates).
   */
  private missionIpc: MissionIpc | null = null;
  /**
   * FleetIpc, like MissionIpc, needs the BrowserWindow ref injected
   * post-window-creation so its `fleet:event` push broadcasts can reach
   * the renderer's FleetsTab.
   */
  private fleetIpc: FleetIpc | null = null;

  public async start(): Promise<void> {
    app.setName(andromedaAppDataPolicy.rootDirectoryName);
    await app.whenReady();

    const appDataPathResolver = LocalAppDataPathResolver.fromElectronApp(app);
    await appDataPathResolver.ensureRealms();

    new AppEnvironmentIpc(app, appDataPathResolver).register();

    try {
      await this.bootstrapServices(appDataPathResolver);
    } catch (error) {
      // Service wiring failure should not crash the app — the diagnostic
      // screen still needs to render so the user can see what went wrong.
      console.error("andromedaMain: service bootstrap failed", error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
    }

    const mainWindowFactory = new MainWindowFactory();
    await this.createMainWindow(mainWindowFactory);

    app.on("activate", async () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        await this.createMainWindow(mainWindowFactory);
      }
    });
  }

  private async createMainWindow(
    mainWindowFactory: MainWindowFactory
  ): Promise<void> {
    const mainWindow = await mainWindowFactory.create();
    this.mainWindow = mainWindow;
    if (this.missionIpc !== null) {
      this.missionIpc.setMainWindow(mainWindow);
    }
    if (this.fleetIpc !== null) {
      this.fleetIpc.setMainWindow(mainWindow);
    }
    mainWindow.on("closed", () => {
      if (this.mainWindow === mainWindow) {
        this.mainWindow = null;
      }
      if (this.missionIpc !== null) {
        this.missionIpc.setMainWindow(null);
      }
      if (this.fleetIpc !== null) {
        this.fleetIpc.setMainWindow(null);
      }
    });
  }

  private async bootstrapServices(
    appDataPathResolver: LocalAppDataPathResolver
  ): Promise<void> {
    const handle = await bootstrapCatalogDatabase({ appDataPathResolver });
    this.catalogDatabase = handle;

    const catalogRepository = createCatalogRepository(handle.db);
    const scanRepository = createScanRepository(handle.db);
    const actionRepository = createActionRepository(handle.db);
    const selectedStarRepository = createSelectedStarRepository(handle.db);
    const eventLedger = createEventLedger(handle.db);

    // ---- Catalog (Phase 1) -------------------------------------------------
    const refreshService = createCatalogRefreshService({
      scanner: createProjectScanner(),
      catalogRepository,
      scanRepository
    });

    const allowedRoots = this.deriveDefaultAllowedRoots(appDataPathResolver);
    const catalogIpc = new CatalogIpc({
      catalogRepository,
      actionRepository,
      selectedStarRepository,
      refreshService,
      persistDatabase: () => handle.persist(),
      resolveSafetyPolicy: () => createDefaultCatalogSafetyPolicy(allowedRoots)
    });
    catalogIpc.register();

    // ---- Usage (Phase 6) ---------------------------------------------------
    const usageStore = new SqliteUsageStore(handle.db, () => handle.persist());
    const usageRecorder = createSdkUsageRecorder(usageStore);

    // ---- Mission (Phase 3) -------------------------------------------------
    const missionStore = new SqlJsMissionStore(handle.db, () => handle.persist());
    const missionProjectPathResolver = new MissionStoreProjectPathResolver({
      missionStore,
      catalogRepository
    });
    const executionRunStore = new SqlJsExecutionRunStore(handle.db, () => handle.persist());
    const executionRunProjectPathResolver = new ExecutionRunProjectPathResolver({
      executionRunStore,
      catalogRepository
    });
    const projectPathResolver = new CompositeProjectPathResolver({
      resolvers: [executionRunProjectPathResolver, missionProjectPathResolver]
    });
    const worktreeManager = new FilesystemWorktreeManager(
      appDataPathResolver,
      projectPathResolver
    );
    const auditLog = new LedgerMissionAuditLog(eventLedger, handle.db);
    const executionRunService = new ExecutionRunService({ store: executionRunStore });
    const runtimeRegistry = new InMemoryRuntimeRegistry();
    runtimeRegistry.register(new AndromedaAgentAdapter({ usageRecorder }));
    new ExecutionRunIpc({
      executionRunService,
      auditLog,
      executionSessionDriver: new ExecutionSessionDriver({
        runs: executionRunService,
        agentSessions: new AgentSessionService({ auditLog }),
        nodeSessions: new RuntimeRegistryExecutionNodeSessionPort({ runtimeRegistry })
      }),
      worktreeManager,
      worktreeMerger: worktreeManager
    }).register();

    const missionIpc = new MissionIpc({
      missionStore,
      runtimeRegistry,
      worktreeManager,
      projectPathResolver,
      auditLog,
      catalogRepository,
      persistDatabase: () => handle.persist(),
      // mainWindow is wired in after `createMainWindow` returns. Until then
      // broadcasts no-op (the renderer hasn't subscribed yet anyway).
      mainWindow: null
    });
    missionIpc.register();
    this.missionIpc = missionIpc;

    // ---- Fleet runtime (multi-mission orchestration) ----------------------
    // process.cwd() is unreliable in the Electron main bundle (npm workspace
    // launch puts it at apps/desktop, not the monorepo root). Walk up from
    // __dirname looking for .git instead — that's the actual repo root.
    const repoRoot = findRepoRoot(__dirname) ?? process.cwd();
    // Lane worktrees MUST live OUTSIDE repoRoot. If nested inside, git's
    // path-walk-up resolution from a lane's cwd silently targets the parent
    // repo (commitTurn captures parent's untracked files, lands them on
    // parent's HEAD = the integration branch, agent's intended files
    // never get committed to the lane branch). Bug found 2026-04-28 smoke.
    // Mirrors FilesystemWorktreeManager.computeWorktreeRoot's sibling-of-
    // projects pattern.
    const fleetWorktreeRoot = path.join(
      path.dirname(repoRoot),
      "..",
      "andromeda-worktrees",
      path.basename(repoRoot),
      "fleet"
    );
    console.log(
      `andromedaMain: fleet repoRoot=${repoRoot} worktreeRoot=${fleetWorktreeRoot}`
    );
    const fleetStore = new SqlJsFleetStore(handle.db, () => handle.persist());
    const fleetRunner = new FleetRunner({
      missionStore,
      auditLog,
      fleetStore,
      worktreeManager,
      runtimeRegistry,
      repoRoot,
      worktreeRoot: fleetWorktreeRoot
    });
    const fleetCompiler = new FleetCompiler({
      repoRoot
    });
    const fleetIpc = new FleetIpc({
      fleetRunner,
      fleetStore,
      missionStore,
      fleetCompiler,
      mainWindow: null
    });
    fleetIpc.register();
    this.fleetIpc = fleetIpc;

    // ---- Phase 7: crash recovery (sub-task 107) ----------------------------
    // Detect missions left in `running`/`planned` from a previous app
    // process. Default policy transitions them to `blocked` with the crash
    // reason so the user can resume from the renderer.
    const crashRecoveryService = new MissionCrashRecoveryService({
      missionStore,
      runtimeRegistry,
      worktreeManager,
      auditLog,
      eventLedger
    });
    try {
      const interrupted = await crashRecoveryService.detectCrashes();
      for (const record of interrupted) {
        const result = await crashRecoveryService.recover(record.defaultDecision);
        console.log(
          `andromedaMain: crash-recovery decision applied — mission=${result.missionId} action=${result.action} nextStatus=${result.nextStatus}`
        );
      }
      const catalogEntries = await catalogRepository.list();
      const cleanedOrphans = await crashRecoveryService.cleanupOrphanedWorktrees(
        catalogEntries
      );
      if (cleanedOrphans.length > 0) {
        console.log(
          `andromedaMain: crash-recovery cleaned ${cleanedOrphans.length} orphaned worktree(s)`
        );
      }
    } catch (error) {
      console.error("andromedaMain: crash recovery failed (continuing boot)", error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
    }

    try {
      const blockedFleetCount = await blockInterruptedFleetRuns({
        fleetStore,
        eventLedger,
        persistDatabase: () => handle.persist()
      });
      if (blockedFleetCount > 0) {
        console.log(
          `andromedaMain: fleet crash-recovery blocked ${blockedFleetCount} interrupted run(s)`
        );
      }
    } catch (error) {
      console.error("andromedaMain: fleet crash recovery failed (continuing boot)", error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
    }

    try {
      const legacyExecutionRunMigrator = new LegacyExecutionRunMigrator({
        store: executionRunStore,
        service: executionRunService
      });
      const backfill = await this.backfillLegacyExecutionRuns({
        migrator: legacyExecutionRunMigrator,
        missionStore,
        fleetStore
      });
      if (
        backfill.missionRuns > 0 ||
        backfill.fleetRuns > 0 ||
        backfill.skippedFleets > 0 ||
        backfill.remainingSkippedRows > 0
      ) {
        console.log(
          `andromedaMain: execution-run backfill mirrored missions=${backfill.missionRuns} fleets=${backfill.fleetRuns} skippedFleets=${backfill.skippedFleets} remainingSkippedRows=${backfill.remainingSkippedRows}`
        );
      }
    } catch (error) {
      console.error("andromedaMain: execution-run backfill failed (continuing boot)", error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
    }

    try {
      const projectionRecords = this.createUsageProjectionRecords(eventLedger);
      const result = await this.reconcileUsageAudit({
        auditLog,
        usageStore,
        ...(projectionRecords !== null ? { projectionRecords } : {})
      });
      this.logUsageAuditReconciliation(result);
    } catch (error) {
      console.error("andromedaMain: usage audit reconciliation failed (continuing boot)", error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
    }

    const rollupService = new InMemoryUsageRollupService();
    const costBudgetService = new DefaultCostBudgetService();
    const usageIpc = new UsageIpc({
      usageStore,
      rollupService,
      costBudgetService
    });
    usageIpc.register();

    // ---- Phase 7: artifact retention (sub-task 109) ------------------------
    // Wire a sweeper across worktrees, audit log, and usage events. Run once
    // at boot then every 24h. The interval handle is torn down on
    // `before-quit` so a clean exit doesn't leave a dangling timer.
    const retentionSweeper = new RetentionSweeper({
      missionStore,
      worktreeManager,
      auditLog,
      usageStore,
      ledgerAuditLog: auditLog
    });
    try {
      const initialResult = await retentionSweeper.sweep();
      console.log(
        `andromedaMain: retention sweep — worktrees=${initialResult.counts.worktreesRemoved} audit=${initialResult.counts.auditEntriesRemoved} usage=${initialResult.counts.usageEventsRemoved}`
      );
    } catch (error) {
      console.error("andromedaMain: initial retention sweep failed", error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
    }
    this.retentionSweepTimer = setInterval(() => {
      retentionSweeper.sweep().catch((error) => {
        console.error("andromedaMain: scheduled retention sweep failed", error);
        if (error instanceof Error && error.stack !== undefined) {
          console.error(error.stack);
        }
      });
    }, RETENTION_SWEEP_INTERVAL_MS);
    if (typeof this.retentionSweepTimer.unref === "function") {
      this.retentionSweepTimer.unref();
    }

    // ---- Memory (Phase 5) --------------------------------------------------
    // Open the sql.js Database for the memory realm at app-ready, apply the
    // schema migrations, and instantiate the graph + vector store. Failures
    // here do not crash boot — the renderer will fall back to in-memory
    // implementations until the next launch.
    try {
      const memoryHandle = await bootstrapMemoryDatabase({ appDataPathResolver });
      this.memoryDatabase = memoryHandle;
      this.memoryGraph = new SqlJsMemoryGraph(memoryHandle.db);
      this.memoryVectorStore = new SqlJsVectorStore(memoryHandle.db);
    } catch (error) {
      console.error(
        "andromedaMain: memory database bootstrap failed",
        error instanceof Error ? error.stack ?? error.message : error
      );
    }

    // Install the application menu with dev shortcuts (Reset Onboarding,
    // Open AppData Folder, Refresh Catalog, DevTools, etc.). Production
    // builds get the same menu without the dev-only items.
    installApplicationMenu({
      catalogRepository,
      appDataPathResolver,
      persistDatabase: () => handle.persist(),
      getMainWindow: () => this.mainWindow,
      isDevelopment: isDevelopmentMode()
    });

    if (!this.shutdownHookRegistered) {
      app.on("before-quit", () => {
        void this.shutdownServices();
      });
      this.shutdownHookRegistered = true;
    }
  }

  private async shutdownServices(): Promise<void> {
    if (this.retentionSweepTimer !== null) {
      try {
        clearInterval(this.retentionSweepTimer);
      } catch (error) {
        console.error("andromedaMain: failed to clear retention sweep timer", error);
      }
      this.retentionSweepTimer = null;
    }

    if (this.catalogDatabase !== null) {
      try {
        await this.catalogDatabase.persist();
      } catch (error) {
        console.error("andromedaMain: catalog persist on shutdown failed", error);
      } finally {
        try {
          this.catalogDatabase.close();
        } catch (error) {
          console.error("andromedaMain: catalog close on shutdown failed", error);
        }
        this.catalogDatabase = null;
      }
    }

    if (this.memoryDatabase !== null) {
      try {
        await this.memoryDatabase.persist();
      } catch (error) {
        console.error("andromedaMain: memory persist on shutdown failed", error);
      } finally {
        try {
          this.memoryDatabase.close();
        } catch (error) {
          console.error("andromedaMain: memory close on shutdown failed", error);
        }
        this.memoryDatabase = null;
        this.memoryGraph = null;
        this.memoryVectorStore = null;
      }
    }
  }

  private async backfillLegacyExecutionRuns(input: {
    readonly migrator: LegacyExecutionRunMigrator;
    readonly missionStore: SqlJsMissionStore;
    readonly fleetStore: SqlJsFleetStore;
  }): Promise<{
    readonly missionRuns: number;
    readonly fleetRuns: number;
    readonly skippedFleets: number;
    readonly remainingSkippedRows: number;
  }> {
    const missions = await input.missionStore.list({});
    const fleets = await input.fleetStore.list();
    let missionRuns = 0;
    let fleetRuns = 0;
    let skippedFleets = 0;
    let afterReport: LegacyExecutionRunParityReport | null = null;

    await this.reportLegacyExecutionRunCoverage({
      stage: "before-backfill",
      migrator: input.migrator,
      missions,
      fleetRuns: fleets
    });

    try {
      for (const mission of missions) {
        if (mission.fleetRunId !== undefined) {
          continue;
        }
        await input.migrator.migrateMission(mission);
        missionRuns += 1;
      }

      for (const fleet of fleets) {
        const fleetMissions = missions.filter((mission) =>
          missionBelongsToFleet(mission, fleet.id, fleet.missionIds)
        );
        try {
          await input.migrator.migrateFleetRun({
            fleetRun: fleet,
            missions: fleetMissions
          });
          fleetRuns += 1;
        } catch (error) {
          skippedFleets += 1;
          console.error(
            `andromedaMain: execution-run backfill skipped fleet ${fleet.id}`,
            error
          );
        }
      }
    } finally {
      afterReport = await this.reportLegacyExecutionRunCoverage({
        stage: "after-backfill",
        migrator: input.migrator,
        missions,
        fleetRuns: fleets
      });
    }

    return {
      missionRuns,
      fleetRuns,
      skippedFleets,
      remainingSkippedRows: afterReport?.unmigratedRows.length ?? 0
    };
  }

  private createUsageProjectionRecords(
    eventLedger: EventLedger
  ): UsageProjectionRecordsPort | null {
    try {
      return new LedgerTelemetryProjectionService({ ledger: eventLedger });
    } catch (error) {
      console.error(
        "andromedaMain: usage telemetry projection wiring failed; using legacy audit log reconciliation",
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      return null;
    }
  }

  private async reconcileUsageAudit(input: {
    readonly auditLog: LedgerMissionAuditLog;
    readonly usageStore: SqliteUsageStore;
    readonly projectionRecords?: UsageProjectionRecordsPort;
  }): Promise<UsageAuditReconcileResult> {
    if (input.projectionRecords === undefined) {
      return new UsageAuditReconciler({
        auditLog: input.auditLog,
        usageStore: input.usageStore
      }).reconcile();
    }

    try {
      return await new UsageAuditReconciler({
        auditLog: input.auditLog,
        projectionRecords: input.projectionRecords,
        usageStore: input.usageStore
      }).reconcile();
    } catch (error) {
      console.error(
        "andromedaMain: usage telemetry projection reconciliation failed; falling back to legacy audit log",
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      return new UsageAuditReconciler({
        auditLog: input.auditLog,
        usageStore: input.usageStore
      }).reconcile();
    }
  }

  private logUsageAuditReconciliation(result: UsageAuditReconcileResult): void {
    const preparedUsageEvents =
      result.usageEventsPrepared + result.toolCallEventsPrepared;
    const projectionRecordsScanned = result.projectionRecordsScanned ?? 0;
    if (preparedUsageEvents === 0 && projectionRecordsScanned === 0) {
      return;
    }

    console.log(
      `andromedaMain: usage audit reconciliation - auditEntries=${result.auditEntriesScanned} projectionRecords=${projectionRecordsScanned} projectionUsageRecords=${result.projectionRecordsMatched ?? 0} sdkTurns=${result.turnEndEntriesMatched} toolCalls=${result.toolCallEntriesMatched} usageEvents=${preparedUsageEvents} missingTelemetry=${result.missingTelemetryFallbacks}`
    );
  }

  private async reportLegacyExecutionRunCoverage(input: {
    readonly stage: "before-backfill" | "after-backfill";
    readonly migrator: LegacyExecutionRunMigrator;
    readonly missions: readonly Mission[];
    readonly fleetRuns: readonly FleetRun[];
  }): Promise<LegacyExecutionRunParityReport | null> {
    try {
      const report = await input.migrator.summarizeLegacyCoverage({
        missions: input.missions,
        fleetRuns: input.fleetRuns
      });
      this.logLegacyExecutionRunCoverage(input.stage, report);
      return report;
    } catch (error) {
      console.error(
        `andromedaMain: execution-run legacy coverage ${input.stage} failed (continuing boot)`,
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      return null;
    }
  }

  private logLegacyExecutionRunCoverage(
    stage: "before-backfill" | "after-backfill",
    report: LegacyExecutionRunParityReport
  ): void {
    const skippedLabel = stage === "after-backfill" ? "skipped" : "unmigrated";
    console.log(
      `andromedaMain: execution-run legacy coverage ${stage} missions=${this.formatLegacyCoverageSummary(report.missionCoverage)} fleets=${this.formatLegacyCoverageSummary(report.fleetRunCoverage)} ${skippedLabel}Rows=${report.unmigratedRows.length} warnings=${report.warnings.length}`
    );

    for (const row of report.unmigratedRows.slice(
      0,
      LEGACY_EXECUTION_RUN_REPORT_ROW_LIMIT
    )) {
      console.log(
        `andromedaMain: execution-run legacy ${skippedLabel} ${stage} ${this.formatLegacyUnmigratedRow(row)}`
      );
    }
    const omittedRows =
      report.unmigratedRows.length - LEGACY_EXECUTION_RUN_REPORT_ROW_LIMIT;
    if (omittedRows > 0) {
      console.log(
        `andromedaMain: execution-run legacy ${skippedLabel} ${stage} omittedRows=${omittedRows}`
      );
    }

    for (const warning of report.warnings.slice(
      0,
      LEGACY_EXECUTION_RUN_REPORT_ROW_LIMIT
    )) {
      console.warn(
        `andromedaMain: execution-run legacy warning ${stage} fleetRunId=${warning.fleetRunId} ${warning.message}`
      );
    }
    const omittedWarnings =
      report.warnings.length - LEGACY_EXECUTION_RUN_REPORT_ROW_LIMIT;
    if (omittedWarnings > 0) {
      console.warn(
        `andromedaMain: execution-run legacy warning ${stage} omittedWarnings=${omittedWarnings}`
      );
    }
  }

  private formatLegacyCoverageSummary(summary: {
    readonly total: number;
    readonly migrated: number;
    readonly unmigrated: number;
  }): string {
    return `${summary.migrated}/${summary.total} migrated (${summary.unmigrated} unmigrated)`;
  }

  private formatLegacyUnmigratedRow(row: LegacyExecutionRunUnmigratedRow): string {
    const details = [`kind=${row.kind}`, `id=${row.id}`, `reason=${row.reason}`];
    if (row.fleetRunId !== undefined) {
      details.push(`fleetRunId=${row.fleetRunId}`);
    }
    if (row.missingMissionIds !== undefined && row.missingMissionIds.length > 0) {
      details.push(`missingMissionIds=${row.missingMissionIds.join(",")}`);
    }
    if (row.validationError !== undefined) {
      details.push(`validationError=${row.validationError}`);
    }
    return details.join(" ");
  }

  private deriveDefaultAllowedRoots(
    appDataPathResolver: LocalAppDataPathResolver
  ): readonly string[] {
    // Phase 1 default: allow folders under the user's home directory plus the
    // Andromeda app-data root (so worktree manifests and history files remain
    // operable). Round 4+ will replace this with a settings-driven list.
    const home = app.getPath("home");
    return [
      home,
      path.join(home, "projects"),
      path.join(home, "Documents"),
      appDataPathResolver.rootPath
    ];
  }
}

/**
 * Walk upward from `start` looking for a `.git` directory or file (the
 * latter for git worktrees). Returns the path containing it, or null if
 * we hit the filesystem root without finding one.
 *
 * Used to resolve the monorepo root for fleet operations — process.cwd()
 * is unreliable in the Electron main bundle because npm workspaces launch
 * with cwd at the workspace dir, not the root.
 */
function findRepoRoot(start: string): string | null {
  let dir = path.resolve(start);
  while (true) {
    if (existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function missionBelongsToFleet(
  mission: Mission,
  fleetRunId: string,
  fleetMissionIds: readonly string[]
): boolean {
  return mission.fleetRunId === fleetRunId || fleetMissionIds.includes(mission.id);
}

void new AndromedaElectronApplication().start();

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
