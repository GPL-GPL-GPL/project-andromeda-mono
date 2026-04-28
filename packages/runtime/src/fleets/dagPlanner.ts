import type { Lane, Wave } from "./types.js";

export class DagCycleError extends Error {
  constructor(public readonly involvedLaneIds: readonly string[]) {
    super(
      `Lane dependency graph has a cycle. Involved lanes: ${involvedLaneIds.join(", ")}`
    );
    this.name = "DagCycleError";
  }
}

export function planWaves(lanes: readonly Lane[]): readonly Wave[] {
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  const laneById = new Map<string, Lane>();

  for (const lane of lanes) {
    laneById.set(lane.id, lane);
    indegree.set(lane.id, 0);
    dependents.set(lane.id, []);
  }

  for (const lane of lanes) {
    for (const dep of lane.dependsOn) {
      indegree.set(lane.id, (indegree.get(lane.id) ?? 0) + 1);
      const list = dependents.get(dep);
      if (list) list.push(lane.id);
    }
  }

  const waves: Wave[] = [];
  const remaining = new Set(laneById.keys());
  let waveIndex = 0;

  while (remaining.size > 0) {
    const ready: string[] = [];
    for (const id of remaining) {
      if ((indegree.get(id) ?? 0) === 0) {
        ready.push(id);
      }
    }
    if (ready.length === 0) {
      throw new DagCycleError(Array.from(remaining).sort());
    }

    ready.sort();
    waves.push({ index: waveIndex, laneIds: ready });
    waveIndex += 1;

    for (const id of ready) {
      remaining.delete(id);
      for (const dependent of dependents.get(id) ?? []) {
        indegree.set(dependent, (indegree.get(dependent) ?? 0) - 1);
      }
    }
  }

  return waves;
}

export function summarizePlan(lanes: readonly Lane[], waves: readonly Wave[]): string {
  const out: string[] = [];
  out.push(`Deployment plan: ${lanes.length} lanes, ${waves.length} waves`);
  out.push("");
  for (const wave of waves) {
    out.push(`Wave ${wave.index}: [${wave.laneIds.join(", ")}]`);
    for (const id of wave.laneIds) {
      const lane = lanes.find((l) => l.id === id);
      if (!lane) continue;
      const hard = lane.dependsOn.length ? lane.dependsOn.join(", ") : "(none)";
      const soft = lane.softDeps.length ? lane.softDeps.join(", ") : "(none)";
      out.push(`  ${lane.id}  ${lane.title}`);
      out.push(`    hard deps: ${hard}`);
      out.push(`    soft deps: ${soft}`);
      const pathPreview = lane.ownedPaths.slice(0, 3).join(", ");
      const more = lane.ownedPaths.length > 3 ? `, ... (+${lane.ownedPaths.length - 3} more)` : "";
      out.push(`    paths (${lane.ownedPaths.length}): ${pathPreview}${more}`);
    }
    out.push("");
  }
  return out.join("\n");
}
