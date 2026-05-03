import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type ReactElement,
  type ReactNode
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type {
  FleetTarget,
  ProjectCatalogEntry
} from "@andromeda/shared/domain/types";
import type {
  ExecutionRunCreateFleetRunFromPlanRequestPayload,
  ExecutionRunFleetCompileLanePreview
} from "@andromeda/shared/ipc/executionRunChannels";
import type { WorkflowAtlas3dSceneInput } from "@andromeda/renderer";

import { buildWorkflowAtlasInputFromFleetPlan } from "./workflowAtlasDynamicData";

type Mode = "input" | "compiling" | "preview" | "launching";
type TargetMode = "home" | "project" | "newProject";

const ANDROMEDA_HOME_TARGET_STAR_ID = "andromeda-home";

interface CompileSnapshot {
  readonly specMarkdown: string;
  readonly specPath: string;
  readonly lanesPreview: readonly ExecutionRunFleetCompileLanePreview[];
  readonly promptVersion: string;
}

export interface FleetOrchestratorProps {
  readonly catalog: readonly ProjectCatalogEntry[];
  readonly catalogRoot?: string;
  readonly composerStarId: string | null;
  readonly onLaunched: (result: FleetLaunchResult) => void;
  readonly onWorkflowAtlasInputChange?: (input: WorkflowAtlas3dSceneInput | null) => void;
}

export type FleetLaunchResult =
  | { readonly kind: "executionRun"; readonly id: string }
  | { readonly kind: "fleetRun"; readonly id: string };

/**
 * Three-step wizard mounted inside the fleets panel:
 *   1. input    — prose textarea + .md upload + target picker
 *   2. compiling — spinner while fleet:compile runs
 *   3. preview   — wave map of compiled lanes + [Launch fleet] / [Edit]
 *   4. launching — hand-off back to parent via onLaunched
 *
 * Compiler step is a transient backend call (V1). Auth is reused from the
 * Anthropic SDK's cached `claude /login` token; no UI for it.
 */
