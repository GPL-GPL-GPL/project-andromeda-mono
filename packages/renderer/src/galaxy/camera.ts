import { PerspectiveCamera, Vector3 } from "three";

import type { GalaxyPosition } from "@andromeda/shared/domain/types";

export type CameraTarget =
  | { readonly kind: "free" }
  | { readonly kind: "agentHome" }
  | { readonly kind: "projectStar"; readonly starId: string }
  | { readonly kind: "minimapPin"; readonly position: GalaxyPosition };

export interface CameraInputBindings {
  readonly focusNextStarKey: string;
  readonly focusPreviousStarKey: string;
  readonly panUpKey: string;
  readonly panDownKey: string;
  readonly panLeftKey: string;
  readonly panRightKey: string;
  readonly zoomInKey: string;
  readonly zoomOutKey: string;
  readonly resetKey: string;
}

export const defaultCameraInputBindings: CameraInputBindings = {
  focusNextStarKey: "Tab",
  focusPreviousStarKey: "Shift+Tab",
  panUpKey: "ArrowUp",
  panDownKey: "ArrowDown",
  panLeftKey: "ArrowLeft",
  panRightKey: "ArrowRight",
  zoomInKey: "Equal",
  zoomOutKey: "Minus",
  resetKey: "Home"
};

export interface CameraPanDelta {
  readonly deltaX: number;
  readonly deltaY: number;
}

export interface FocusableStar {
  readonly starId: string;
  readonly position: GalaxyPosition;
}

export interface GalaxyCameraController {
  focus(target: CameraTarget): void;
  pan(delta: CameraPanDelta): void;
  zoom(deltaZoom: number): void;
  reset(): void;
  attachKeyboard(element: HTMLElement, bindings: CameraInputBindings): () => void;
  getCurrentTarget(): CameraTarget;
}

export interface GalaxyCameraControllerOptions {
  readonly camera: PerspectiveCamera;
  readonly resolveStar?: (starId: string) => FocusableStar | null;
  readonly listStarsInFocusOrder?: () => readonly FocusableStar[];
  readonly defaultPosition?: GalaxyPosition;
  readonly defaultLookAt?: GalaxyPosition;
  readonly panSpeed?: number;
  readonly zoomSpeed?: number;
  readonly keyboardPanStep?: number;
  readonly keyboardZoomStep?: number;
  readonly focusLerpRate?: number;
  readonly minDistance?: number;
  readonly maxDistance?: number;
}

const DEFAULT_AGENT_HOME_POSITION: GalaxyPosition = { x: 0, y: 0, z: 320 };
const DEFAULT_LOOK_AT: GalaxyPosition = { x: 0, y: 0, z: 0 };
const DEFAULT_PAN_SPEED = 0.85;
const DEFAULT_ZOOM_SPEED = 0.0015;
const DEFAULT_KEYBOARD_PAN_STEP = 24;
const DEFAULT_KEYBOARD_ZOOM_STEP = 36;
const DEFAULT_FOCUS_LERP_RATE = 6;
const DEFAULT_MIN_DISTANCE = 8;
const DEFAULT_MAX_DISTANCE = 2400;
const FOCUS_DISTANCE_FROM_TARGET = 96;

function toVector3(position: GalaxyPosition): Vector3 {
  return new Vector3(position.x, position.y, position.z);
}

function readPosition(vector: Vector3): GalaxyPosition {
  return { x: vector.x, y: vector.y, z: vector.z };
}

function getRequestAnimationFrame(): ((callback: FrameRequestCallback) => number) | null {
  const candidate =
    typeof globalThis !== "undefined"
      ? (globalThis as { requestAnimationFrame?: (callback: FrameRequestCallback) => number })
          .requestAnimationFrame
      : undefined;
  return candidate === undefined ? null : candidate.bind(globalThis);
}

function getCancelAnimationFrame(): ((handle: number) => void) | null {
  const candidate =
    typeof globalThis !== "undefined"
      ? (globalThis as { cancelAnimationFrame?: (handle: number) => void }).cancelAnimationFrame
      : undefined;
  return candidate === undefined ? null : candidate.bind(globalThis);
}

