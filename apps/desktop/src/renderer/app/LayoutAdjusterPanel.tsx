import {
  useCallback,
  useState,
  type CSSProperties,
  type ReactElement
} from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import {
  BACKDROP_SETTING_LIMITS,
  DEFAULT_BACKDROP_SETTINGS,
  type BackdropSettings,
  type DecorationSettings
} from "@andromeda/renderer";

import {
  applyRingCurve,
  applySizeCurve,
  CURVE_MODES,
  DEFAULT_LAYOUT_SETTINGS,
  type AxisSettings,
  type CurveMode,
  type LayoutSettings,
  type RingAxisSettings
} from "./layoutSettings";

const APP_FONT_STACK = '"Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, ui-sans-serif, system-ui, sans-serif';
const MONO_FONT_STACK = '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';

const PREVIEW_LOCS: readonly number[] = [1_000, 10_000, 100_000];

export type SectionKey = "size" | "ringDistance" | "decorations" | "backdrop";

export interface LayoutAdjusterPanelProps {
  readonly settings: LayoutSettings;
  readonly onChange: (next: LayoutSettings) => void;
  readonly initialCollapsed?: boolean;
  readonly initialOpenSection?: SectionKey;
}

function buildContainerStyle(): CSSProperties {
  return {
    position: "absolute",
    top: 12,
    left: 12,
    minWidth: 240,
    maxWidth: 320,
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    border: `1px solid ${readDesignTokenValue("appChrome.panelBorder")}`,
    borderRadius: 6,
    color: readDesignTokenValue("appChrome.textPrimary"),
    fontFamily: APP_FONT_STACK,
    fontSize: "0.78rem",
    pointerEvents: "auto",
    zIndex: 4
  };
}

function buildPillButtonStyle(): CSSProperties {
  return {
    padding: "6px 12px",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    border: `1px solid ${readDesignTokenValue("appChrome.panelBorder")}`,
    borderRadius: 14,
    cursor: "pointer",
    fontFamily: MONO_FONT_STACK,
    fontSize: "0.7rem",
    letterSpacing: "0.16em",
    textTransform: "uppercase"
  };
}

function buildHeaderStyle(): CSSProperties {
  return {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "8px 12px",
    borderBottom: `1px solid ${readDesignTokenValue("appChrome.hairline")}`,
    fontFamily: MONO_FONT_STACK,
    fontSize: "0.7rem",
    letterSpacing: "0.16em",
    textTransform: "uppercase",
    color: readDesignTokenValue("appChrome.textSecondary")
  };
}

function buildSectionHeaderStyle(active: boolean): CSSProperties {
  return {
    width: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "8px 12px",
    backgroundColor: active
      ? readDesignTokenValue("appChrome.statusReadySurface")
      : readDesignTokenValue("appChrome.panelSurface"),
    color: active
      ? readDesignTokenValue("appChrome.statusReadyText")
      : readDesignTokenValue("appChrome.textPrimary"),
    border: "none",
    borderTop: `1px solid ${readDesignTokenValue("appChrome.hairline")}`,
    cursor: "pointer",
    fontFamily: APP_FONT_STACK,
    fontSize: "0.78rem",
    fontWeight: 500,
    textAlign: "left"
  };
}

function buildSectionBodyStyle(): CSSProperties {
  return {
    padding: "10px 12px 14px",
    display: "flex",
    flexDirection: "column",
    gap: 8
  };
}

function buildRowStyle(): CSSProperties {
  return {
    display: "grid",
    gridTemplateColumns: "minmax(0, 110px) minmax(0, 1fr)",
    alignItems: "center",
    gap: 8
  };
}

function buildLabelStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.7rem",
    fontFamily: MONO_FONT_STACK,
    letterSpacing: "0.04em"
  };
}

function buildInputStyle(): CSSProperties {
  return {
    width: "100%",
    padding: "4px 6px",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    border: `1px solid ${readDesignTokenValue("appChrome.panelBorder")}`,
    borderRadius: 4,
    fontFamily: MONO_FONT_STACK,
    fontSize: "0.74rem",
    minWidth: 0
  };
}