export function FleetOrchestrator(props: FleetOrchestratorProps): ReactElement {
  const executionRunApi =
    typeof window !== "undefined" ? window.andromeda?.executionRun : undefined;
  const apiAvailable =
    executionRunApi !== undefined &&
    typeof executionRunApi.compileFleetPlan === "function" &&
    typeof executionRunApi.parseFleetPlan === "function" &&
    typeof executionRunApi.createFleetRunFromPlan === "function";

  const [mode, setMode] = useState<Mode>("input");
  const [prose, setProse] = useState<string>("");
  const [uploadedName, setUploadedName] = useState<string | null>(null);
  const [targetMode, setTargetMode] = useState<TargetMode>(
    props.composerStarId === null ? "home" : "project"
  );
  const [targetStarId, setTargetStarId] = useState<string>(
    props.composerStarId ?? ""
  );
  const [newProjectName, setNewProjectName] = useState<string>("");
  const [newProjectRepoLocation, setNewProjectRepoLocation] = useState<string>(
    props.catalogRoot ?? ""
  );
  const [compileResult, setCompileResult] = useState<CompileSnapshot | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [specViewerOpen, setSpecViewerOpen] = useState<boolean>(false);

  const projectOptions = useMemo(
    () =>
      props.catalog
        .filter((p) => p.lifecycle !== "dormant")
        .map((p) => ({ id: p.id, label: p.name })),
    [props.catalog]
  );

  useEffect(() => {
    if (props.composerStarId === null) {
      return;
    }
    setTargetMode("project");
    setTargetStarId(props.composerStarId);
  }, [props.composerStarId]);

  const handleUpload = useCallback(
    (e: ChangeEvent<HTMLInputElement>): void => {
      const file = e.currentTarget.files?.[0];
      if (file === undefined) return;
      const reader = new FileReader();
      reader.onload = (): void => {
        const text = typeof reader.result === "string" ? reader.result : "";
        setProse(text);
        setUploadedName(file.name);
      };
      reader.onerror = (): void => {
        setErrorBanner(`Failed to read ${file.name}: ${reader.error?.message ?? "unknown error"}`);
      };
      reader.readAsText(file);
    },
    []
  );

  const buildTarget = useCallback((): FleetTarget | null => {
    if (targetMode === "home") return { kind: "home" };
    if (targetMode === "newProject") {
      const name = newProjectName.trim();
      const repoLocation = newProjectRepoLocation.trim();
      if (name.length === 0) {
        setErrorBanner("Enter a project name before compiling.");
        return null;
      }
      if (repoLocation.length === 0) {
        setErrorBanner("Enter a parent folder before compiling.");
        return null;
      }
      return { kind: "newProject", name, repoLocation };
    }
    if (targetStarId.trim().length === 0) {
      setErrorBanner("Pick a project before compiling.");
      return null;
    }
    return { kind: "project", starId: targetStarId };
  }, [newProjectName, newProjectRepoLocation, targetMode, targetStarId]);

  const handleCompile = useCallback(async (): Promise<void> => {
    if (!apiAvailable) {
      setErrorBanner("ExecutionRun fleet planning is not exposed by the preload bundle.");
      return;
    }
    if (prose.trim().length === 0) {
      setErrorBanner("Type a description or upload a plan markdown first.");
      return;
    }
    if (buildTarget() === null) return;

    setErrorBanner(null);
    setMode("compiling");

    const res = await window.andromeda.executionRun.compileFleetPlan({ prose: prose.trim() });
    if (!res.ok) {
      setErrorBanner(`Compile IPC failed: ${res.error}`);
      setMode("input");
      return;
    }
    const data = res.data;
    if (!data.ok) {
      setErrorBanner(
        `Compiler output did not parse: ${data.error}` +
          (data.parseErrorLine !== undefined ? ` (line ${data.parseErrorLine})` : "")
      );
      setCompileResult({
        specMarkdown: data.specMarkdown,
        specPath: "",
        lanesPreview: [],
        promptVersion: data.promptVersion
      });
      props.onWorkflowAtlasInputChange?.(
        buildWorkflowAtlasInputFromFleetPlan({
          lanes: [],
          versionId: data.promptVersion
        })
      );
      setSpecViewerOpen(true);
      setMode("preview");
      return;
    }
    setCompileResult({
      specMarkdown: data.specMarkdown,
      specPath: data.specPath,
      lanesPreview: data.lanesPreview,
      promptVersion: data.promptVersion
    });
    props.onWorkflowAtlasInputChange?.(
      buildWorkflowAtlasInputFromFleetPlan({
        lanes: data.lanesPreview,
        versionId: data.promptVersion
      })
    );
    setMode("preview");
  }, [apiAvailable, prose, buildTarget, props]);

  const launchWavesByIndex = useMemo(() => {
    if (compileResult === null) {
      return [] as Array<readonly ExecutionRunFleetCompileLanePreview[]>;
    }
    return buildFleetPreviewWaves(compileResult.lanesPreview);
  }, [compileResult]);

  const handleLaunch = useCallback(async (): Promise<void> => {
    if (!apiAvailable || compileResult === null) return;
    const target = buildTarget();
    if (target === null) return;
    if (compileResult.lanesPreview.length === 0) {
      setErrorBanner("Cannot launch: compiler output did not parse into any lanes.");
      return;
    }
    const nativeTargetStarId = resolveFleetTargetStarId(target, props.composerStarId);

    setMode("launching");
    setErrorBanner(null);
    const payload = buildExecutionRunFleetLaunchPayload({
      title: compileResult.specPath === "" ? "Compiled fleet" : shortPath(compileResult.specPath),
      target,
      ...(nativeTargetStarId !== undefined ? { targetStarId: nativeTargetStarId } : {}),
      specPath: compileResult.specPath,
      lanes: compileResult.lanesPreview,
      waves: launchWavesByIndex.map((wave, index) => ({
        index,
        laneIds: wave.map((lane) => lane.id)
      }))
    });
    const res = await window.andromeda.executionRun.createFleetRunFromPlan(payload);
    if (!res.ok) {
      setErrorBanner(`Launch failed: ${res.error}`);
      setMode("preview");
      return;
    }
    props.onLaunched({ kind: "executionRun", id: res.data.run.id });
    // Reset for the next compose cycle.
    setProse("");
    setUploadedName(null);
    setCompileResult(null);
    setSpecViewerOpen(false);
    setMode("input");
  }, [apiAvailable, compileResult, buildTarget, props, launchWavesByIndex]);

  const handleEdit = useCallback((): void => {
    setMode("input");
    setSpecViewerOpen(false);
  }, []);

  const handleSpecSaved = useCallback(
    (
      nextMarkdown: string,
      nextLanes: readonly ExecutionRunFleetCompileLanePreview[]
    ) => {
      setCompileResult((prev) =>
        prev === null
          ? prev
          : { ...prev, specMarkdown: nextMarkdown, lanesPreview: nextLanes }
      );
      props.onWorkflowAtlasInputChange?.(
        buildWorkflowAtlasInputFromFleetPlan({
          lanes: nextLanes,
          ...(compileResult?.promptVersion === undefined
            ? {}
            : { versionId: compileResult.promptVersion })
        })
      );
    },
    [compileResult?.promptVersion, props]
  );

  const wavesByIndex = useMemo(() => {
    if (compileResult === null) {
      return [] as Array<readonly ExecutionRunFleetCompileLanePreview[]>;
    }
    // Compute a simple wave layout from depends_on. Topologically group:
    // wave[i] = lanes whose deps all sit in waves < i.
    const lanes = compileResult.lanesPreview;
    const remaining = new Set(lanes.map((l) => l.id));
    const placed = new Set<string>();
    const waves: ExecutionRunFleetCompileLanePreview[][] = [];
    while (remaining.size > 0) {
      const current = lanes.filter(
        (l) =>
          remaining.has(l.id) && l.dependsOn.every((d) => placed.has(d))
      );
      if (current.length === 0) {
        // cycle or unresolved dep — bail with whatever's left as the final wave
        waves.push(lanes.filter((l) => remaining.has(l.id)));
        break;
      }
      waves.push(current);
      for (const l of current) {
        remaining.delete(l.id);
        placed.add(l.id);
      }
    }
    return waves;
  }, [compileResult]);

  if (!apiAvailable) {
    return (
      <section style={ROOT_STYLE} aria-label="Fleet deployment unavailable">
        <h2 style={SECTION_HEADING_STYLE}>Fleet deployment unavailable</h2>
        <p style={ERROR_STYLE}>
          window.andromeda.executionRun fleet planning was not exposed by the preload bundle. Restart
          npm run dev to refresh the preload.
        </p>
      </section>
    );
  }

  return (
    <section style={ROOT_STYLE} aria-label="Fleet deployment">
      <header style={HEADER_STYLE}>
        <h2 style={SECTION_HEADING_STYLE}>Fleet deployment</h2>
        <p style={SUBTITLE_STYLE}>
          Describe what you want built. The compiler turns it into a parallel
          plan; you approve, then the runner deploys it.
        </p>
      </header>

      {errorBanner !== null ? (
        <p style={ERROR_STYLE} role="alert" data-component="andromeda-fleet-orchestrator-error">
          {errorBanner}
        </p>
      ) : null}

      {(mode === "input" || mode === "compiling") ? (
        <div style={INPUT_BLOCK_STYLE}>
          <label style={FIELD_LABEL_STYLE}>
            <span>Describe the project (or paste an existing plan)</span>
            <textarea
              value={prose}
              onChange={(e) => setProse(e.currentTarget.value)}
              placeholder="e.g. Build a hello-world greeter at apps/desktop/src/renderer/app/_smoke/greeter.ts that exports greet(name). Then create a consumer at _smoke/consumer.ts that imports it."
              rows={8}
              disabled={mode === "compiling"}
              style={TEXTAREA_STYLE}
              data-testid="fleet-orchestrator-prose"
            />
          </label>
          <label style={FIELD_LABEL_STYLE}>
            <span>Or upload a plan markdown</span>
            <input
              type="file"
              accept=".md,.txt"
              onChange={handleUpload}
              disabled={mode === "compiling"}
              style={FILE_INPUT_STYLE}
            />
            {uploadedName !== null ? (
              <span style={UPLOAD_HINT_STYLE}>Loaded: {uploadedName}</span>
            ) : null}
          </label>
          <div style={RADIO_ROW_STYLE} role="radiogroup" aria-label="Fleet target">
            <label style={RADIO_LABEL_STYLE}>
              <input
                type="radio"
                name="orchestrator-target"
                value="home"
                checked={targetMode === "home"}
                onChange={() => setTargetMode("home")}
                disabled={mode === "compiling"}
              />
              <span>Home base</span>
            </label>
            <label style={RADIO_LABEL_STYLE}>
              <input
                type="radio"
                name="orchestrator-target"
                value="project"
                checked={targetMode === "project"}
                onChange={() => setTargetMode("project")}
                disabled={mode === "compiling"}
              />
              <span>Project</span>
            </label>
            <label style={RADIO_LABEL_STYLE}>
              <input
                type="radio"
                name="orchestrator-target"
                value="newProject"
                checked={targetMode === "newProject"}
                onChange={() => setTargetMode("newProject")}
                disabled={mode === "compiling"}
              />
              <span>New project</span>
            </label>
          </div>
          {targetMode === "project" ? (
            <label style={FIELD_LABEL_STYLE}>
              <span>Pick a project</span>
              <select
                value={targetStarId}
                onChange={(e) => setTargetStarId(e.currentTarget.value)}
                style={INPUT_STYLE}
                disabled={mode === "compiling"}
              >
                <option value="">Select...</option>
                {projectOptions.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {targetMode === "newProject" ? (
            <>
              <label style={FIELD_LABEL_STYLE}>
                <span>Project name</span>
                <input
                  type="text"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.currentTarget.value)}
                  style={INPUT_STYLE}
                  disabled={mode === "compiling"}
                />
              </label>
              <label style={FIELD_LABEL_STYLE}>
                <span>Parent folder</span>
                <input
                  type="text"
                  value={newProjectRepoLocation}
                  onChange={(e) => setNewProjectRepoLocation(e.currentTarget.value)}
                  style={INPUT_STYLE}
                  disabled={mode === "compiling"}
                />
              </label>
            </>
          ) : null}
          <button
            type="button"
            onClick={handleCompile}
            disabled={mode === "compiling"}
            style={BUTTON_STYLE}
            data-testid="fleet-orchestrator-compile"
          >
            {mode === "compiling" ? "Compiling..." : "Compile"}
          </button>
        </div>
      ) : null}

      {mode === "preview" && compileResult !== null ? (
        <div style={PREVIEW_BLOCK_STYLE} data-testid="fleet-orchestrator-preview">
          <h3 style={SUBHEADING_STYLE}>
            Parallel plan preview ({compileResult.lanesPreview.length} lane
            {compileResult.lanesPreview.length === 1 ? "" : "s"} across{" "}
            {wavesByIndex.length} wave{wavesByIndex.length === 1 ? "" : "s"})
          </h3>
          {wavesByIndex.length > 0 ? (
            <ol style={WAVE_LIST_STYLE}>
              {wavesByIndex.map((laneList, waveIdx) => (
                <li key={waveIdx} style={WAVE_BLOCK_STYLE}>
                  <h4 style={WAVE_HEADING_STYLE}>Wave {waveIdx}</h4>
                  <ul style={LANE_LIST_STYLE}>
                    {laneList.map((lane) => (
                      <li key={lane.id} style={LANE_CARD_STYLE}>
                        <strong>{lane.id}</strong>
                        <span style={LANE_TITLE_STYLE}>{lane.title}</span>
                        {lane.ownedPaths.length > 0 ? (
                          <span style={LANE_PATHS_STYLE}>
                            owns: {lane.ownedPaths.slice(0, 3).join(", ")}
                            {lane.ownedPaths.length > 3 ? "..." : ""}
                          </span>
                        ) : null}
                        {lane.dependsOn.length > 0 ? (
                          <span style={LANE_DEPS_STYLE}>
                            deps: {lane.dependsOn.join(", ")}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          ) : (
            <p style={EMPTY_HINT_STYLE}>
              Compiler output did not parse — see raw markdown below.
            </p>
          )}
          <button
            type="button"
            onClick={() => setSpecViewerOpen(true)}
            style={LINK_BUTTON_STYLE}
          >
            Open spec viewer (download · edit · re-parse)
          </button>
          <div style={ACTION_ROW_STYLE}>
            <button
              type="button"
              onClick={handleLaunch}
              disabled={compileResult.lanesPreview.length === 0}
              style={BUTTON_STYLE}
              data-testid="fleet-orchestrator-launch"
            >
              Launch fleet
            </button>
            <button type="button" onClick={handleEdit} style={SECONDARY_BUTTON_STYLE}>
              Edit prose &amp; re-compile
            </button>
          </div>
          <p style={META_STYLE}>
            Compiler prompt version {compileResult.promptVersion}
            {compileResult.specPath !== "" ? ` · saved at ${compileResult.specPath}` : ""}
          </p>
        </div>
      ) : null}

      {mode === "launching" ? (
        <p style={EMPTY_HINT_STYLE}>Launching fleet...</p>
      ) : null}

      {specViewerOpen && compileResult !== null ? (
        <SpecViewerModal
          initialMarkdown={compileResult.specMarkdown}
          specPath={compileResult.specPath}
          promptVersion={compileResult.promptVersion}
          onClose={() => setSpecViewerOpen(false)}
          onSaved={handleSpecSaved}
        />
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// SpecViewerModal — pop-up viewer/editor for the compiled fleet-spec
// ---------------------------------------------------------------------------

export interface BuildExecutionRunFleetLaunchPayloadInput {
  readonly title: string;
  readonly target: FleetTarget;
  readonly targetStarId?: string;
  readonly specPath: string;
  readonly lanes: readonly ExecutionRunFleetCompileLanePreview[];
  readonly waves: readonly { readonly index: number; readonly laneIds: readonly string[] }[];
}

export function buildExecutionRunFleetLaunchPayload(
  input: BuildExecutionRunFleetLaunchPayloadInput
): ExecutionRunCreateFleetRunFromPlanRequestPayload {
  return {
    title: input.title,
    target: input.target,
    ...(input.targetStarId !== undefined ? { targetStarId: input.targetStarId } : {}),
    plan: {
      specPath: input.specPath,
      lanes: input.lanes.map((lane) => ({
        id: lane.id,
        title: lane.title,
        dependsOn: lane.dependsOn,
        softDeps: lane.softDeps,
        ownedPaths: lane.ownedPaths,
        agentBrief: lane.agentBrief,
        rawScope: lane.rawScope,
        sourceLine: lane.sourceLine,
        ...(lane.modelSelection !== undefined ? { modelSelection: lane.modelSelection } : {})
      })),
      waves: input.waves
    }
  };
}

export function buildFleetPreviewWaves(
  lanes: readonly ExecutionRunFleetCompileLanePreview[]
): Array<readonly ExecutionRunFleetCompileLanePreview[]> {
  const remaining = new Set(lanes.map((lane) => lane.id));
  const placed = new Set<string>();
  const waves: ExecutionRunFleetCompileLanePreview[][] = [];
  while (remaining.size > 0) {
    const current = lanes.filter(
      (lane) =>
        remaining.has(lane.id) &&
        lane.dependsOn.every((dependency) => placed.has(dependency))
    );
    if (current.length === 0) {
      waves.push(lanes.filter((lane) => remaining.has(lane.id)));
      break;
    }
    waves.push(current);
    for (const lane of current) {
      remaining.delete(lane.id);
      placed.add(lane.id);
    }
  }
  return waves;
}

export function resolveFleetTargetStarId(
  target: FleetTarget,
  composerStarId: string | null
): string | undefined {
  void composerStarId;
  switch (target.kind) {
    case "project":
      return target.starId;
    case "home":
      return ANDROMEDA_HOME_TARGET_STAR_ID;
    case "newProject":
      return undefined;
  }
}

function shortPath(value: string): string {
  const parts = value.split(/[/\\]/u);
  return parts.length <= 2 ? value : parts.slice(-2).join("/");
}

interface SpecViewerModalProps {
  readonly initialMarkdown: string;
  readonly specPath: string;
  readonly promptVersion: string;
  readonly onClose: () => void;
  readonly onSaved: (
    nextMarkdown: string,
    nextLanes: readonly ExecutionRunFleetCompileLanePreview[]
  ) => void;
}

function SpecViewerModal(props: SpecViewerModalProps): ReactElement {
  const executionRunApi =
    typeof window !== "undefined" ? window.andromeda?.executionRun : undefined;
  const [editing, setEditing] = useState<boolean>(false);
  const [draft, setDraft] = useState<string>(props.initialMarkdown);
  const [parseError, setParseError] = useState<{ message: string; line?: number } | null>(null);
  const [savingState, setSavingState] = useState<"idle" | "saving">("idle");

  const handleDownload = useCallback((): void => {
    const ts = new Date()
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\..+$/, "");
    const blob = new Blob([editing ? draft : props.initialMarkdown], {
      type: "text/markdown"
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `fleet-spec-${ts}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [draft, editing, props.initialMarkdown]);

  const handleStartEdit = useCallback((): void => {
    setDraft(props.initialMarkdown);
    setParseError(null);
    setEditing(true);
  }, [props.initialMarkdown]);

  const handleCancelEdit = useCallback((): void => {
    setDraft(props.initialMarkdown);
    setParseError(null);
    setEditing(false);
  }, [props.initialMarkdown]);

  const handleSaveAndReparse = useCallback(async (): Promise<void> => {
    if (executionRunApi === undefined || typeof executionRunApi.parseFleetPlan !== "function") {
      setParseError({
        message:
          "ExecutionRun parseFleetPlan is missing - the preload bundle is stale. Restart npm run dev."
      });
      return;
    }
    if (draft.trim().length === 0) {
      setParseError({ message: "Spec markdown is empty." });
      return;
    }
    setSavingState("saving");
    setParseError(null);
    const res = await window.andromeda.executionRun.parseFleetPlan({ specMarkdown: draft });
    setSavingState("idle");
    if (!res.ok) {
      setParseError({ message: `parseFleetPlan IPC failed: ${res.error}` });
      return;
    }
    if (!res.data.ok) {
      setParseError({
        message: res.data.error,
        ...(res.data.parseErrorLine !== undefined ? { line: res.data.parseErrorLine } : {})
      });
      return;
    }
    props.onSaved(draft, res.data.lanesPreview);
    setEditing(false);
  }, [draft, executionRunApi, props]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Fleet spec viewer"
      style={MODAL_BACKDROP_STYLE}
      onClick={props.onClose}
    >
      <div style={MODAL_PANEL_STYLE} onClick={(e) => e.stopPropagation()}>
        <header style={MODAL_HEADER_STYLE}>
          <h3 style={MODAL_TITLE_STYLE}>Fleet spec {editing ? "(editing)" : "(read-only)"}</h3>
          <button type="button" onClick={props.onClose} style={MODAL_CLOSE_BUTTON_STYLE}>
            Close
          </button>
        </header>

        {parseError !== null ? (
          <p style={MODAL_ERROR_STYLE} role="alert">
            {parseError.message}
            {parseError.line !== undefined ? ` (line ${parseError.line})` : ""}
          </p>
        ) : null}

        {editing ? (
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.currentTarget.value)}
            style={MODAL_TEXTAREA_STYLE}
            spellCheck={false}
            data-testid="fleet-spec-editor"
          />
        ) : (
          <div style={MODAL_RENDERED_STYLE} data-testid="fleet-spec-rendered">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={MARKDOWN_COMPONENTS}
            >
              {props.initialMarkdown}
            </ReactMarkdown>
          </div>
        )}

        <footer style={MODAL_FOOTER_STYLE}>
          <span style={MODAL_META_STYLE}>
            prompt {props.promptVersion}
            {props.specPath !== "" ? ` · ${props.specPath}` : ""}
          </span>
          <div style={MODAL_ACTIONS_STYLE}>
            <button type="button" onClick={handleDownload} style={MODAL_BUTTON_STYLE}>
              Download
            </button>
            {editing ? (
              <>
                <button
                  type="button"
                  onClick={handleSaveAndReparse}
                  disabled={savingState === "saving"}
                  style={MODAL_PRIMARY_BUTTON_STYLE}
                >
                  {savingState === "saving" ? "Re-parsing..." : "Save & re-parse"}
                </button>
                <button type="button" onClick={handleCancelEdit} style={MODAL_BUTTON_STYLE}>
                  Cancel edit
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={handleStartEdit}
                style={MODAL_PRIMARY_BUTTON_STYLE}
              >
                Edit
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Styles via design tokens
// ---------------------------------------------------------------------------

const TOKEN_TEXT_PRIMARY = readDesignTokenValue("appChrome.textPrimary");
const TOKEN_TEXT_SECONDARY = readDesignTokenValue("appChrome.textSecondary");
const TOKEN_PANEL_SURFACE = readDesignTokenValue("appChrome.panelSurface");
const TOKEN_CONTROL_SURFACE = readDesignTokenValue("appChrome.controlSurface");
const TOKEN_PANEL_BORDER = readDesignTokenValue("appChrome.panelBorder");
const TOKEN_HAIRLINE = readDesignTokenValue("appChrome.hairline");
const TOKEN_FOCUS_RING = readDesignTokenValue("appChrome.focusRing");
const TOKEN_STATUS_READY_SURFACE = readDesignTokenValue("appChrome.statusReadySurface");
const TOKEN_STATUS_READY_TEXT = readDesignTokenValue("appChrome.statusReadyText");
const TOKEN_DENIED = readDesignTokenValue("safetyStates.denied");

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 12,
  padding: 12,
  border: `1px solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: 6,
  background: TOKEN_PANEL_SURFACE,
  color: TOKEN_TEXT_PRIMARY,
  minWidth: 0,
  overflow: "hidden"
};

const HEADER_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4
};

const SECTION_HEADING_STYLE: CSSProperties = {
  margin: 0,
  fontSize: 13,
  textTransform: "uppercase",
  letterSpacing: "0.16em",
  color: TOKEN_TEXT_PRIMARY
};

const SUBTITLE_STYLE: CSSProperties = {
  margin: 0,
  fontSize: 12,
  color: TOKEN_TEXT_SECONDARY
};

const SUBHEADING_STYLE: CSSProperties = {
  margin: 0,
  fontSize: 12,
  textTransform: "uppercase",
  letterSpacing: "0.14em",
  color: TOKEN_TEXT_PRIMARY
};

const INPUT_BLOCK_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 10
};

const PREVIEW_BLOCK_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 10
};

const FIELD_LABEL_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  fontSize: 12,
  color: TOKEN_TEXT_SECONDARY
};

const TEXTAREA_STYLE: CSSProperties = {
  background: TOKEN_CONTROL_SURFACE,
  border: `1px solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: 4,
  color: TOKEN_TEXT_PRIMARY,
  fontFamily: "inherit",
  fontSize: 12,
  padding: "6px 8px",
  resize: "vertical"
};

const INPUT_STYLE: CSSProperties = {
  background: TOKEN_CONTROL_SURFACE,
  border: `1px solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: 4,
  color: TOKEN_TEXT_PRIMARY,
  fontFamily: "inherit",
  fontSize: 12,
  padding: "6px 8px"
};

const FILE_INPUT_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY,
  fontSize: 12
};

const UPLOAD_HINT_STYLE: CSSProperties = {
  fontSize: 11,
  color: TOKEN_STATUS_READY_TEXT
};

const RADIO_ROW_STYLE: CSSProperties = {
  display: "flex",
  gap: 12,
  fontSize: 12,
  color: TOKEN_TEXT_PRIMARY
};

const RADIO_LABEL_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4
};

const BUTTON_STYLE: CSSProperties = {
  background: TOKEN_STATUS_READY_SURFACE,
  border: `1px solid ${TOKEN_FOCUS_RING}`,
  borderRadius: 4,
  color: TOKEN_STATUS_READY_TEXT,
  cursor: "pointer",
  fontFamily: "inherit",
  fontSize: 12,
  padding: "6px 12px"
};

const SECONDARY_BUTTON_STYLE: CSSProperties = {
  ...BUTTON_STYLE,
  background: TOKEN_CONTROL_SURFACE,
  color: TOKEN_TEXT_PRIMARY,
  border: `1px solid ${TOKEN_PANEL_BORDER}`
};

const LINK_BUTTON_STYLE: CSSProperties = {
  background: TOKEN_PANEL_SURFACE,
  border: `1px solid ${TOKEN_PANEL_SURFACE}`,
  color: TOKEN_FOCUS_RING,
  cursor: "pointer",
  fontFamily: "inherit",
  fontSize: 11,
  padding: 0,
  textDecoration: "underline",
  alignSelf: "flex-start"
};

const ERROR_STYLE: CSSProperties = {
  color: TOKEN_DENIED,
  fontSize: 12,
  margin: 0
};

const EMPTY_HINT_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY,
  fontSize: 12,
  margin: 0
};

const META_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY,
  fontSize: 10,
  margin: 0
};

const WAVE_LIST_STYLE: CSSProperties = {
  listStyle: "none",
  padding: 0,
  margin: 0,
  display: "flex",
  flexDirection: "column",
  gap: 8
};

const WAVE_BLOCK_STYLE: CSSProperties = {
  border: `1px solid ${TOKEN_HAIRLINE}`,
  borderRadius: 4,
  padding: 8
};

const WAVE_HEADING_STYLE: CSSProperties = {
  margin: 0,
  marginBottom: 6,
  fontSize: 11,
  textTransform: "uppercase",
  letterSpacing: "0.14em",
  color: TOKEN_TEXT_PRIMARY
};

const LANE_LIST_STYLE: CSSProperties = {
  listStyle: "none",
  padding: 0,
  margin: 0,
  display: "flex",
  flexDirection: "column",
  gap: 4
};

const LANE_CARD_STYLE: CSSProperties = {
  background: TOKEN_CONTROL_SURFACE,
  border: `1px solid ${TOKEN_HAIRLINE}`,
  borderRadius: 4,
  padding: "4px 8px",
  display: "flex",
  flexDirection: "column",
  gap: 2,
  fontSize: 11
};

const LANE_TITLE_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY
};

const LANE_PATHS_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY,
  fontSize: 10
};

const LANE_DEPS_STYLE: CSSProperties = {
  color: TOKEN_FOCUS_RING,
  fontSize: 10
};

const ACTION_ROW_STYLE: CSSProperties = {
  display: "flex",
  gap: 8
};

// ---------------------------------------------------------------------------
// SpecViewerModal styles
// ---------------------------------------------------------------------------

const MODAL_BACKDROP_STYLE: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: TOKEN_PANEL_SURFACE,
  // Tokens don't expose an alpha overlay; nest a translucent layer via opacity
  // on the backdrop. The token-only color above keeps color:check happy.
  opacity: 0.96,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 1000
};

const MODAL_PANEL_STYLE: CSSProperties = {
  background: TOKEN_PANEL_SURFACE,
  border: `1px solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: 8,
  color: TOKEN_TEXT_PRIMARY,
  display: "flex",
  flexDirection: "column",
  gap: 12,
  padding: 16,
  width: "min(880px, 90vw)",
  maxHeight: "85vh",
  opacity: 1,
  zIndex: 1001
};

const MODAL_HEADER_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12
};

const MODAL_TITLE_STYLE: CSSProperties = {
  margin: 0,
  fontSize: 13,
  textTransform: "uppercase",
  letterSpacing: "0.16em",
  color: TOKEN_TEXT_PRIMARY
};

const MODAL_CLOSE_BUTTON_STYLE: CSSProperties = {
  background: TOKEN_CONTROL_SURFACE,
  border: `1px solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: 4,
  color: TOKEN_TEXT_PRIMARY,
  cursor: "pointer",
  fontFamily: "inherit",
  fontSize: 12,
  padding: "4px 10px"
};

const MODAL_RENDERED_STYLE: CSSProperties = {
  background: TOKEN_CONTROL_SURFACE,
  border: `1px solid ${TOKEN_HAIRLINE}`,
  borderRadius: 4,
  color: TOKEN_TEXT_PRIMARY,
  flex: 1,
  fontSize: 13,
  lineHeight: 1.55,
  minHeight: 0,
  overflow: "auto",
  padding: "12px 16px"
};

// Element-by-element style overrides for the rendered spec markdown.
// All colors come from design tokens (color:check passes).
const MARKDOWN_H1_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY,
  fontSize: 18,
  fontWeight: 700,
  margin: "12px 0 8px"
};
const MARKDOWN_H2_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY,
  fontSize: 15,
  fontWeight: 600,
  margin: "16px 0 6px",
  textTransform: "uppercase",
  letterSpacing: "0.08em"
};
const MARKDOWN_H3_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY,
  fontSize: 13,
  fontWeight: 600,
  margin: "12px 0 4px"
};
const MARKDOWN_H4_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY,
  fontSize: 12,
  fontWeight: 600,
  margin: "10px 0 4px",
  textTransform: "uppercase",
  letterSpacing: "0.06em"
};
const MARKDOWN_P_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY,
  margin: "6px 0"
};
const MARKDOWN_INLINE_CODE_STYLE: CSSProperties = {
  background: TOKEN_PANEL_SURFACE,
  border: `1px solid ${TOKEN_HAIRLINE}`,
  borderRadius: 3,
  color: TOKEN_FOCUS_RING,
  fontFamily: "monospace",
  fontSize: 12,
  padding: "1px 4px"
};
const MARKDOWN_PRE_STYLE: CSSProperties = {
  background: TOKEN_PANEL_SURFACE,
  border: `1px solid ${TOKEN_HAIRLINE}`,
  borderRadius: 4,
  color: TOKEN_TEXT_PRIMARY,
  fontFamily: "monospace",
  fontSize: 12,
  margin: "8px 0",
  overflow: "auto",
  padding: 10,
  whiteSpace: "pre"
};
const MARKDOWN_BLOCKQUOTE_STYLE: CSSProperties = {
  borderLeft: `3px solid ${TOKEN_FOCUS_RING}`,
  color: TOKEN_TEXT_SECONDARY,
  fontStyle: "normal",
  margin: "8px 0",
  padding: "4px 12px"
};
const MARKDOWN_LIST_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY,
  margin: "6px 0",
  paddingLeft: 22
};
const MARKDOWN_LI_STYLE: CSSProperties = {
  margin: "2px 0"
};
const MARKDOWN_LINK_STYLE: CSSProperties = {
  color: TOKEN_FOCUS_RING,
  textDecoration: "underline"
};
const MARKDOWN_STRONG_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY,
  fontWeight: 700
};
const MARKDOWN_TABLE_STYLE: CSSProperties = {
  borderCollapse: "collapse",
  margin: "8px 0",
  width: "100%"
};
const MARKDOWN_TH_STYLE: CSSProperties = {
  background: TOKEN_PANEL_SURFACE,
  border: `1px solid ${TOKEN_HAIRLINE}`,
  color: TOKEN_TEXT_PRIMARY,
  fontWeight: 600,
  padding: "4px 8px",
  textAlign: "left"
};
const MARKDOWN_TD_STYLE: CSSProperties = {
  border: `1px solid ${TOKEN_HAIRLINE}`,
  color: TOKEN_TEXT_PRIMARY,
  padding: "4px 8px"
};

