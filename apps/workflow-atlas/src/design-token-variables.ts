import { flattenDesignTokens } from "@andromeda/shared/design/tokens";

function toKebabCase(segment: string): string {
  return segment.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);
}

export function toCssDesignTokenVariable(segments: readonly string[]): string {
  return `--andromeda-${segments.map(toKebabCase).join("-")}`;
}

export function createDesignTokenCssText(): string {
  const declarations = flattenDesignTokens().map(
    ({ segments, token }) => `  ${toCssDesignTokenVariable(segments)}: ${token.value};`
  );

  return [":root {", ...declarations, "}"].join("\n");
}

export function installDesignTokenVariables(): void {
  if (document.querySelector("[data-andromeda-design-tokens='active']") !== null) {
    return;
  }

  const styleElement = document.createElement("style");
  styleElement.dataset["andromedaDesignTokens"] = "active";
  styleElement.textContent = createDesignTokenCssText();
  document.head.append(styleElement);
}
