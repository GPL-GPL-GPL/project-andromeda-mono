import { createElement, type ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

export type Webgl2SupportStatus =
  | "checking"
  | "supported"
  | "no-dom"
  | "missing-webgl2"
  | "init-failure";

export interface Webgl2SupportReport {
  readonly status: Webgl2SupportStatus;
  readonly reason: string | null;
  readonly extensions: readonly string[];
  readonly maxTextureSize: number;
  readonly maxRenderbufferSize: number;
  readonly probedAt: string;
}

export interface Webgl2SupportProbe {
  probe(canvas?: HTMLCanvasElement): Webgl2SupportReport;
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message.length > 0 ? error.message : error.name;
  }
  if (typeof error === "string") {
    return error;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return "unknown error";
  }
}

function readExtensions(context: WebGL2RenderingContext): readonly string[] {
  try {
    const list = context.getSupportedExtensions();
    if (list === null) {
      return [];
    }
    return Object.freeze([...list]);
  } catch {
    return [];
  }
}

function readNumericParameter(context: WebGL2RenderingContext, parameter: number): number {
  try {
    const value = context.getParameter(parameter);
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

export class DefaultWebgl2SupportProbe implements Webgl2SupportProbe {
  public probe(canvas?: HTMLCanvasElement): Webgl2SupportReport {
    const probedAt = new Date().toISOString();

    if (typeof window === "undefined" || typeof document === "undefined") {
      return {
        status: "no-dom",
        reason: "WebGL2 probe requires a DOM (no window/document available).",
        extensions: [],
        maxTextureSize: 0,
        maxRenderbufferSize: 0,
        probedAt
      };
    }

    let probedCanvas: HTMLCanvasElement | null = null;
    try {
      probedCanvas = canvas ?? document.createElement("canvas");
    } catch (error) {
      return {
        status: "init-failure",
        reason: `canvas element creation threw: ${describeError(error)}`,
        extensions: [],
        maxTextureSize: 0,
        maxRenderbufferSize: 0,
        probedAt
      };
    }

    let context: WebGL2RenderingContext | null = null;
    try {
      const result = probedCanvas.getContext("webgl2", {
        antialias: true,
        powerPreference: "high-performance",
        preserveDrawingBuffer: false
      });
      context = result instanceof WebGL2RenderingContext ? result : null;
    } catch (error) {
      return {
        status: "init-failure",
        reason: `getContext("webgl2") threw: ${describeError(error)}`,
        extensions: [],
        maxTextureSize: 0,
        maxRenderbufferSize: 0,
        probedAt
      };
    }

    if (context === null) {
      return {
        status: "missing-webgl2",
        reason:
          "canvas.getContext(\"webgl2\") returned null. The browser/Electron build does not expose a WebGL2 rendering context.",
        extensions: [],
        maxTextureSize: 0,
        maxRenderbufferSize: 0,
        probedAt
      };
    }

    return {
      status: "supported",
      reason: null,
      extensions: readExtensions(context),
      maxTextureSize: readNumericParameter(context, context.MAX_TEXTURE_SIZE),
      maxRenderbufferSize: readNumericParameter(context, context.MAX_RENDERBUFFER_SIZE),
      probedAt
    };
  }
}

export function probeWebgl2Support(canvas?: HTMLCanvasElement): Webgl2SupportReport {
  return new DefaultWebgl2SupportProbe().probe(canvas);
}

export interface Webgl2DiagnosticScreenProps {
  readonly report: Webgl2SupportReport;
}

interface DiagnosticCopy {
  readonly headline: string;
  readonly description: string;
  readonly remediation: string;
}

function selectDiagnosticCopy(status: Webgl2SupportStatus): DiagnosticCopy {
  switch (status) {
    case "no-dom":
      return {
        headline: "No DOM detected.",
        description:
          "The renderer probe is running in a non-browser context. Andromeda must run inside an Electron renderer process or a browser tab.",
        remediation: "Boot Andromeda via the Electron shell, not headless Node."
      };
    case "missing-webgl2":
      return {
        headline: "WebGL2 is unavailable in this runtime.",
        description:
          "This Andromeda build requires a WebGL2-capable runtime. The current canvas does not return a WebGL2 rendering context.",
        remediation:
          "Update Electron to a recent build, ensure GPU drivers are current, and verify hardware acceleration is enabled in the host."
      };
    case "init-failure":
      return {
        headline: "WebGL2 context creation failed.",
        description:
          "The WebGL2 context request raised an error before the renderer could initialize.",
        remediation: "Capture the failure reason below and retry after restarting the host."
      };
    case "checking":
      return {
        headline: "Checking WebGL2 support...",
        description: "The renderer is probing this runtime for a compatible WebGL2 context.",
        remediation: "Hold while the probe completes."
      };
    case "supported":
      return {
        headline: "WebGL2 support detected.",
        description: "A compatible WebGL2 context is available. The galaxy renderer can mount.",
        remediation: "No action required."
      };
  }
}

export function Webgl2DiagnosticScreen(props: Webgl2DiagnosticScreenProps): ReactElement {
  const { report } = props;
  const surfaceColor = readDesignTokenValue("appChrome.diagnosticSurface");
  const accentColor = readDesignTokenValue("appChrome.diagnosticAccent");
  const deniedColor = readDesignTokenValue("safetyStates.denied");
  const primaryTextColor = readDesignTokenValue("appChrome.textPrimary");
  const secondaryTextColor = readDesignTokenValue("appChrome.textSecondary");
  const shellSurfaceColor = readDesignTokenValue("appChrome.shellSurface");

  const headingId = "andromeda-webgl2-diagnostic-heading";
  const descriptionId = "andromeda-webgl2-diagnostic-description";
  const isUnsupported =
    report.status === "missing-webgl2" ||
    report.status === "init-failure" ||
    report.status === "no-dom";

  const copy = selectDiagnosticCopy(report.status);
  const accentLineColor = isUnsupported ? deniedColor : accentColor;

  const reasonNode =
    report.reason !== null
      ? createElement(
          "p",
          {
            style: {
              color: secondaryTextColor,
              margin: "0",
              fontSize: "0.82rem",
              lineHeight: "1.4"
            }
          },
          report.reason
        )
      : null;

  const extensionCountNode = createElement(
    "p",
    {
      style: {
        color: secondaryTextColor,
        margin: "0",
        fontSize: "0.82rem"
      }
    },
    `WebGL2 extensions observed: ${report.extensions.length}`
  );

  return createElement(
    "section",
    {
      role: "alert",
      "aria-labelledby": headingId,
      "aria-describedby": descriptionId,
      style: {
        backgroundColor: shellSurfaceColor,
        color: primaryTextColor,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: "100%",
        height: "100%",
        minHeight: "100vh",
        padding: "clamp(18px, 3vw, 42px)",
        boxSizing: "border-box",
        fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
      }
    },
    createElement(
      "div",
      {
        style: {
          backgroundColor: surfaceColor,
          color: primaryTextColor,
          borderColor: accentLineColor,
          borderStyle: "solid",
          borderWidth: "1px",
          borderRadius: "8px",
          padding: "clamp(20px, 3vw, 36px)",
          maxWidth: "640px",
          width: "100%",
          display: "flex",
          flexDirection: "column",
          gap: "14px"
        }
      },
      createElement(
        "p",
        {
          style: {
            color: accentLineColor,
            margin: "0",
            fontSize: "0.76rem",
            letterSpacing: "0.08em",
            textTransform: "uppercase"
          }
        },
        `Renderer status: ${report.status}`
      ),
      createElement(
        "h2",
        {
          id: headingId,
          style: {
            color: accentColor,
            margin: "0",
            fontSize: "1.45rem",
            lineHeight: "1.15"
          }
        },
        copy.headline
      ),
      createElement(
        "p",
        {
          id: descriptionId,
          style: {
            color: primaryTextColor,
            margin: "0",
            fontSize: "0.94rem",
            lineHeight: "1.45"
          }
        },
        copy.description
      ),
      createElement(
        "p",
        {
          style: {
            color: secondaryTextColor,
            margin: "0",
            fontSize: "0.82rem",
            lineHeight: "1.45"
          }
        },
        copy.remediation
      ),
      reasonNode,
      extensionCountNode,
      createElement(
        "p",
        {
          style: {
            color: secondaryTextColor,
            margin: "0",
            fontSize: "0.76rem"
          }
        },
        `Probed at ${report.probedAt}`
      )
    )
  );
}