function buildPreviewStyle(): CSSProperties {
  return {
    fontFamily: MONO_FONT_STACK,
    fontSize: "0.68rem",
    color: readDesignTokenValue("appChrome.textSecondary"),
    padding: "4px 0",
    letterSpacing: "0.04em"
  };
}

function buildResetButtonStyle(): CSSProperties {
  return {
    alignSelf: "flex-start",
    padding: "4px 10px",
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    color: readDesignTokenValue("appChrome.focusRing"),
    border: `1px dashed ${readDesignTokenValue("appChrome.panelBorder")}`,
    borderRadius: 4,
    cursor: "pointer",
    fontFamily: MONO_FONT_STACK,
    fontSize: "0.68rem",
    letterSpacing: "0.08em",
    textTransform: "uppercase"
  };
}

function buildCloseButtonStyle(): CSSProperties {
  return {
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    color: readDesignTokenValue("appChrome.textSecondary"),
    border: "none",
    cursor: "pointer",
    fontFamily: MONO_FONT_STACK,
    fontSize: "0.78rem",
    padding: "0 4px"
  };
}

function formatLoc(loc: number): string {
  if (loc >= 1_000_000) return `${(loc / 1_000_000).toFixed(0)}M`;
  if (loc >= 1_000) return `${(loc / 1_000).toFixed(0)}k`;
  return `${loc}`;
}

function formatNumberInput(value: number): string {
  return Number.isFinite(value) ? value.toString() : "0";
}

interface AxisControlsProps {
  readonly axis: AxisSettings;
  readonly onChange: (next: AxisSettings) => void;
  readonly previewFn: (loc: number) => number;
}

function AxisControls(props: AxisControlsProps): ReactElement {
  const { axis, onChange, previewFn } = props;
  return (
    <>
      <div style={buildRowStyle()}>
        <span style={buildLabelStyle()}>curve</span>
        <select
          data-control="curve-mode"
          style={buildInputStyle()}
          value={axis.mode}
          onChange={(event) => {
            onChange({ ...axis, mode: event.target.value as CurveMode });
          }}
        >
          {CURVE_MODES.map((mode) => (
            <option key={mode} value={mode}>{mode}</option>
          ))}
        </select>
      </div>
      {axis.mode === "power" ? (
        <div style={buildRowStyle()}>
          <span style={buildLabelStyle()}>exponent</span>
          <input
            data-control="power-exponent"
            type="number"
            step="0.05"
            min="0"
            max="3"
            style={buildInputStyle()}
            value={formatNumberInput(axis.powerExponent)}
            onChange={(event) => {
              onChange({ ...axis, powerExponent: Number(event.target.value) });
            }}
          />
        </div>
      ) : null}
      <div style={buildRowStyle()}>
        <span style={buildLabelStyle()}>multiplier</span>
        <input
          data-control="multiplier"
          type="number"
          step="0.1"
          style={buildInputStyle()}
          value={formatNumberInput(axis.multiplier)}
          onChange={(event) => {
            onChange({ ...axis, multiplier: Number(event.target.value) });
          }}
        />
      </div>
      <div style={buildRowStyle()}>
        <span style={buildLabelStyle()}>min</span>
        <input
          data-control="min"
          type="number"
          step="0.1"
          style={buildInputStyle()}
          value={formatNumberInput(axis.min)}
          onChange={(event) => {
            onChange({ ...axis, min: Number(event.target.value) });
          }}
        />
      </div>
      <div style={buildRowStyle()}>
        <span style={buildLabelStyle()}>max</span>
        <input
          data-control="max"
          type="number"
          step="0.1"
          style={buildInputStyle()}
          value={formatNumberInput(axis.max)}
          onChange={(event) => {
            onChange({ ...axis, max: Number(event.target.value) });
          }}
        />
      </div>
      <div data-component="axis-preview" style={buildPreviewStyle()}>
        {PREVIEW_LOCS.map((loc) => `${formatLoc(loc)} → ${previewFn(loc).toFixed(2)}`).join("  ·  ")}
      </div>
    </>
  );
}

