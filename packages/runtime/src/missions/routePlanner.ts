import type { GalaxyPosition } from "@andromeda/shared/domain/types";

export interface MissionRoutePlanInput {
  readonly agentHome: GalaxyPosition;
  readonly target: GalaxyPosition;
  readonly waypointHints?: readonly GalaxyPosition[];
}

export interface MissionRoutePlanner {
  plan(input: MissionRoutePlanInput): readonly GalaxyPosition[];
}

const WAYPOINT_COUNT = 32;

/**
 * Cubic bezier route planner that biases the curve toward `agentHome` so missions
 * appear to "launch" from Agent Home before bending in toward the target star.
 *
 * Control points:
 *   c1 = agentHome + 0.33 * (target - agentHome) + bias
 *   c2 = agentHome + 0.66 * (target - agentHome)
 *
 * The bias offsets c1 perpendicular-ish to the line by a fraction of the distance,
 * giving the curve visible arc without depending on camera framing.
 */
export class GalaxyMissionRoutePlanner implements MissionRoutePlanner {
  public plan(input: MissionRoutePlanInput): readonly GalaxyPosition[] {
    const { agentHome, target } = input;

    const deltaX = target.x - agentHome.x;
    const deltaY = target.y - agentHome.y;
    const deltaZ = target.z - agentHome.z;
    const distance = Math.sqrt(deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ);
    const arcMagnitude = distance * 0.25;

    // Build a deterministic, distance-scaled bias vector that doesn't collapse when the
    // delta lies on an axis. Cross with world-up first; if degenerate, fall back to world-right.
    const upX = 0;
    const upY = 1;
    const upZ = 0;
    let biasX = deltaY * upZ - deltaZ * upY;
    let biasY = deltaZ * upX - deltaX * upZ;
    let biasZ = deltaX * upY - deltaY * upX;
    let biasLength = Math.sqrt(biasX * biasX + biasY * biasY + biasZ * biasZ);
    if (biasLength < 1e-6) {
      biasX = 0;
      biasY = 0;
      biasZ = 1;
      biasLength = 1;
    }
    const biasScale = arcMagnitude / biasLength;
    const offsetX = biasX * biasScale;
    const offsetY = biasY * biasScale;
    const offsetZ = biasZ * biasScale;

    const c1: GalaxyPosition = {
      x: agentHome.x + deltaX * 0.33 + offsetX,
      y: agentHome.y + deltaY * 0.33 + offsetY,
      z: agentHome.z + deltaZ * 0.33 + offsetZ
    };
    const c2: GalaxyPosition = {
      x: agentHome.x + deltaX * 0.66 + offsetX * 0.5,
      y: agentHome.y + deltaY * 0.66 + offsetY * 0.5,
      z: agentHome.z + deltaZ * 0.66 + offsetZ * 0.5
    };

    const waypoints: GalaxyPosition[] = [];
    for (let i = 0; i < WAYPOINT_COUNT; i += 1) {
      const t = i / (WAYPOINT_COUNT - 1);
      waypoints.push(cubicBezier(agentHome, c1, c2, target, t));
    }
    return waypoints;
  }
}

function cubicBezier(
  p0: GalaxyPosition,
  p1: GalaxyPosition,
  p2: GalaxyPosition,
  p3: GalaxyPosition,
  t: number
): GalaxyPosition {
  const oneMinusT = 1 - t;
  const a = oneMinusT * oneMinusT * oneMinusT;
  const b = 3 * oneMinusT * oneMinusT * t;
  const c = 3 * oneMinusT * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
    z: a * p0.z + b * p1.z + c * p2.z + d * p3.z
  };
}
