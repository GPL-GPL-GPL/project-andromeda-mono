# Workflow Atlas Platform

Status: implementation note for the Mermaid-first Workflow Atlas platform.

The atlas treats Mermaid as the versioned source of truth and builds deterministic
inspection artifacts from it. Mermaid remains canonical for authoring,
validation, preview, and export. The app does not depend on Mermaid layout for
large interactive inspection; it consumes generated graph, layout, metadata, and
audit artifacts through a Canvas renderer.

## Architecture

```mermaid
flowchart LR
  MD["Markdown Mermaid fences"] --> ING["atlas ingest-md"]
  BUNDLE["docs/workflows/<workflow-id>"] --> CLI["atlas build-index"]
  ING --> BUNDLE
  CLI --> INDEX["public/workflow-index.json"]
  CLI --> ART["public/workflows/.../artifact.json"]
  ART --> CANVAS["Canvas Atlas renderer"]
  ART --> PANEL["Block assessment panel"]
  ART --> PREVIEW["Lazy Mermaid preview/source"]
  INDEX --> APP["Standalone Workflow Atlas app"]
  APP --> ART
```

## Package Boundaries

- `@andromeda/workflow-atlas` owns manifests, Mermaid fence ingestion,
  flowchart parsing, ELK/fallback layout artifacts, deterministic audits, lazy
  artifact writing, and structural swarm adapters.
- `apps/workflow-atlas` owns the standalone Vite shell, index-first data
  loading, Canvas inspection surface, block assessment panels, and lazy Mermaid
  source/preview.
- `docs/workflows/<workflow-id>` stores versioned bundles:
  `workflow.atlas.json`, `versions/<version-id>/flow.mmd`, and
  `versions/<version-id>/metadata.json`.

## Artifact Model

`workflow-index.json` is loaded first. Each selected version then loads one
`artifact.json` containing the raw Mermaid source, parsed graph, ELK/fallback
layout, metadata, audit findings, and source references. This keeps the app from
loading every workflow into one large corpus before the user chooses a view.

The compatibility `build-corpus` command still exists for older consumers, but
the platform path is `build-index`.

## Audit Scope

V1 audits are deterministic and serializable:

- Mermaid syntax validation.
- Manifest and metadata consistency.
- Duplicate node declarations.
- Edges referencing unresolved nodes.
- Unlabeled high-importance edges.
- Oversized diagrams and subgraphs.
- Prompt/runtime/worktree nodes missing source, prompt, ownership, or
  side-effect metadata.
- Legacy/template nodes without clear `liveWired` status.

No AI rewrite suggestions run in V1. That belongs after ingestion, rendering,
and deterministic assessment are stable.

## Swarm Bridge

The swarm bridge intentionally accepts plain structural objects instead of
runtime imports. It can emit atlas graph and metadata fragments from fleet lanes,
waves, execution topology, prompts, owned paths, side effects, and runtime state.
Runtime wiring into live desktop execution is a later slice.

## Prototype Note

`docs/notes/workflow-atlas.html` is a static prototype for the initial
ExecutionRun map. It is kept as historical design context. The production path is
the standalone Workflow Atlas app under `apps/workflow-atlas`.