interface RingAxisControlsProps {
  readonly axis: RingAxisSettings;
  readonly onChange: (next: RingAxisSettings) => void;
  readonly previewFn: (loc: number) => number;
}

function RingAxisControls(props: RingAxisControlsProps): ReactElement {
  const { axis, onChange, previewFn } = props;
  return (
    <>
      <AxisControls
        axis={axis}
        previewFn={previewFn}
        onChange={(nextAxis) => {
          onChange({ ...axis, ...nextAxis });
        }}
      />
      <div style={buildRowStyle()}>
        <span style={buildLabelStyle()}>baseOffset</span>
        <input
          data-control="base-offset"
          type="number"
          step="1"
          style={buildInputStyle()}
          value={formatNumberInput(axis.baseOffset)}
          onChange={(event) => {
            onChange({ ...axis, baseOffset: Number(event.target.value) });
          }}
        />
      </div>
    </>
  );
}

interface DecorationControlsProps {
  readonly decorations: DecorationSettings;
  readonly onChange: (next: DecorationSettings) => void;
}

const DECORATION_FIELDS: ReadonlyArray<{
  readonly key: keyof DecorationSettings;
  readonly label: string;
  readonly step: number;
}> = [
  { key: "haloShellMultiplier", label: "halo shell", step: 0.05 },
  { key: "haloRingInnerMultiplier", label: "halo ring inner", step: 0.05 },
  { key: "haloRingOuterMultiplier", label: "halo ring outer", step: 0.05 },
  { key: "shipSizeMultiplier", label: "ship size", step: 0.02 },
  { key: "shipSizeFloor", label: "ship size floor", step: 0.1 },
  { key: "shipOrbitBaseMultiplier", label: "ship orbit base", step: 0.1 },
  { key: "shipOrbitIndexStep", label: "ship orbit step", step: 0.1 },
  { key: "labelOffsetMultiplier", label: "label offset", step: 0.1 },
  { key: "focusTargetRadiusRatio", label: "focus ratio", step: 0.02 }
];

function DecorationControls(props: DecorationControlsProps): ReactElement {
  const { decorations, onChange } = props;
  return (
    <>
      {DECORATION_FIELDS.map((field) => (
        <div key={field.key} style={buildRowStyle()}>
          <span style={buildLabelStyle()}>{field.label}</span>
          <input
            data-control={`decoration-${field.key}`}
            type="number"
            step={field.step}
            style={buildInputStyle()}
            value={formatNumberInput(decorations[field.key])}
            onChange={(event) => {
              onChange({
                ...decorations,
                [field.key]: Number(event.target.value)
              });
            }}
          />
        </div>
      ))}
    </>
  );
}

interface BackdropControlsProps {
  readonly backdrop: BackdropSettings;
  readonly onChange: (next: BackdropSettings) => void;
}