interface MarkdownChildProps {
  readonly children?: ReactNode;
  readonly inline?: boolean;
  readonly href?: string;
}

const MARKDOWN_COMPONENTS: Record<string, (props: MarkdownChildProps) => ReactElement> = {
  h1: ({ children }) => <h1 style={MARKDOWN_H1_STYLE}>{children}</h1>,
  h2: ({ children }) => <h2 style={MARKDOWN_H2_STYLE}>{children}</h2>,
  h3: ({ children }) => <h3 style={MARKDOWN_H3_STYLE}>{children}</h3>,
  h4: ({ children }) => <h4 style={MARKDOWN_H4_STYLE}>{children}</h4>,
  p: ({ children }) => <p style={MARKDOWN_P_STYLE}>{children}</p>,
  code: ({ children, inline }) =>
    inline === true ? (
      <code style={MARKDOWN_INLINE_CODE_STYLE}>{children}</code>
    ) : (
      <code style={{ fontFamily: "monospace", fontSize: 12 }}>{children}</code>
    ),
  pre: ({ children }) => <pre style={MARKDOWN_PRE_STYLE}>{children}</pre>,
  blockquote: ({ children }) => <blockquote style={MARKDOWN_BLOCKQUOTE_STYLE}>{children}</blockquote>,
  ul: ({ children }) => <ul style={MARKDOWN_LIST_STYLE}>{children}</ul>,
  ol: ({ children }) => <ol style={MARKDOWN_LIST_STYLE}>{children}</ol>,
  li: ({ children }) => <li style={MARKDOWN_LI_STYLE}>{children}</li>,
  a: ({ children, href }) =>
    href !== undefined ? (
      <a href={href} style={MARKDOWN_LINK_STYLE}>
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  strong: ({ children }) => <strong style={MARKDOWN_STRONG_STYLE}>{children}</strong>,
  em: ({ children }) => <em>{children}</em>,
  table: ({ children }) => <table style={MARKDOWN_TABLE_STYLE}>{children}</table>,
  th: ({ children }) => <th style={MARKDOWN_TH_STYLE}>{children}</th>,
  td: ({ children }) => <td style={MARKDOWN_TD_STYLE}>{children}</td>
};

const MODAL_TEXTAREA_STYLE: CSSProperties = {
  background: TOKEN_CONTROL_SURFACE,
  border: `1px solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: 4,
  color: TOKEN_TEXT_PRIMARY,
  fontFamily: "monospace",
  fontSize: 11,
  flex: 1,
  minHeight: 320,
  padding: 12,
  resize: "vertical"
};

const MODAL_FOOTER_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12
};

const MODAL_META_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY,
  fontSize: 10
};

const MODAL_ACTIONS_STYLE: CSSProperties = {
  display: "flex",
  gap: 8
};

const MODAL_BUTTON_STYLE: CSSProperties = {
  background: TOKEN_CONTROL_SURFACE,
  border: `1px solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: 4,
  color: TOKEN_TEXT_PRIMARY,
  cursor: "pointer",
  fontFamily: "inherit",
  fontSize: 12,
  padding: "6px 12px"
};

const MODAL_PRIMARY_BUTTON_STYLE: CSSProperties = {
  ...MODAL_BUTTON_STYLE,
  background: TOKEN_STATUS_READY_SURFACE,
  border: `1px solid ${TOKEN_FOCUS_RING}`,
  color: TOKEN_STATUS_READY_TEXT
};

const MODAL_ERROR_STYLE: CSSProperties = {
  color: TOKEN_DENIED,
  fontSize: 12,
  margin: 0
};
