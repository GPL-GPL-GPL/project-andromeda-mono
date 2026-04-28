import type { ProjectCatalogEntry, ProjectStar } from "@andromeda/shared/domain/types";

import {
  applyRingCurve,
  applySizeCurve,
  DEFAULT_LAYOUT_SETTINGS,
  type LayoutSettings
} from "./layoutSettings";

const ANGLE_HASH_MODULUS = 0xffffffff;

/**
 * Stable 32-bit FNV-1a hash of the input string. The renderer runs with
 * `nodeIntegration: false`, so Node's `crypto` module is unavailable; this
 * sync deterministic hash keeps `toProjectStar` pure and side-effect free.
 *
 * The eight low bits drive the ring angle (mod 2π). Different ids yield
 * distinct hashes with overwhelming probability for the project counts we
 * realistically catalog.
 */
function deterministicHash32(input: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Deterministically map a `ProjectCatalogEntry` onto a wide ring in galaxy
 * space. Same id always yields the same angle. Star size and ring distance
 * both derive from LOC through a tunable curve (`settings.size`,
 * `settings.ringDistance`); the layout adjuster panel rewrites these
 * settings live so dev iteration of the visual hierarchy is cheap.
 *
 * `settings` defaults to `DEFAULT_LAYOUT_SETTINGS` so callers without a
 * settings binding (tests, snapshots) keep observing the default behavior.
 */
export function toProjectStar(
  entry: ProjectCatalogEntry,
  settings: LayoutSettings = DEFAULT_LAYOUT_SETTINGS
): ProjectStar {
  const hash = deterministicHash32(entry.id);
  const angle = (hash % ANGLE_HASH_MODULUS) * ((Math.PI * 2) / ANGLE_HASH_MODULUS);
  const linesOfCode = entry.metrics.linesOfCode;
  const starRadius = applySizeCurve(linesOfCode, settings.size);
  const ringDistance = applyRingCurve(linesOfCode, settings.ringDistance);
  // Slight vertical jitter so projects don't stack flat on the equator.
  const verticalJitter = ((hash >>> 12) & 0xff) / 255 - 0.5;

  return {
    catalogEntry: entry,
    position: {
      x: Math.cos(angle) * ringDistance,
      y: verticalJitter * 30,
      z: Math.sin(angle) * ringDistance
    },
    radius: starRadius,
    surfaceDensity: 1,
    lodState: "standard",
    overlays: [],
    activeMissionIds: [],
    activeWorkerIds: [],
    collisionZoneIds: [],
    memoryNodeIds: [],
    usageLedgerIds: []
  };
}
