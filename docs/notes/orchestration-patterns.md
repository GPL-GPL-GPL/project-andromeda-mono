# Orchestration patterns — design notes for the future prompt-processor

**Audience:** Future agents (and the user) designing/iterating on Andromeda's eventual prompt-processor — the feature that takes a rich user prompt, decomposes it into a parallelizable agent plan, spawns each lane as a mission, and orchestrates merges back into `main`.

**Status:** Living document. Drop new observations here as they accrue.

---

## The shape a development spec wants

When we hand-rolled `dev-spec-visuals-2025-04-27.md` for the visuals round, a clear template emerged. The prompt-processor should emit specs in this shape:

```
- Goal + acceptance criteria
- Lane decomposition (the DAG)
- Per-lane:
  * Scope (one paragraph, what + why)
  * File boundary (allowed write set; explicit must-not-modify list)
  * Dependencies on other lanes (hard or soft)
  * Expected LOC (rough)
  * Verification (gates + manual check)
  * Agent brief (paste-ready prompt for the spawned mission)
- Merge / spawn order (recommended sequence)
- Collision risk register (which fields/files multiple lanes will touch, with mitigations)
- Re-review checklist (what to re-validate before fanning out, especially after concurrent edits land)
```

The **agent brief** is the load-bearing piece. It's the prompt that gets sent to a spawned mission. It needs to include enough context that the spawned agent doesn't need to ask clarifying questions, and it needs to reinforce the file boundary so the agent doesn't drift.

---

## Disjoint-package strategy (proven via earlier rounds)

The original Andromeda rounds (Phases 1-7) used a parallel-agent pattern documented in user memory (`feedback_parallel_agent_strategy.md`):

- Each agent gets its own package directory (`packages/catalog`, `packages/renderer`, etc.).
- Disjoint write sets prevent merge collisions.
- The orchestrator (the user, or a future processor) stages + commits sequentially.
- Zero collisions across that whole rollout.

The visuals round (`dev-spec-visuals-2025-04-27.md`) is a **smaller-scale variant**: lanes are smaller than packages, and they overlap on a few files. The pattern still works as long as:

1. The file boundary is explicit per lane.
2. Multi-lane file overlap is enumerated in the collision register with mitigations.
3. Standards are established BEFORE lanes that follow them spawn (e.g., Lane 0 first, then 1+2+3a in parallel).

**Trade-off the orchestrator faces every round:**
- Spawn N concurrent agents and accept some merge friction.
- Vs. establish standards first, then fan out.

Right answer depends on lane size + standard stability. For visuals (small, conventions matter for consistency), serialize the standard. For independent feature work (data layers, IPC plumbing), max parallelism.

---

## File boundaries are the orchestrator's enforcement surface

When the prompt-processor evolves, **the file boundary list is the contract**. The orchestrator should:

- Pre-flight: parse each lane's `allowed` and `must not modify` lists, intersect with other lanes' lists, surface conflicts.
- Post-flight: diff each agent's PR against `main` and reject any change touching a file outside its boundary.
- Mid-flight: if an agent's brief is ambiguous about a file, treat the boundary as authoritative and reject implicit dependencies.

This is also what keeps cross-lane reviews tractable for the human-in-the-loop. The user can read one lane's diff in isolation knowing it can't have side effects in another lane's domain.

---

## Standard-establishing lanes vs feature lanes

In the visuals round, **Lane 0 is a standard-establishing lane** (the layout-pane hover-description convention). Once it lands, every subsequent lane that adds a layout parameter follows the established pattern.

The prompt-processor needs to recognize this pattern in user prompts. Phrases like:

- "this should be standard moving forward"
- "any new X gets Y"
- "every parameter should…"

…signal a standard-establishing lane. The processor should:

1. Extract the standard.
2. Codify it as a separate lane (Lane 0 by convention).
3. Either: serialize it before fan-out (zero friction) or run it concurrently with mitigation language in subsequent lane briefs ("follow the obvious pattern Lane 0 is establishing in parallel").

This is a small but important distinction — it's the difference between a project where conventions calcify and one where they're constantly being re-invented.

---

## Soft vs hard dependencies

- **Hard dep:** Lane B reads a type/symbol that Lane A defines. Lane B cannot start until A merges. (Visuals round Lane 3b on Lane 3a.)
- **Soft dep:** Lane B benefits from Lane A's pattern but doesn't need A's symbols. Lane B can start in parallel with A; its brief just includes "follow this pattern even if Lane A isn't merged yet." Merge friction is acceptable. (Visuals round Lane 2 on Lane 0.)

The prompt-processor should distinguish these and represent the DAG accordingly. Hard deps gate spawn order. Soft deps just need acknowledgement in agent briefs.

---

## Collision risk register: what the orchestrator pre-flights

Two lanes editing the same file is OK as long as:

1. They edit **different sub-regions** (different functions, different JSX subtrees, different lines).
2. The collision is **declared** in the risk register so reviewers know to look.
3. Auto-merge handles 95% of cases; the remaining 5% get manual conflict resolution that's trivial because the regions are non-overlapping.

The orchestrator's pre-flight check should cluster edits by file and flag any file touched by 2+ lanes. For each cluster, it should suggest mitigations:

- Different sub-region? Document and proceed.
- Same sub-region (e.g., both adding to the same Record)? Serialize.
- Same line? Hard collision; refactor the lanes.

---

## Re-review checklist as a first-class section

Every spec should end with a "do before spawning" checklist. The orchestrator can:

- Auto-populate the checklist from the spec's lane file boundaries (e.g., "re-read each modified file against current main").
- Run it as a pre-spawn gate: if any item fails (typecheck broken on `main`, a referenced symbol moved, etc.), refuse to spawn until the user resolves.
- Use it as the artifact handed to the user when something does need human attention.

This was added to the visuals spec after observing that codex was running a hardening pass concurrently with the spec being drafted — the checklist exists specifically so the orchestrator doesn't spawn agents against a stale read of the codebase.

---

## What to add to this doc as we learn

- New lane patterns (e.g., a "bridge lane" for changes that intentionally cross two packages).
- Failure modes (e.g., "agent ignored file boundary; how the orchestrator caught it").
- Orchestrator metrics (e.g., "lanes that hit auto-merge first try vs needed manual resolution").
- Heuristics for lane sizing (e.g., "if a lane > 800 LOC, split it; if < 50 LOC, fold into a sibling").

When in doubt, capture observations as they happen. The prompt-processor's training/rule set is whatever this doc accumulates.
