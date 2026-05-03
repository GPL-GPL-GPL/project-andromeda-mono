export type VisualBalanceRole = "base-60" | "support-30" | "signal-10" | "system";

export interface DesignTokenDefinition {
  readonly kind: "color" | "dimension" | "duration" | "typography" | "opacity";
  readonly value: string;
  readonly role: VisualBalanceRole;
  readonly description: string;
}

export type DesignTokenNode = DesignTokenDefinition | DesignTokenTree;

export interface DesignTokenTree {
  readonly [key: string]: DesignTokenNode;
}

export const andromedaDesignTokens = {
  appChrome: {
    shellSurface: {
      kind: "color",
      value: "#06080A",
      role: "base-60",
      description: "Primary application void behind all operational surfaces."
    },
    panelSurface: {
      kind: "color",
      value: "#101820",
      role: "support-30",
      description: "Raised operational panel surface."
    },
    controlSurface: {
      kind: "color",
      value: "#182633",
      role: "support-30",
      description: "Interactive controls inside operational panels."
    },
    controlSurfaceHover: {
      kind: "color",
      value: "#243646",
      role: "support-30",
      description: "Hover state for local controls."
    },
    panelBorder: {
      kind: "color",
      value: "#2B3C49",
      role: "support-30",
      description: "Panel boundary line."
    },
    hairline: {
      kind: "color",
      value: "#1A2A35",
      role: "support-30",
      description: "Low-emphasis dividers."
    },
    textPrimary: {
      kind: "color",
      value: "#F2F6F7",
      role: "base-60",
      description: "Main operational text."
    },
    textSecondary: {
      kind: "color",
      value: "#A8B8C2",
      role: "support-30",
      description: "Secondary metadata text."
    },
    focusRing: {
      kind: "color",
      value: "#45D6C6",
      role: "signal-10",
      description: "Keyboard and mission focus signal."
    },
    statusReadySurface: {
      kind: "color",
      value: "#12352E",
      role: "signal-10",
      description: "Ready-state indicator surface."
    },
    statusReadyText: {
      kind: "color",
      value: "#8CE7D6",
      role: "signal-10",
      description: "Ready-state indicator text."
    },
    diagnosticSurface: {
      kind: "color",
      value: "#0B1118",
      role: "base-60",
      description: "Diagnostic screen layered surface for unsupported renderer states."
    },
    diagnosticAccent: {
      kind: "color",
      value: "#E2EAEF",
      role: "support-30",
      description: "Diagnostic screen heading and primary information accent."
    }
  },
  appLayout: {
    pageMargin: {
      kind: "dimension",
      value: "0",
      role: "system",
      description: "Document margin reset."
    },
    shellMinHeight: {
      kind: "dimension",
      value: "100vh",
      role: "system",
      description: "Shell viewport fill."
    },
    shellPadding: {
      kind: "dimension",
      value: "clamp(18px, 3vw, 42px)",
      role: "system",
      description: "Responsive shell inset."
    },
    shellGap: {
      kind: "dimension",
      value: "clamp(14px, 2vw, 28px)",
      role: "system",
      description: "Primary shell gap."
    },
    sidebarWidth: {
      kind: "dimension",
      value: "280px",
      role: "system",
      description: "Minimum operations rail width."
    },
    panelPadding: {
      kind: "dimension",
      value: "18px",
      role: "system",
      description: "Panel inner spacing."
    },
    panelRadius: {
      kind: "dimension",
      value: "8px",
      role: "system",
      description: "Standard panel corner radius."
    },
    panelBorderWidth: {
      kind: "dimension",
      value: "1px",
      role: "system",
      description: "Standard panel boundary width."
    },
    rowGap: {
      kind: "dimension",
      value: "10px",
      role: "system",
      description: "Dense metadata row gap."
    }
  },
  appTypography: {
    bodyFamily: {
      kind: "typography",
      value: "Inter, ui-sans-serif, system-ui, sans-serif",
      role: "system",
      description: "Application text stack."
    },
    monoFamily: {
      kind: "typography",
      value: "JetBrains Mono, SFMono-Regular, Consolas, monospace",
      role: "system",
      description: "Application monospaced text stack."
    },
    labelSize: {
      kind: "typography",
      value: "0.76rem",
      role: "system",
      description: "Metadata label size."
    },
    bodySize: {
      kind: "typography",
      value: "0.94rem",
      role: "system",
      description: "Operational body size."
    },
    titleSize: {
      kind: "typography",
      value: "1.45rem",
      role: "system",
      description: "Shell title size."
    },
    titleLineHeight: {
      kind: "typography",
      value: "1.15",
      role: "system",
      description: "Shell title line height."
    },
    captionSize: {
      kind: "typography",
      value: "0.82rem",
      role: "system",
      description: "Supporting caption size."
    }
  },
  galaxyRealms: {
    agentHomeCore: {
      kind: "color",
      value: "#7CE0D3",
      role: "signal-10",
      description: "Agent home core identity."
    },
    agentHomeHalo: {
      kind: "color",
      value: "#3F8C8F",
      role: "support-30",
      description: "Agent home soft halo, distinct from core, sustaining soft/tron mechanic at distance."
    },
    projectCatalogField: {
      kind: "color",
      value: "#4B87A5",
      role: "support-30",
      description: "Catalog realm field tone."
    },
    projectCatalogGate: {
      kind: "color",
      value: "#86B5CC",
      role: "signal-10",
      description: "Catalog realm orbital archive gate ring for hover and search target."
    },
    historyLedgerWake: {
      kind: "color",
      value: "#8A74C9",
      role: "signal-10",
      description: "Append-only history trace."
    },
    memoryGraphMist: {
      kind: "color",
      value: "#6FB586",
      role: "signal-10",
      description: "Memory graph freshness field."
    },
    skyboxVoid: {
      kind: "color",
      value: "#000000",
      role: "base-60",
      description: "True-black skybox void behind generated backdrop stars."
    },
    skyboxStar: {
      kind: "color",
      value: "#A8B8C2",
      role: "support-30",
      description: "Crisp base star pixel color for the skybox texture."
    },
    skyboxAccentStar: {
      kind: "color",
      value: "#8CE7D6",
      role: "signal-10",
      description: "Sparse accent star pixel color for the skybox texture."
    },
    backgroundNebula: {
      kind: "color",
      value: "#1B2430",
      role: "base-60",
      description: "Renderer background atmospheric depth."
    }
  },
  mechanicalWorlds: {
    selectedProjectCore: {
      kind: "color",
      value: "#D7E3EA",
      role: "base-60",
      description: "Selected project star core."
    },
    activeProjectRim: {
      kind: "color",
      value: "#78B8D8",
      role: "support-30",
      description: "Active project shell rim."
    },
    dormantProjectShell: {
      kind: "color",
      value: "#526270",
      role: "support-30",
      description: "Dormant catalog-only project shell."
    },
    infrastructureWorldCore: {
      kind: "color",
      value: "#50C2A8",
      role: "signal-10",
      description: "Infrastructure world core."
    },
    selectedProjectAtmosphere: {
      kind: "color",
      value: "#A2C7DB",
      role: "support-30",
      description: "Thin atmosphere band on selected project worlds, distinct from rim and glow intensity."
    }
  },
  missionRoutes: {
    activePath: {
      kind: "color",
      value: "#F0C65B",
      role: "signal-10",
      description: "Active mission route energy."
    },
    planningPath: {
      kind: "color",
      value: "#C99A5F",
      role: "signal-10",
      description: "Mission planning route energy."
    }
  },
  runtimeIdentity: {
    andromedaAgent: {
      kind: "color",
      value: "#D7905E",
      role: "signal-10",
      description: "Andromeda agent identity signal."
    }
  },
  modelIdentity: {
    requestedModel: {
      kind: "color",
      value: "#9BC2E6",
      role: "support-30",
      description: "Requested model identity used in execution summaries."
    },
    effectiveModel: {
      kind: "color",
      value: "#B8E986",
      role: "signal-10",
      description: "Effective model identity confirmed by runtime telemetry."
    }
  },
  activitySignals: {
    projectCloud: {
      kind: "color",
      value: "#6DA9C9",
      role: "support-30",
      description: "Low-density project activity cloud in the galaxy view."
    },
    fairyParticle: {
      kind: "color",
      value: "#E7D17E",
      role: "signal-10",
      description: "Sparse active-agent particle signal for aggregated galaxy activity."
    },
    transitionWarp: {
      kind: "color",
      value: "#D9F6F0",
      role: "signal-10",
      description: "Star-warp streaks used while entering a project observatory."
    }
  },
  safetyStates: {
    approved: {
      kind: "color",
      value: "#74C586",
      role: "signal-10",
      description: "Approved autonomy state."
    },
    approvalRequired: {
      kind: "color",
      value: "#E79B43",
      role: "signal-10",
      description: "Approval gate state."
    },
    denied: {
      kind: "color",
      value: "#D85B68",
      role: "signal-10",
      description: "Denied or blocked safety state."
    }
  },
  reviewStates: {
    ready: {
      kind: "color",
      value: "#7ED6C6",
      role: "signal-10",
      description: "Review ready state."
    },
    needsWork: {
      kind: "color",
      value: "#E6B85B",
      role: "signal-10",
      description: "Review needs-work state."
    },
    blocked: {
      kind: "color",
      value: "#D95B72",
      role: "signal-10",
      description: "Review blocked state."
    }
  },
  usageHeat: {
    coolTrace: {
      kind: "color",
      value: "#59728A",
      role: "support-30",
      description: "Low usage or cost trace."
    },
    warmTrace: {
      kind: "color",
      value: "#D3A24F",
      role: "signal-10",
      description: "Rising usage or cost trace."
    },
    hotTrace: {
      kind: "color",
      value: "#D76554",
      role: "signal-10",
      description: "High usage or cost trace."
    }
  },
  workflowAtlas: {
    layerBoundary: {
      kind: "color",
      value: "#7ED6C6",
      role: "signal-10",
      description: "Synthetic Start and End boundary accent for workflow atlas diagrams."
    },
    layerRenderer: {
      kind: "color",
      value: "#7DD3FC",
      role: "signal-10",
      description: "Renderer layer accent for workflow atlas diagrams."
    },
    layerPreload: {
      kind: "color",
      value: "#A7F3D0",
      role: "signal-10",
      description: "Preload layer accent for workflow atlas diagrams."
    },
    layerIpc: {
      kind: "color",
      value: "#FCD34D",
      role: "signal-10",
      description: "IPC layer accent for workflow atlas diagrams."
    },
    layerDomain: {
      kind: "color",
      value: "#C4B5FD",
      role: "signal-10",
      description: "Domain and store layer accent for workflow atlas diagrams."
    },
    layerWorktree: {
      kind: "color",
      value: "#F9A8D4",
      role: "signal-10",
      description: "Worktree layer accent for workflow atlas diagrams."
    },
    layerRuntime: {
      kind: "color",
      value: "#FCA5A5",
      role: "signal-10",
      description: "Runtime layer accent for workflow atlas diagrams."
    },
    layerEvent: {
      kind: "color",
      value: "#93C5FD",
      role: "signal-10",
      description: "Event and projection layer accent for workflow atlas diagrams."
    },
    layerPrompt: {
      kind: "color",
      value: "#FDBA74",
      role: "signal-10",
      description: "Prompt layer accent for workflow atlas diagrams."
    },
    layerLegacy: {
      kind: "color",
      value: "#D95B72",
      role: "signal-10",
      description: "Legacy or migration context accent for workflow atlas diagrams."
    },
    findingError: {
      kind: "color",
      value: "#D95B72",
      role: "signal-10",
      description: "Workflow atlas error finding accent."
    },
    findingWarning: {
      kind: "color",
      value: "#E6B85B",
      role: "signal-10",
      description: "Workflow atlas warning finding accent."
    },
    findingInfo: {
      kind: "color",
      value: "#7ED6C6",
      role: "signal-10",
      description: "Workflow atlas informational finding accent."
    }
  }
} as const satisfies DesignTokenTree;