function readNow(): number {
  if (
    typeof globalThis !== "undefined" &&
    typeof (globalThis as { performance?: { now(): number } }).performance?.now === "function"
  ) {
    return (globalThis as { performance: { now(): number } }).performance.now();
  }
  return Date.now();
}

function normalizeKeyDescriptor(event: KeyboardEvent): string {
  const segments: string[] = [];
  if (event.shiftKey) {
    segments.push("Shift");
  }
  if (event.ctrlKey) {
    segments.push("Ctrl");
  }
  if (event.altKey) {
    segments.push("Alt");
  }
  if (event.metaKey) {
    segments.push("Meta");
  }
  segments.push(event.code !== "" ? event.code : event.key);
  return segments.join("+");
}

interface CameraSnapshot {
  readonly position: Vector3;
  readonly lookAt: Vector3;
}

export class DefaultGalaxyCameraController implements GalaxyCameraController {
  private readonly camera: PerspectiveCamera;
  private readonly defaultPosition: Vector3;
  private readonly defaultLookAt: Vector3;
  private readonly panSpeed: number;
  private readonly zoomSpeed: number;
  private readonly keyboardPanStep: number;
  private readonly keyboardZoomStep: number;
  private readonly focusLerpRate: number;
  private readonly minDistance: number;
  private readonly maxDistance: number;

  private readonly resolveStar: (starId: string) => FocusableStar | null;
  private readonly listStarsInFocusOrder: () => readonly FocusableStar[];

  private currentLookAt: Vector3;
  private currentTarget: CameraTarget = { kind: "agentHome" };
  private desiredPosition: Vector3;
  private desiredLookAt: Vector3;
  private animationHandle: number | null = null;
  private animationLastTimeMs: number | null = null;

  public constructor(options: GalaxyCameraControllerOptions) {
    this.camera = options.camera;
    this.defaultPosition = toVector3(options.defaultPosition ?? DEFAULT_AGENT_HOME_POSITION);
    this.defaultLookAt = toVector3(options.defaultLookAt ?? DEFAULT_LOOK_AT);
    this.panSpeed = options.panSpeed ?? DEFAULT_PAN_SPEED;
    this.zoomSpeed = options.zoomSpeed ?? DEFAULT_ZOOM_SPEED;
    this.keyboardPanStep = options.keyboardPanStep ?? DEFAULT_KEYBOARD_PAN_STEP;
    this.keyboardZoomStep = options.keyboardZoomStep ?? DEFAULT_KEYBOARD_ZOOM_STEP;
    this.focusLerpRate = options.focusLerpRate ?? DEFAULT_FOCUS_LERP_RATE;
    this.minDistance = options.minDistance ?? DEFAULT_MIN_DISTANCE;
    this.maxDistance = options.maxDistance ?? DEFAULT_MAX_DISTANCE;
    this.resolveStar = options.resolveStar ?? ((): FocusableStar | null => null);
    this.listStarsInFocusOrder = options.listStarsInFocusOrder ?? ((): readonly FocusableStar[] => []);

    this.currentLookAt = this.defaultLookAt.clone();
    this.desiredPosition = this.defaultPosition.clone();
    this.desiredLookAt = this.defaultLookAt.clone();

    this.camera.position.copy(this.desiredPosition);
    this.camera.lookAt(this.desiredLookAt);
  }

  public focus(target: CameraTarget): void {
    this.currentTarget = target;
    const snapshot = this.computeSnapshotForTarget(target);
    this.desiredPosition.copy(snapshot.position);
    this.desiredLookAt.copy(snapshot.lookAt);
    this.startAnimationIfNeeded();
  }

