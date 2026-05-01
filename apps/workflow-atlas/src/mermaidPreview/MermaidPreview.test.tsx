import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MermaidPreview } from "./MermaidPreview";

describe("MermaidPreview", () => {
  it("renders source immediately while Mermaid loads lazily in effects", () => {
    const html = renderToStaticMarkup(
      <MermaidPreview mermaid={"flowchart TD\n  A[App] --> B[Runtime]"} />
    );

    expect(html).toContain("mermaidSource");
    expect(html).toContain("A[App]");
  });
});
