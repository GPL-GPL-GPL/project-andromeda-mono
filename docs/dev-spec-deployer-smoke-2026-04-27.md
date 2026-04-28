# Deployer Smoke Test — Tiny Two-Lane Spec

**Date:** 2026-04-27
**Purpose:** Cheap end-to-end test of the deployer. Two lanes, a hard dep between them, total ~15 LOC of throwaway code. Run before trusting the deployer with a real spec.

---

## Goal

Prove the deployer can:
1. Spawn an agent, have it write a file, commit, validate, merge to integration branch.
2. Run a second wave whose lane forks from the post-wave-1 integration HEAD (not the original base SHA), so it can import from the first lane's output.

Total fresh code: ~15 LOC across two files. Both files live under a fresh `_smoke/` directory that doesn't collide with anything.

After the test passes, `git checkout main && git branch -D deployer/run-<ts> && rm -rf apps/desktop/src/renderer/app/_smoke/` cleans everything up.

---

## Lane S1 — Smoke greeter module

### Scope

Create a tiny utility module that exports a `greet` function. No dependencies on anything else in the repo.

### File boundary

Allowed:
- `apps/desktop/src/renderer/app/_smoke/greeter.ts`

Must not modify: anything else.

### Dependencies

None.

### Expected LOC

~8.

### Agent brief

> Create a single new file at `apps/desktop/src/renderer/app/_smoke/greeter.ts` with this exact content:
>
> ```ts
> export function greet(name: string): string {
>   return `hello, ${name}`;
> }
> ```
>
> Do not create any other files. Do not modify anything outside the listed file boundary. Do not add tests for this file (Lane S2 handles the consumer side and does not need a vitest test for the function itself). Do not import from any other module.

---

## Lane S2 — Smoke greeter consumer

### Scope

Create a tiny module that consumes `greet` from Lane S1. This proves the deployer's per-wave base SHA propagation works: S2's worktree must fork from a SHA that includes S1's commit, otherwise the import fails to typecheck.

### File boundary

Allowed:
- `apps/desktop/src/renderer/app/_smoke/greeting.ts`

Must not modify: anything else.

### Dependencies

**Hard dep on Lane S1**.

### Expected LOC

~5.

### Agent brief

> Create a single new file at `apps/desktop/src/renderer/app/_smoke/greeting.ts` with this exact content:
>
> ```ts
> import { greet } from "./greeter";
>
> export const SMOKE_GREETING: string = greet("deployer");
> ```
>
> Do not create any other files. Do not modify anything outside the listed file boundary. Lane S1 has already merged into the integration branch by the time you run, so `./greeter` resolves at typecheck time.
