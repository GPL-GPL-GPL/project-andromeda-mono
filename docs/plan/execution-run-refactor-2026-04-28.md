# Execution Run Refactor

Date: 2026-04-28
Status: Wave 1 foundation in progress

## Goal

Rebuild Andromeda's mission and fleet architecture around a single enterprise execution model. Current `Mission` and `FleetRun` records are legacy migration inputs, not permanent architectural boundaries.

## Target Architecture

```mermaid
flowchart TD
  UI["Unified Operations Workspace"] --> API["Execution Command API"]
  API --> RunSvc["ExecutionRunService"]
  RunSvc --> RunStore["ExecutionRunStore"]
  RunSvc --> Session["AgentSessionService"]
  RunSvc --> Worktree["WorktreeService"]
  RunSvc --> Telemetry["TelemetryService"]

  Session --> SDK["andromeda-agent SDK Adapter"]
  Worktree --> Git["Git Worktree/Merge Engine"]
  Telemetry --> Ledger["Event Ledger"]
  Ledger --> Usage["Usage Projection"]
  Ledger --> Audit["Audit Explorer"]

  RunSvc --> VisualModel["Visual State Model"]
  VisualModel --> Renderer["Galaxy Object Registry"]
  Renderer --> Factory["Token-Based Object Factories"]
```

## Wave Dependency Map

```mermaid
flowchart LR
  A["A Architecture + Shared Contracts"] --> B["B ExecutionRunStore"]
  A --> C["C AgentSessionService"]
  A --> D["D TelemetryService"]
  A --> E["E Command API"]

  B --> F["F Fleet Topology Runtime"]
  C --> F
  D --> F

  B --> G["G Recovery + Migration"]
  D --> G

  A --> H["H Galaxy Object Registry"]
  H --> I["I Unified Operations Workspace"]
  E --> I
  F --> I

  G --> J["J Legacy Removal"]
  I --> J
```

## Wave 1 Deliverables

- Add canonical `ExecutionRun` and `ExecutionRunNode` shared contracts.
- Add telemetry correlation metadata that can trace events and derived usage back to durable sources.
- Add sql.js schema tables for execution runs, execution run nodes, and event correlations.
- Add `ExecutionRunStore` implementations in runtime.
- Add renderer object lifecycle primitives before migrating `scene.ts`.

## Legacy Removal Policy

Temporary compatibility code must name its deletion condition. `MissionStore`, `FleetStore`, split mission/fleet IPC, and split mission/fleet renderer surfaces remain only until migration tests prove parity and the unified workspace ships.
