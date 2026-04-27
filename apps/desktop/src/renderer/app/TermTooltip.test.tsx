import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { TermTooltip } from "./TermTooltip";
import { ANDROMEDA_TERMS } from "./terminology";

describe("TermTooltip", () => {
  it("renders the trigger child unchanged in static markup", () => {
    const markup = renderToStaticMarkup(
      <TermTooltip term="role:implementer">
        <span>implementer</span>
      </TermTooltip>
    );
    expect(markup).toContain(">implementer<");
  });

  it("includes the term's title and body in the tooltip span", () => {
    const markup = renderToStaticMarkup(
      <TermTooltip term="role:reviewer">
        <span>reviewer</span>
      </TermTooltip>
    );
    expect(markup).toContain(ANDROMEDA_TERMS["role:reviewer"].title);
    expect(markup).toContain(ANDROMEDA_TERMS["role:reviewer"].body);
  });

  it("links the trigger to the tooltip via aria-describedby", () => {
    const markup = renderToStaticMarkup(
      <TermTooltip term="lifecycle:dormant">
        <span>dormant</span>
      </TermTooltip>
    );
    // Both the aria-describedby attribute and a corresponding id should appear.
    const ariaMatch = /aria-describedby="([^"]+)"/u.exec(markup);
    expect(ariaMatch).not.toBeNull();
    if (ariaMatch !== null) {
      const id = ariaMatch[1];
      expect(id).toBeDefined();
      expect(markup).toContain(`id="${id ?? ""}"`);
    }
  });

  it("starts with the tooltip data-visible flag set to false (closed by default)", () => {
    const markup = renderToStaticMarkup(
      <TermTooltip term="missionStatus:running">
        <span>running</span>
      </TermTooltip>
    );
    expect(markup).toContain('data-visible="false"');
  });

  it("renders the tooltip's role attribute for screen readers", () => {
    const markup = renderToStaticMarkup(
      <TermTooltip term="tab:catalog">
        <span>Catalog</span>
      </TermTooltip>
    );
    expect(markup).toContain('role="tooltip"');
  });
});
