# Andromeda Mono Session Handoff

**Date:** 2026-04-27
**Branch:** `main`

## Current Direction

Andromeda Mono is a local-first Electron workstation with a WebGL2 galaxy renderer and one live mission runtime: `andromeda-agent`, backed by Anthropic's Claude Agent SDK.

Runtime cleanup is intentional:

- `WorkerRuntime` is `"andromeda-agent"`.
- `WorkerProvider` is `"anthropic"`.
- Usage events are SDK-shaped only.
- Memory compaction is local until SDK-backed compaction is intentionally added.

## Verification

Use these gates before committing:

```bash
npm run verify
npm run -w @andromeda/desktop build
```

The hardcoded visual checker enforces token discipline. Keep colors in `packages/shared/src/design/tokens.ts` or material recipes only.

## Important Surfaces

- Runtime: `packages/runtime/src/runtime/adapters/andromedaAgentAdapter.ts`
- Worktree preview/merge: `packages/runtime/src/missions/worktreeManager.ts`
- Mission IPC: `apps/desktop/src/main/app/missionIpc.ts`
- Mission UI: `apps/desktop/src/renderer/app/MissionsTab.tsx`
- Usage model: `packages/usage/src/types.ts`
- Design tokens: `packages/shared/src/design/tokens.ts`

## Open Work

- Continue tightening mission merge/discard UX around pending worktree files.
- Add SDK usage telemetry when reliable token/cost fields are available.
- Package and acceptance-test the Windows desktop build.
