import type { ProjectCatalogEntry, ProjectStar } from "@andromeda/shared/domain/types";

const ANGLE_HASH_MODULUS = 0xffffffff;
const STAR_RADIUS_MIN = 2;
const STAR_RADIUS_MAX = 8;
const RING_RADIUS_MIN = 90;
const RING_RADIUS_MAX = 280;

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

function clamp(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

/**
 * Deterministically map a `ProjectCatalogEntry` onto a wide ring in galaxy
 * space. Same id always yields the same angle on the ring. The star's sphere
 * radius scales with logged LOC (clamped 2-8 scene units so they read as
 * stars, not planets); the ring distance from the agent home also scales
 * with LOC (90-280) so larger projects orbit farther out.
 */
export function toProjectStar(entry: ProjectCatalogEntry): ProjectStar {
  const hash = deterministicHash32(entry.id);
  const angle = (hash % ANGLE_HASH_MODULUS) * ((Math.PI * 2) / ANGLE_HASH_MODULUS);
  const linesOfCode = entry.metrics.linesOfCode;
  const logLoc = Math.log10(linesOfCode + 10);
  const starRadius = clamp(logLoc * 1.6, STAR_RADIUS_MIN, STAR_RADIUS_MAX);
  const ringDistance = clamp(80 + logLoc * 38, RING_RADIUS_MIN, RING_RADIUS_MAX);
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