export type DesignTokenPath = string;

export interface FlattenedDesignToken {
  readonly path: DesignTokenPath;
  readonly segments: readonly string[];
  readonly token: DesignTokenDefinition;
}

function isRecord(value: unknown): value is Readonly<Record<string, DesignTokenNode>> {
  return typeof value === "object" && value !== null;
}

export function isDesignToken(value: unknown): value is DesignTokenDefinition {
  return isRecord(value) && "kind" in value && "value" in value && "role" in value;
}

export function flattenDesignTokens(tree: DesignTokenTree = andromedaDesignTokens): readonly FlattenedDesignToken[] {
  const flattenedTokens: FlattenedDesignToken[] = [];

  const visit = (node: DesignTokenNode, segments: readonly string[]): void => {
    if (isDesignToken(node)) {
      flattenedTokens.push({
        path: segments.join("."),
        segments,
        token: node
      });
      return;
    }

    for (const [segment, childNode] of Object.entries(node)) {
      visit(childNode, [...segments, segment]);
    }
  };

  visit(tree, []);
  return flattenedTokens;
}

export function getDesignToken(path: DesignTokenPath, tree: DesignTokenTree = andromedaDesignTokens): DesignTokenDefinition {
  const segments = path.split(".");
  let cursor: DesignTokenNode | undefined = tree;

  for (const segment of segments) {
    if (!isRecord(cursor) || isDesignToken(cursor)) {
      throw new Error(`Design token path cannot be resolved: ${path}`);
    }

    cursor = cursor[segment];
  }

  if (!isDesignToken(cursor)) {
    throw new Error(`Design token path does not resolve to a token: ${path}`);
  }

  return cursor;
}

export function getColorDesignToken(path: DesignTokenPath): DesignTokenDefinition {
  const token = getDesignToken(path);

  if (token.kind !== "color") {
    throw new Error(`Design token is not a color token: ${path}`);
  }

  return token;
}

export function readDesignTokenValue(path: DesignTokenPath): string {
  return getDesignToken(path).value;
}
