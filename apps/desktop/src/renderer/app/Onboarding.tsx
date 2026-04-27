import {
  useCallback,
  useEffect,
  useState,
  type CSSProperties,
  type ReactElement
} from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type { ProjectCatalogEntry } from "@andromeda/shared/domain/types";
import type {
  CatalogIpcFailure,
  CatalogIpcSuccess,
  CatalogRefreshRequestPayload,
  CatalogRefreshResponsePayload,
  catalogIpcChannels
} from "@andromeda/shared/ipc/catalogChannels";

import type { FirstRunCatalogPort } from "./firstRunState";

/**
 * Phase 7 sub-task 110 — first-run onboarding overlay.
 *
 * Three-step wizard:
 *   1. Welcome     — pitch + "Get Started" advances to step 2.
 *   2. Initial scan — calls catalog.refresh(root); shows scan results.
 *   3. First star   — user picks one project; calls setLifecycle and
 *                     marks first-run complete.
 *
 * A skip button at top-right marks completed without scanning.
 */

type CatalogRefreshCall = (
  payload: CatalogRefreshRequestPayload
) => Promise<
  | CatalogIpcSuccess<typeof catalogIpcChannels.refresh, CatalogRefreshResponsePayload>
  | CatalogIpcFailure<typeof catalogIpcChannels.refresh>
>;

export interface OnboardingProps {
  readonly catalogRoot: string;
  readonly catalogRefresh: CatalogRefreshCall;
  readonly catalogPort: FirstRunCatalogPort;
  readonly onComplete: () => void;
  readonly onSkip: () => void;
}

export type OnboardingStep = "welcome" | "scan" | "select";

interface ScanState {
  readonly phase: "idle" | "scanning" | "done" | "error";
  readonly entries: readonly ProjectCatalogEntry[];
  readonly errorMessage: string | null;
}

function buildOverlayStyle(): CSSProperties {
  return {
    position: "fixed",
    inset: 0,
    backgroundColor: readDesignTokenValue("appChrome.shellSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    zIndex: 1000,
    display: "flex",
    flexDirection: "column",
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
  };
}

function buildHeaderStyle(): CSSProperties {
  return {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: "24px",
    paddingRight: "24px",
    paddingTop: "16px",
    paddingBottom: "16px",
    borderBottomColor: readDesignTokenValue("appChrome.panelBorder"),
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    backgroundColor: readDesignTokenValue("appChrome.panelSurface")
  };
}

function buildStepIndicatorStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.82rem",
    letterSpacing: "0.08em",
    textTransform: "uppercase"
  };
}

function buildSkipButtonStyle(): CSSProperties {
  return {
    height: "32px",
    paddingLeft: "12px",
    paddingRight: "12px",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    borderColor: readDesignTokenValue("appChrome.panelBorder"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "4px",
    fontSize: "0.85rem",
    cursor: "pointer"
  };
}

function buildBodyStyle(): CSSProperties {
  return {
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "flex-start",
    padding: "32px",
    overflow: "auto"
  };
}

function buildPanelStyle(): CSSProperties {
  return {
    width: "100%",
    maxWidth: "640px",
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    borderColor: readDesignTokenValue("appChrome.panelBorder"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "8px",
    padding: "32px",
    display: "flex",
    flexDirection: "column",
    gap: "16px"
  };
}

function buildPrimaryButtonStyle(): CSSProperties {
  return {
    height: "44px",
    paddingLeft: "24px",
    paddingRight: "24px",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    borderColor: readDesignTokenValue("appChrome.focusRing"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "6px",
    fontSize: "1rem",
    fontWeight: 600,
    cursor: "pointer",
    alignSelf: "flex-start"
  };
}

function buildSecondaryTextStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.94rem",
    lineHeight: 1.55
  };
}

function buildTitleStyle(): CSSProperties {
  return {
    margin: 0,
    color: readDesignTokenValue("appChrome.textPrimary"),
    fontSize: "1.6rem",
    letterSpacing: "0.02em"
  };
}

function buildResultsListStyle(): CSSProperties {
  return {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    listStyle: "none",
    padding: 0,
    margin: 0,
    maxHeight: "320px",
    overflow: "auto"
  };
}

function buildResultItemStyle(selected: boolean): CSSProperties {
  return {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    padding: "10px 12px",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    borderColor: selected
      ? readDesignTokenValue("appChrome.focusRing")
      : readDesignTokenValue("appChrome.panelBorder"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "4px",
    cursor: "pointer",
    textAlign: "left"
  };
}

function buildScanStatusStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.88rem"
  };
}

function buildErrorStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textPrimary"),
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    borderColor: readDesignTokenValue("safetyStates.denied"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "4px",
    padding: "10px 12px",
    fontSize: "0.88rem"
  };
}

const STEP_LABELS: Readonly<Record<OnboardingStep, string>> = {
  welcome: "Step 1 of 3 — Welcome",
  scan: "Step 2 of 3 — Initial scan",
  select: "Step 3 of 3 — First star"
};

export function Onboarding(props: OnboardingProps): ReactElement {
  const { catalogRoot, catalogRefresh, catalogPort, onComplete, onSkip } = props;
  const [step, setStep] = useState<OnboardingStep>("welcome");
  const [scan, setScan] = useState<ScanState>({
    phase: "idle",
    entries: [],
    errorMessage: null
  });
  const [selectedProjectIds, setSelectedProjectIds] = useState<ReadonlySet<string>>(
    () => new Set<string>()
  );
  const [completing, setCompleting] = useState<boolean>(false);
  const [completeError, setCompleteError] = useState<string | null>(null);

  const handleStartScan = useCallback(async (): Promise<void> => {
    setScan({ phase: "scanning", entries: [], errorMessage: null });
    const response = await catalogRefresh({ root: catalogRoot });
    if (!response.ok) {
      setScan({ phase: "error", entries: [], errorMessage: response.error });
      return;
    }
    setScan({ phase: "done", entries: response.data.entries, errorMessage: null });
    setStep("select");
  }, [catalogRefresh, catalogRoot]);

  const handleToggleProject = useCallback((projectId: string): void => {
    setSelectedProjectIds((previous) => {
      const next = new Set(previous);
      if (next.has(projectId)) {
        next.delete(projectId);
      } else {
        next.add(projectId);
      }
      return next;
    });
  }, []);

  const handleConfirmSelection = useCallback(async (): Promise<void> => {
    if (selectedProjectIds.size === 0) {
      return;
    }
    setCompleting(true);
    setCompleteError(null);
    const ids = Array.from(selectedProjectIds);
    const results = await Promise.allSettled(
      ids.map((projectId) =>
        catalogPort.setLifecycle({ projectId, lifecycle: "selected" })
      )
    );
    setCompleting(false);
    const failures: string[] = [];
    results.forEach((result, index) => {
      if (result.status === "rejected") {
        failures.push(`${ids[index] ?? "(unknown)"}: ${String(result.reason)}`);
      } else if (!result.value.ok) {
        failures.push(`${ids[index] ?? "(unknown)"}: ${result.value.error}`);
      }
    });
    if (failures.length > 0) {
      setCompleteError(failures.join("; "));
      return;
    }
    onComplete();
  }, [catalogPort, onComplete, selectedProjectIds]);

  // Listen for Escape to invoke the skip path — keyboard accessibility.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        onSkip();
      }
    }
    if (typeof window === "undefined") {
      return;
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onSkip]);

  return (
    <div
      data-component="andromeda-onboarding"
      role="dialog"
      aria-modal="true"
      aria-labelledby="andromeda-onboarding-title"
      style={buildOverlayStyle()}
    >
      <header data-component="andromeda-onboarding-header" style={buildHeaderStyle()}>
        <span
          data-component="andromeda-onboarding-step"
          style={buildStepIndicatorStyle()}
          aria-live="polite"
        >
          {STEP_LABELS[step]}
        </span>
        <button
          type="button"
          data-action="onboarding-skip"
          aria-label="Skip onboarding and continue to the application"
          tabIndex={0}
          style={buildSkipButtonStyle()}
          onClick={onSkip}
        >
          Skip
        </button>
      </header>
      <div data-component="andromeda-onboarding-body" style={buildBodyStyle()}>
        {step === "welcome" ? (
          <section data-component="andromeda-onboarding-welcome" style={buildPanelStyle()}>
            <h2 id="andromeda-onboarding-title" style={buildTitleStyle()}>
              Welcome to Andromeda Mono
            </h2>
            <p style={buildSecondaryTextStyle()}>
              Andromeda is a local-first command center that turns your project folders
              into a navigable galaxy. It scans your code, surfaces a 3D star map,
              and orchestrates AI agent missions against the projects you care about.
            </p>
            <p style={buildSecondaryTextStyle()}>
              We will scan your projects directory and let you promote your first
              project to a featured star.
            </p>
            <button
              type="button"
              data-action="onboarding-get-started"
              aria-label="Get started with onboarding"
              tabIndex={0}
              style={buildPrimaryButtonStyle()}
              onClick={() => {
                setStep("scan");
              }}
            >
              Get started
            </button>
          </section>
        ) : null}

        {step === "scan" ? (
          <section data-component="andromeda-onboarding-scan" style={buildPanelStyle()}>
            <h2 id="andromeda-onboarding-title" style={buildTitleStyle()}>
              Scan your projects
            </h2>
            <p style={buildSecondaryTextStyle()}>
              Andromeda will inspect <code>{catalogRoot}</code> to detect projects,
              their stack, git state, and dev commands. Nothing leaves your machine.
            </p>
            <button
              type="button"
              data-action="onboarding-start-scan"
              aria-label="Start the initial project scan"
              tabIndex={0}
              style={buildPrimaryButtonStyle()}
              disabled={scan.phase === "scanning"}
              onClick={() => {
                void handleStartScan();
              }}
            >
              {scan.phase === "scanning" ? "Scanning..." : "Start scan"}
            </button>
            <div
              data-component="andromeda-onboarding-scan-status"
              style={buildScanStatusStyle()}
              aria-live="polite"
            >
              {scan.phase === "idle" ? "Scan has not started." : null}
              {scan.phase === "scanning" ? "Scanning your projects directory..." : null}
              {scan.phase === "done"
                ? `Scan complete — ${scan.entries.length} project${scan.entries.length === 1 ? "" : "s"} detected.`
                : null}
            </div>
            {scan.phase === "error" && scan.errorMessage !== null ? (
              <div data-component="andromeda-onboarding-scan-error" style={buildErrorStyle()} role="alert">
                Scan failed: {scan.errorMessage}
              </div>
            ) : null}
          </section>
        ) : null}

        {step === "select" ? (
          <section data-component="andromeda-onboarding-select" style={buildPanelStyle()}>
            <h2 id="andromeda-onboarding-title" style={buildTitleStyle()}>
              Promote your first stars
            </h2>
            <p style={buildSecondaryTextStyle()}>
              Pick the projects to materialize as featured stars. You can change
              the selection later from the catalog panel.
            </p>
            <ul
              data-component="andromeda-onboarding-results"
              style={buildResultsListStyle()}
              role="listbox"
              aria-label="Detected projects"
              aria-multiselectable="true"
            >
              {scan.entries.map((entry) => {
                const isSelected = selectedProjectIds.has(entry.id);
                return (
                  <li
                    key={entry.id}
                    role="option"
                    aria-selected={isSelected}
                    tabIndex={0}
                    data-action="onboarding-pick-project"
                    data-project-id={entry.id}
                    style={buildResultItemStyle(isSelected)}
                    onClick={() => {
                      handleToggleProject(entry.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        handleToggleProject(entry.id);
                      }
                    }}
                  >
                    <span style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <input
                        type="checkbox"
                        checked={isSelected}
                        readOnly
                        tabIndex={-1}
                        aria-hidden="true"
                        style={{ pointerEvents: "none" }}
                      />
                      <span style={{ fontWeight: 600 }}>{entry.name}</span>
                    </span>
                    <span style={{ color: readDesignTokenValue("appChrome.textSecondary"), fontSize: "0.82rem", paddingLeft: "26px" }}>
                      {entry.absolutePath}
                    </span>
                  </li>
                );
              })}
            </ul>
            <button
              type="button"
              data-action="onboarding-confirm-selection"
              aria-label="Confirm star selection and complete onboarding"
              tabIndex={0}
              style={buildPrimaryButtonStyle()}
              disabled={selectedProjectIds.size === 0 || completing}
              onClick={() => {
                void handleConfirmSelection();
              }}
            >
              {completing
                ? `Promoting ${selectedProjectIds.size}...`
                : selectedProjectIds.size === 0
                  ? "Pick at least one project"
                  : selectedProjectIds.size === 1
                    ? "Promote 1 project to star"
                    : `Promote ${selectedProjectIds.size} projects to stars`}
            </button>
            {completeError !== null ? (
              <div
                data-component="andromeda-onboarding-complete-error"
                style={buildErrorStyle()}
                role="alert"
              >
                Some projects failed to promote: {completeError}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}
