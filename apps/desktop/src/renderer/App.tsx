import { useEffect, useState, type ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import { Webgl2DiagnosticScreen, probeWebgl2Support } from "@andromeda/renderer/webgl2Diagnostics";
import type { Webgl2SupportReport } from "@andromeda/renderer/webgl2Diagnostics";

type BootStatus = "checking" | "renderer-ready" | "renderer-unsupported";

export function App(): ReactElement {
  const [bootStatus, setBootStatus] = useState<BootStatus>("checking");
  const [report, setReport] = useState<Webgl2SupportReport | null>(null);

  useEffect(() => {
    const supportReport = probeWebgl2Support();
    setReport(supportReport);
    setBootStatus(supportReport.status === "supported" ? "renderer-ready" : "renderer-unsupported");
  }, []);

  if (bootStatus === "checking" || report === null) {
    return <BootingShell />;
  }

  if (bootStatus === "renderer-unsupported") {
    return <Webgl2DiagnosticScreen report={report} />;
  }

  return <ShellPlaceholder />;
}

function BootingShell(): ReactElement {
  const surfaceColor = readDesignTokenValue("appChrome.shellSurface");
  const textColor = readDesignTokenValue("appChrome.textSecondary");
  return (
    <main
      style={{
        backgroundColor: surfaceColor,
        color: textColor,
        width: "100%",
        height: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
      }}
    >
      <p>Probing renderer...</p>
    </main>
  );
}

function ShellPlaceholder(): ReactElement {
  const surfaceColor = readDesignTokenValue("appChrome.shellSurface");
  const primaryText = readDesignTokenValue("appChrome.textPrimary");
  const secondaryText = readDesignTokenValue("appChrome.textSecondary");
  return (
    <main
      style={{
        backgroundColor: surfaceColor,
        color: primaryText,
        width: "100%",
        height: "100vh",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: "12px",
        fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
      }}
    >
      <h1 style={{ margin: 0, fontSize: "1.6rem" }}>Andromeda</h1>
      <p style={{ margin: 0, color: secondaryText }}>WebGL2 renderer detected. Galaxy mounts in Phase 2.</p>
    </main>
  );
}