  public pan(delta: CameraPanDelta): void {
    if (!Number.isFinite(delta.deltaX) || !Number.isFinite(delta.deltaY)) {
      return;
    }

    const forward = new Vector3().subVectors(this.currentLookAt, this.camera.position);
    forward.y = 0;
    if (forward.lengthSq() === 0) {
      forward.set(0, 0, -1);
    }
    forward.normalize();

    const worldUp = new Vector3(0, 1, 0);
    const right = new Vector3().crossVectors(forward, worldUp).normalize();
    const up = new Vector3().crossVectors(right, forward).normalize();

    const horizontal = right.multiplyScalar(-delta.deltaX * this.panSpeed);
    const vertical = up.multiplyScalar(delta.deltaY * this.panSpeed);

    this.desiredPosition.add(horizontal).add(vertical);
    this.desiredLookAt.add(horizontal).add(vertical);
    this.currentTarget = { kind: "free" };

    this.startAnimationIfNeeded();
  }

  public zoom(deltaZoom: number): void {
    if (!Number.isFinite(deltaZoom) || deltaZoom === 0) {
      return;
    }

    const offset = new Vector3().subVectors(this.desiredPosition, this.desiredLookAt);
    const currentDistance = offset.length();
    if (currentDistance === 0) {
      offset.set(0, 0, this.minDistance);
    } else {
      offset.normalize();
    }

    const distanceDelta = deltaZoom * this.zoomSpeed * Math.max(currentDistance, this.minDistance);
    const nextDistance = Math.max(
      this.minDistance,
      Math.min(this.maxDistance, currentDistance + distanceDelta)
    );

    this.desiredPosition
      .copy(this.desiredLookAt)
      .add(offset.multiplyScalar(nextDistance));

    this.startAnimationIfNeeded();
  }

  public reset(): void {
    this.currentTarget = { kind: "agentHome" };
    this.desiredPosition.copy(this.defaultPosition);
    this.desiredLookAt.copy(this.defaultLookAt);
    this.startAnimationIfNeeded();
  }

  public attachKeyboard(element: HTMLElement, bindings: CameraInputBindings): () => void {
    const handleKeyDown = (event: KeyboardEvent): void => {
      const descriptor = normalizeKeyDescriptor(event);
      if (descriptor === bindings.focusNextStarKey) {
        event.preventDefault();
        this.focusAdjacentStar(1);
        return;
      }
      if (descriptor === bindings.focusPreviousStarKey) {
        event.preventDefault();
        this.focusAdjacentStar(-1);
        return;
      }
      if (descriptor === bindings.panUpKey) {
        event.preventDefault();
        this.pan({ deltaX: 0, deltaY: this.keyboardPanStep });
        return;
      }
      if (descriptor === bindings.panDownKey) {
        event.preventDefault();
        this.pan({ deltaX: 0, deltaY: -this.keyboardPanStep });
        return;
      }
      if (descriptor === bindings.panLeftKey) {
        event.preventDefault();
        this.pan({ deltaX: -this.keyboardPanStep, deltaY: 0 });
        return;
      }
      if (descriptor === bindings.panRightKey) {
        event.preventDefault();
        this.pan({ deltaX: this.keyboardPanStep, deltaY: 0 });
        return;
      }
      if (descriptor === bindings.zoomInKey) {
        event.preventDefault();
        this.zoom(-this.keyboardZoomStep);
        return;
      }
      if (descriptor === bindings.zoomOutKey) {
        event.preventDefault();
        this.zoom(this.keyboardZoomStep);
        return;
      }
      if (descriptor === bindings.resetKey) {
        event.preventDefault();
        this.reset();
        return;
      }
    };

    element.addEventListener("keydown", handleKeyDown);
    return () => {
      element.removeEventListener("keydown", handleKeyDown);
    };
  }

  public getCurrentTarget(): CameraTarget {
    return this.currentTarget;
  }

  public dispose(): void {
    this.stopAnimation();
  }