const BACKDROP_FIELDS: ReadonlyArray<{
  readonly key: Exclude<keyof BackdropSettings, "enabled">;
  readonly label: string;
  readonly step: number;
  readonly min?: number;
  readonly max?: number;
}> = [
  {
    key: "starCount",
    label: "stars",
    step: 1,
    min: BACKDROP_SETTING_LIMITS.starCount.min,
    max: BACKDROP_SETTING_LIMITS.starCount.max
  },
  {
    key: "brightness",
    label: "brightness",
    step: 0.01,
    min: BACKDROP_SETTING_LIMITS.brightness.min,
    max: BACKDROP_SETTING_LIMITS.brightness.max
  },
  {
    key: "accentRatio",
    label: "accent mix",
    step: 0.01,
    min: BACKDROP_SETTING_LIMITS.accentRatio.min,
    max: BACKDROP_SETTING_LIMITS.accentRatio.max
  },
  {
    key: "accentBrightness",
    label: "accent glow",
    step: 0.01,
    min: BACKDROP_SETTING_LIMITS.accentBrightness.min,
    max: BACKDROP_SETTING_LIMITS.accentBrightness.max
  },
  {
    key: "distancePadding",
    label: "distance pad",
    step: 10,
    min: BACKDROP_SETTING_LIMITS.distancePadding.min,
    max: BACKDROP_SETTING_LIMITS.distancePadding.max
  },
  {
    key: "depthMultiplier",
    label: "depth",
    step: 0.05,
    min: BACKDROP_SETTING_LIMITS.depthMultiplier.min,
    max: BACKDROP_SETTING_LIMITS.depthMultiplier.max
  },
  {
    key: "parallaxStrength",
    label: "parallax",
    step: 0.01,
    min: BACKDROP_SETTING_LIMITS.parallaxStrength.min,
    max: BACKDROP_SETTING_LIMITS.parallaxStrength.max
  },
  { key: "seed", label: "seed", step: 1 }
];

function BackdropControls(props: BackdropControlsProps): ReactElement {
  const { backdrop, onChange } = props;
  return (
    <>
      <label style={buildRowStyle()}>
        <span style={buildLabelStyle()}>enabled</span>
        <input
          data-control="backdrop-enabled"
          type="checkbox"
          checked={backdrop.enabled}
          onChange={(event) => {
            onChange({ ...backdrop, enabled: event.target.checked });
          }}
        />
      </label>
      {BACKDROP_FIELDS.map((field) => (
        <div key={field.key} style={buildRowStyle()}>
          <span style={buildLabelStyle()}>{field.label}</span>
          <input
            data-control={`backdrop-${field.key}`}
            type="number"
            step={field.step}
            {...(field.min !== undefined ? { min: field.min } : {})}
            {...(field.max !== undefined ? { max: field.max } : {})}
            style={buildInputStyle()}
            value={formatNumberInput(backdrop[field.key])}
            onChange={(event) => {
              onChange({
                ...backdrop,
                [field.key]: Number(event.target.value)
              });
            }}
          />
        </div>
      ))}
    </>
  );
}

