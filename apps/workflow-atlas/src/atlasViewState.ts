export interface AtlasViewState {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

export function createInitialAtlasViewState(): AtlasViewState {
  return { scale: 0.9, x: 24, y: 24 };
}

export function zoomAtlasView(state: AtlasViewState, factor: number): AtlasViewState {
  return {
    ...state,
    scale: clamp(state.scale * factor, 0.2, 3)
  };
}

export function zoomAtlasViewAt(
  state: AtlasViewState,
  factor: number,
  focalPoint: { readonly x: number; readonly y: number }
): AtlasViewState {
  const nextScale = clamp(state.scale * factor, 0.2, 3);
  const worldX = (focalPoint.x - state.x) / state.scale;
  const worldY = (focalPoint.y - state.y) / state.scale;
  return {
    scale: nextScale,
    x: focalPoint.x - worldX * nextScale,
    y: focalPoint.y - worldY * nextScale
  };
}

export function resetAtlasView(): AtlasViewState {
  return createInitialAtlasViewState();
}

export function fitAtlasView(): AtlasViewState {
  return { scale: 0.62, x: 24, y: 24 };
}

export function fitAtlasViewToBounds(
  bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number }
): AtlasViewState {
  if (bounds.width <= 0 || bounds.height <= 0 || viewport.width <= 0 || viewport.height <= 0) {
    return fitAtlasView();
  }

  const inset = 48;
  const scale = clamp(
    Math.min((viewport.width - inset * 2) / bounds.width, (viewport.height - inset * 2) / bounds.height),
    0.2,
    3
  );

  return {
    scale,
    x: (viewport.width - bounds.width * scale) / 2 - bounds.x * scale,
    y: (viewport.height - bounds.height * scale) / 2 - bounds.y * scale
  };
}

export function panAtlasView(
  state: AtlasViewState,
  delta: { readonly x: number; readonly y: number }
): AtlasViewState {
  return {
    ...state,
    x: state.x + delta.x,
    y: state.y + delta.y
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