  private focusAdjacentStar(direction: 1 | -1): void {
    const stars = this.listStarsInFocusOrder();
    if (stars.length === 0) {
      return;
    }

    const currentStarId =
      this.currentTarget.kind === "projectStar" ? this.currentTarget.starId : null;
    const currentIndex =
      currentStarId === null ? -1 : stars.findIndex((entry) => entry.starId === currentStarId);
    const nextIndex =
      currentIndex === -1
        ? direction === 1
          ? 0
          : stars.length - 1
        : (currentIndex + direction + stars.length) % stars.length;
    const next = stars[nextIndex];
    if (next === undefined) {
      return;
    }
    this.focus({ kind: "projectStar", starId: next.starId });
  }

  private computeSnapshotForTarget(target: CameraTarget): CameraSnapshot {
    if (target.kind === "agentHome") {
      return {
        position: this.defaultPosition.clone(),
        lookAt: this.defaultLookAt.clone()
      };
    }
    if (target.kind === "free") {
      return {
        position: this.desiredPosition.clone(),
        lookAt: this.desiredLookAt.clone()
      };
    }
    if (target.kind === "minimapPin") {
      const lookAt = toVector3(target.position);
      const position = lookAt.clone().add(new Vector3(0, 0, FOCUS_DISTANCE_FROM_TARGET));
      return { position, lookAt };
    }
    const star = this.resolveStar(target.starId);
    if (star === null) {
      return {
        position: this.desiredPosition.clone(),
        lookAt: this.desiredLookAt.clone()
      };
    }
    const lookAt = toVector3(star.position);
    const position = lookAt.clone().add(new Vector3(0, 0, FOCUS_DISTANCE_FROM_TARGET));
    return { position, lookAt };
  }

  private startAnimationIfNeeded(): void {
    if (this.animationHandle !== null) {
      return;
    }
    const requestFrame = getRequestAnimationFrame();
    if (requestFrame === null) {
      this.applyImmediateSnap();
      return;
    }

    this.animationLastTimeMs = readNow();
    const tick = (): void => {
      this.animationHandle = null;
      const now = readNow();
      const previous = this.animationLastTimeMs ?? now;
      const deltaSeconds = Math.max(0, (now - previous) / 1000);
      this.animationLastTimeMs = now;
      const stillAnimating = this.advance(deltaSeconds);
      if (stillAnimating) {
        const nextRequestFrame = getRequestAnimationFrame();
        if (nextRequestFrame !== null) {
          this.animationHandle = nextRequestFrame(tick);
        } else {
          this.applyImmediateSnap();
        }
      } else {
        this.animationLastTimeMs = null;
      }
    };
    this.animationHandle = requestFrame(tick);
  }

  private stopAnimation(): void {
    if (this.animationHandle !== null) {
      const cancelFrame = getCancelAnimationFrame();
      if (cancelFrame !== null) {
        cancelFrame(this.animationHandle);
      }
      this.animationHandle = null;
    }
    this.animationLastTimeMs = null;
  }

  private advance(deltaSeconds: number): boolean {
    const lerpAmount = 1 - Math.exp(-this.focusLerpRate * deltaSeconds);
    const positionDelta = new Vector3().subVectors(this.desiredPosition, this.camera.position);
    const lookAtDelta = new Vector3().subVectors(this.desiredLookAt, this.currentLookAt);

    if (positionDelta.lengthSq() < 1e-4 && lookAtDelta.lengthSq() < 1e-4) {
      this.camera.position.copy(this.desiredPosition);
      this.currentLookAt.copy(this.desiredLookAt);
      this.camera.lookAt(this.currentLookAt);
      return false;
    }

    this.camera.position.addScaledVector(positionDelta, lerpAmount);
    this.currentLookAt.addScaledVector(lookAtDelta, lerpAmount);
    this.camera.lookAt(this.currentLookAt);
    return true;
  }

  private applyImmediateSnap(): void {
    this.camera.position.copy(this.desiredPosition);
    this.currentLookAt.copy(this.desiredLookAt);
    this.camera.lookAt(this.currentLookAt);
  }

  public peekDesiredPosition(): GalaxyPosition {
    return readPosition(this.desiredPosition);
  }

  public peekDesiredLookAt(): GalaxyPosition {
    return readPosition(this.desiredLookAt);
  }
}
