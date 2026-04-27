import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

/**
 * Phase 7 sub-task 111 — accessibility constants and helpers for non-3D
 * controls. This module is intentionally tiny: it owns string constants
 * (aria-roledescription text, etc.) and a single contrast-check helper that
 * runs at boot to flag whether the design tokens clear WCAG AA. We do NOT
 * mutate tokens here; the helper only logs.
 */

export const GALAXY_CANVAS_ARIA_ROLE_DESCRIPTION =
  "Interactive 3D project galaxy. Use mouse to navigate or Tab to access keyboard controls in the side panel.";

export const ERROR_BANNER_ARIA_LIVE = "polite" as const;

export const WCAG_AA_NORMAL_TEXT_CONTRAST = 4.5;

interface RgbTriple {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/**
 * Parses a CSS hex color literal into an RGB triple in the [0,255] range.
 * Accepts `#RRGGBB`, `#RRGGBBAA`, `#RGB`, and `#RGBA`. Throws on anything
 * else — callers pass design-token values (validated upstream by the color
 * check), so an unparsable value indicates a token authoring bug.
 */
export function parseHexColor(value: string): RgbTriple {
  const trimmed = value.trim();
  if (!trimmed.startsWith("#")) {
    throw new Error(`Expected hex color literal starting with '#': ${value}`);
  }
  const hex = trimmed.slice(1);

  let r: number;
  let g: number;
  let b: number;
  if (hex.length === 3 || hex.length === 4) {
    const r1 = hex[0];
    const g1 = hex[1];
    const b1 = hex[2];
    if (r1 === undefined || g1 === undefined || b1 === undefined) {
      throw new Error(`Malformed short hex color: ${value}`);
    }
    r = Number.parseInt(`${r1}${r1}`, 16);
    g = Number.parseInt(`${g1}${g1}`, 16);
    b = Number.parseInt(`${b1}${b1}`, 16);
  } else if (hex.length === 6 || hex.length === 8) {
    r = Number.parseInt(hex.slice(0, 2), 16);
    g = Number.parseInt(hex.slice(2, 4), 16);
    b = Number.parseInt(hex.slice(4, 6), 16);
  } else {
    throw new Error(`Unsupported hex color length: ${value}`);
  }

  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    throw new Error(`Hex color contained non-hex digits: ${value}`);
  }

  return { r, g, b };
}

/**
 * Computes relative luminance per WCAG 2.1 (sRGB).
 */
export function relativeLuminance(rgb: RgbTriple): number {
  const channel = (raw: number): number => {
    const c = raw / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const r = channel(rgb.r);
  const g = channel(rgb.g);
  const b = channel(rgb.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Computes WCAG contrast ratio between two colors. Return value in [1, 21].
 */
export function computeContrastRatio(foregroundHex: string, backgroundHex: string): number {
  const lFg = relativeLuminance(parseHexColor(foregroundHex));
  const lBg = relativeLuminance(parseHexColor(backgroundHex));
  const lighter = Math.max(lFg, lBg);
  const darker = Math.min(lFg, lBg);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Returns true iff the contrast ratio meets the WCAG AA threshold for
 * normal-size text (4.5:1).
 */
export function meetsWcagAaNormalText(foregroundHex: string, backgroundHex: string): boolean {
  return computeContrastRatio(foregroundHex, backgroundHex) >= WCAG_AA_NORMAL_TEXT_CONTRAST;
}

interface ContrastWarningSink {
  warn(message: string): void;
}

/**
 * Boot-time contrast check for the primary text/surface pair. Logs a warning
 * via the supplied sink (defaults to `console.warn`) when contrast falls
 * below the WCAG AA threshold. Does NOT mutate tokens.
 */
export function verifyAppChromeContrastAtBoot(
  sink: ContrastWarningSink = console
): void {
  const fg = readDesignTokenValue("appChrome.textPrimary");
  const bg = readDesignTokenValue("appChrome.shellSurface");
  const ratio = computeContrastRatio(fg, bg);
  if (ratio < WCAG_AA_NORMAL_TEXT_CONTRAST) {
    sink.warn(
      `appChrome.textPrimary on appChrome.shellSurface contrast ratio ${ratio.toFixed(
        2
      )}:1 is below WCAG AA (${WCAG_AA_NORMAL_TEXT_CONTRAST}:1) — accessibility regression.`
    );
  }
}
