import {
  cloneElement,
  useCallback,
  useId,
  useState,
  type CSSProperties,
  type ReactElement
} from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

import { ANDROMEDA_TERMS, type AndromedaTermKey } from "./terminology";

export interface TermTooltipProps {
  readonly term: AndromedaTermKey;
  readonly children: ReactElement;
  readonly placement?: "top" | "bottom";
}

function buildWrapperStyle(): CSSProperties {
  return {
    position: "relative",
    display: "inline-flex",
    alignItems: "center"
  };
}

function buildTooltipStyle(visible: boolean, placement: "top" | "bottom"): CSSProperties {
  return {
    position: "absolute",
    left: 0,
    [placement === "top" ? "bottom" : "top"]: "calc(100% + 6px)",
    minWidth: "220px",
    maxWidth: "320px",
    padding: "10px 12px",
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    borderColor: readDesignTokenValue("appChrome.panelBorder"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderLeftColor: readDesignTokenValue("appChrome.focusRing"),
    borderLeftWidth: "3px",
    borderRadius: "4px",
    fontFamily: '"Inter", "Segoe UI", system-ui, sans-serif',
    fontSize: "0.78rem",
    lineHeight: 1.5,
    zIndex: 50,
    pointerEvents: "none",
    opacity: visible ? 1 : 0,
    transform: visible ? "translateY(0)" : "translateY(-2px)",
    transition: "opacity 90ms ease-out, transform 90ms ease-out",
    boxShadow: `0 4px 16px ${readDesignTokenValue("appChrome.shellSurface")}`
  };
}

function buildTooltipTitleStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textPrimary"),
    fontSize: "0.82rem",
    fontWeight: 600,
    letterSpacing: "0.04em",
    margin: "0 0 4px 0"
  };
}

function buildTooltipBodyStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textSecondary"),
    margin: 0
  };
}

/**
 * Hover/focus tooltip primitive backed by the terminology dictionary.
 * Wraps any single child element; injects pointer + focus + Escape handlers
 * onto the trigger and renders an always-mounted tooltip span next to it
 * (visibility toggled via opacity so a11y trees stay stable).
 *
 * Trigger is expected to be a focusable element (button, span with tabIndex,
 * etc.). The component does not add tabIndex itself — the trigger owns it.
 */
export function TermTooltip(props: TermTooltipProps): ReactElement {
  const placement = props.placement ?? "bottom";
  const term = ANDROMEDA_TERMS[props.term];
  const [visible, setVisible] = useState<boolean>(false);
  const tooltipId = useId();

  const show = useCallback((): void => setVisible(true), []);
  const hide = useCallback((): void => setVisible(false), []);
  const handleKeyDown = useCallback(
    (event: { key: string }): void => {
      if (event.key === "Escape") {
        setVisible(false);
      }
    },
    []
  );

  // Inject the handlers + aria-describedby onto the existing trigger
  // element. We don't replace its tabIndex / role / styling — the trigger
  // already lives in some surface (button, label, span) and owns those.
  const trigger = cloneElement(props.children, {
    "aria-describedby": tooltipId,
    onPointerEnter: show,
    onPointerLeave: hide,
    onFocus: show,
    onBlur: hide,
    onKeyDown: handleKeyDown
  } as Record<string, unknown>);

  return (
    <span style={buildWrapperStyle()} data-component="andromeda-term-tooltip">
      {trigger}
      <span
        id={tooltipId}
        role="tooltip"
        data-visible={visible ? "true" : "false"}
        data-term={props.term}
        style={buildTooltipStyle(visible, placement)}
      >
        <span style={buildTooltipTitleStyle()}>{term.title}</span>
        <p style={buildTooltipBodyStyle()}>{term.body}</p>
      </span>
    </span>
  );
}
