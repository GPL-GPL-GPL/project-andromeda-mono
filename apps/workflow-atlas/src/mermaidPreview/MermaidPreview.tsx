import { useEffect, useRef, useState, type ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

export interface MermaidPreviewProps {
  readonly mermaid: string;
}

export function MermaidPreview({ mermaid }: MermaidPreviewProps): ReactElement {
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const renderCount = useRef(0);

  useEffect(() => {
    let cancelled = false;
    renderCount.current += 1;
    const renderId = `workflow-atlas-mermaid-${renderCount.current}`;

    import("mermaid")
      .then(async ({ default: mermaidApi }) => {
        mermaidApi.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: "base",
          themeVariables: {
            background: readDesignTokenValue("appChrome.shellSurface"),
            primaryColor: readDesignTokenValue("appChrome.panelSurface"),
            primaryTextColor: readDesignTokenValue("appChrome.textPrimary"),
            primaryBorderColor: readDesignTokenValue("appChrome.panelBorder"),
            lineColor: readDesignTokenValue("appChrome.textSecondary"),
            secondaryColor: readDesignTokenValue("appChrome.controlSurface"),
            tertiaryColor: readDesignTokenValue("appChrome.diagnosticSurface")
          }
        });
        await mermaidApi.parse(mermaid);
        const rendered = await mermaidApi.render(renderId, mermaid);
        if (!cancelled) {
          setSvg(rendered.svg);
          setError(null);
        }
      })
      .catch((renderError: unknown) => {
        if (!cancelled) {
          setSvg("");
          setError(renderError instanceof Error ? renderError.message : String(renderError));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [mermaid]);

  return (
    <div className="mermaidPreview">
      <div className="mermaidPreviewPane">
        {error === null ? (
          <div className="mermaidPreviewSvg" dangerouslySetInnerHTML={{ __html: svg }} />
        ) : (
          <pre className="renderError">{error}</pre>
        )}
      </div>
      <pre className="mermaidSource">{mermaid}</pre>
    </div>
  );
}