export function LayoutAdjusterPanel(props: LayoutAdjusterPanelProps): ReactElement {
  const { settings, onChange } = props;
  const [collapsed, setCollapsed] = useState<boolean>(props.initialCollapsed ?? true);
  const [openSection, setOpenSection] = useState<SectionKey>(props.initialOpenSection ?? "size");

  const updateSize = useCallback((nextSize: AxisSettings) => {
    onChange({ ...settings, size: nextSize });
  }, [onChange, settings]);

  const updateRingDistance = useCallback((nextRing: RingAxisSettings) => {
    onChange({ ...settings, ringDistance: nextRing });
  }, [onChange, settings]);

  const updateDecorations = useCallback((nextDecorations: DecorationSettings) => {
    onChange({ ...settings, decorations: nextDecorations });
  }, [onChange, settings]);

  const updateBackdrop = useCallback((nextBackdrop: BackdropSettings) => {
    onChange({ ...settings, backdrop: nextBackdrop });
  }, [onChange, settings]);

  const resetSize = useCallback(() => {
    onChange({ ...settings, size: DEFAULT_LAYOUT_SETTINGS.size });
  }, [onChange, settings]);

  const resetRingDistance = useCallback(() => {
    onChange({ ...settings, ringDistance: DEFAULT_LAYOUT_SETTINGS.ringDistance });
  }, [onChange, settings]);

  const resetDecorations = useCallback(() => {
    onChange({ ...settings, decorations: DEFAULT_LAYOUT_SETTINGS.decorations });
  }, [onChange, settings]);

  const resetBackdrop = useCallback(() => {
    onChange({ ...settings, backdrop: DEFAULT_BACKDROP_SETTINGS });
  }, [onChange, settings]);

  if (collapsed) {
    return (
      <button
        type="button"
        data-component="layout-adjuster-pill"
        aria-label="Open layout adjuster"
        style={{ ...buildPillButtonStyle(), position: "absolute", top: 12, left: 12, zIndex: 4 }}
        onClick={() => setCollapsed(false)}
      >
        layout
      </button>
    );
  }

  return (
    <div
      data-component="layout-adjuster-panel"
      role="group"
      aria-label="Galaxy layout adjuster"
      style={buildContainerStyle()}
    >
      <div style={buildHeaderStyle()}>
        <span>layout adjuster</span>
        <button
          type="button"
          data-control="layout-collapse"
          aria-label="Collapse layout adjuster"
          style={buildCloseButtonStyle()}
          onClick={() => setCollapsed(true)}
        >
          ×
        </button>
      </div>
      <button
        type="button"
        data-section="size"
        aria-expanded={openSection === "size"}
        style={buildSectionHeaderStyle(openSection === "size")}
        onClick={() => setOpenSection(openSection === "size" ? "ringDistance" : "size")}
      >
        <span>size</span>
        <span aria-hidden="true">{openSection === "size" ? "−" : "+"}</span>
      </button>
      {openSection === "size" ? (
        <div style={buildSectionBodyStyle()}>
          <AxisControls
            axis={settings.size}
            onChange={updateSize}
            previewFn={(loc) => applySizeCurve(loc, settings.size)}
          />
          <button
            type="button"
            data-control="reset-size"
            style={buildResetButtonStyle()}
            onClick={resetSize}
          >
            reset
          </button>
        </div>
      ) : null}
      <button
        type="button"
        data-section="ringDistance"
        aria-expanded={openSection === "ringDistance"}
        style={buildSectionHeaderStyle(openSection === "ringDistance")}
        onClick={() => setOpenSection(openSection === "ringDistance" ? "decorations" : "ringDistance")}
      >
        <span>ring distance</span>
        <span aria-hidden="true">{openSection === "ringDistance" ? "−" : "+"}</span>
      </button>
      {openSection === "ringDistance" ? (
        <div style={buildSectionBodyStyle()}>
          <RingAxisControls
            axis={settings.ringDistance}
            onChange={updateRingDistance}
            previewFn={(loc) => applyRingCurve(loc, settings.ringDistance)}
          />
          <button
            type="button"
            data-control="reset-ringDistance"
            style={buildResetButtonStyle()}
            onClick={resetRingDistance}
          >
            reset
          </button>
        </div>
      ) : null}
      <button
        type="button"
        data-section="decorations"
        aria-expanded={openSection === "decorations"}
        style={buildSectionHeaderStyle(openSection === "decorations")}
        onClick={() => setOpenSection(openSection === "decorations" ? "backdrop" : "decorations")}
      >
        <span>decorations</span>
        <span aria-hidden="true">{openSection === "decorations" ? "−" : "+"}</span>
      </button>
      {openSection === "decorations" ? (
        <div style={buildSectionBodyStyle()}>
          <DecorationControls
            decorations={settings.decorations}
            onChange={updateDecorations}
          />
          <button
            type="button"
            data-control="reset-decorations"
            style={buildResetButtonStyle()}
            onClick={resetDecorations}
          >
            reset
          </button>
        </div>
      ) : null}
      <button
        type="button"
        data-section="backdrop"
        aria-expanded={openSection === "backdrop"}
        style={buildSectionHeaderStyle(openSection === "backdrop")}
        onClick={() => setOpenSection(openSection === "backdrop" ? "size" : "backdrop")}
      >
        <span>backdrop</span>
        <span aria-hidden="true">{openSection === "backdrop" ? "-" : "+"}</span>
      </button>
      {openSection === "backdrop" ? (
        <div style={buildSectionBodyStyle()}>
          <BackdropControls
            backdrop={settings.backdrop}
            onChange={updateBackdrop}
          />
          <button
            type="button"
            data-control="reset-backdrop"
            style={buildResetButtonStyle()}
            onClick={resetBackdrop}
          >
            reset
          </button>
        </div>
      ) : null}
    </div>
  );
}
