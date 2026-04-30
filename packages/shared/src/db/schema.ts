/**
 * Phase 1 SQLite schema (sql.js-compatible). One DDL statement per array entry
 * so the migration runner can execute them sequentially without parsing
 * compound statements.
 */
export const CATALOG_DB_SCHEMA_VERSION = 4 as const;

export const CATALOG_DB_MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS catalog_entries (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    absolute_path TEXT NOT NULL UNIQUE,
    stack_json TEXT NOT NULL,
    git_state_json TEXT NOT NULL,
    metrics_json TEXT NOT NULL,
    readme_summary TEXT,
    dev_actions_json TEXT NOT NULL,
    local_urls_json TEXT NOT NULL,
    lifecycle TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS scans (
    id TEXT PRIMARY KEY NOT NULL,
    root TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    duration_ms INTEGER,
    entry_count INTEGER,
    status TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS scan_entries (
    scan_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    entry_snapshot_json TEXT NOT NULL,
    snapshot_at TEXT NOT NULL,
    PRIMARY KEY (scan_id, project_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_scan_entries_project_id ON scan_entries (project_id)`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY NOT NULL,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    project_id TEXT,
    mission_id TEXT,
    worker_id TEXT,
    payload_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_events_kind_occurred_at ON events (kind, occurred_at)`,
  `CREATE INDEX IF NOT EXISTS idx_events_project_id ON events (project_id)`,
  `CREATE TABLE IF NOT EXISTS event_correlations (
    event_id TEXT PRIMARY KEY NOT NULL,
    trace_id TEXT NOT NULL,
    execution_run_id TEXT,
    execution_node_id TEXT,
    source_event_id TEXT,
    parent_event_id TEXT,
    fleet_run_id TEXT,
    lane_id TEXT,
    wave_index INTEGER,
    action_kind TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_event_correlations_trace_id ON event_correlations (trace_id)`,
  `CREATE INDEX IF NOT EXISTS idx_event_correlations_execution_run_id ON event_correlations (execution_run_id)`,
  `CREATE INDEX IF NOT EXISTS idx_event_correlations_execution_node_id ON event_correlations (execution_node_id)`,
  `CREATE INDEX IF NOT EXISTS idx_event_correlations_source_event_id ON event_correlations (source_event_id)`,
  `CREATE INDEX IF NOT EXISTS idx_event_correlations_fleet_lane ON event_correlations (fleet_run_id, lane_id)`,
  `CREATE TABLE IF NOT EXISTS selected_stars (
    project_id TEXT PRIMARY KEY NOT NULL,
    selected_at TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    dormant INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS layouts (
    project_id TEXT PRIMARY KEY NOT NULL,
    position_x REAL NOT NULL,
    position_y REAL NOT NULL,
    position_z REAL NOT NULL,
    radius REAL NOT NULL,
    surface_density REAL NOT NULL,
    lod_state TEXT NOT NULL,
    layout_version INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS actions (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    completed_at TEXT,
    denied_reason TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_actions_project_id_requested_at ON actions (project_id, requested_at)`,
  `CREATE TABLE IF NOT EXISTS growth_snapshots (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    file_count INTEGER NOT NULL,
    lines_of_code INTEGER NOT NULL,
    lines_by_language_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_growth_snapshots_project_captured ON growth_snapshots (project_id, captured_at)`,
  `CREATE TABLE IF NOT EXISTS missions (
    id TEXT PRIMARY KEY NOT NULL,
    target_star_id TEXT NOT NULL,
    prompt TEXT NOT NULL,
    runtime TEXT NOT NULL,
    role TEXT NOT NULL,
    sandbox_mode TEXT NOT NULL,
    worktree_path TEXT,
    status TEXT NOT NULL,
    event_stream_id TEXT NOT NULL,
    review_bundle_id TEXT,
    memory_link_ids_json TEXT NOT NULL,
    last_turn_at TEXT,
    fleet_run_id TEXT,
    lane_id TEXT,
    wave_index INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_missions_status ON missions (status)`,
  `CREATE INDEX IF NOT EXISTS idx_missions_runtime ON missions (runtime)`,
  `CREATE INDEX IF NOT EXISTS idx_missions_target_star_id ON missions (target_star_id)`,
  `CREATE INDEX IF NOT EXISTS idx_missions_fleet_run_id ON missions (fleet_run_id)`,
  `CREATE TABLE IF NOT EXISTS fleet_runs (
    id TEXT PRIMARY KEY NOT NULL,
    spec_path TEXT NOT NULL,
    integration_branch TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    status TEXT NOT NULL,
    waves_json TEXT NOT NULL,
    mission_ids_json TEXT NOT NULL,
    target_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    finished_at TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_fleet_runs_status ON fleet_runs (status)`,
  `CREATE INDEX IF NOT EXISTS idx_fleet_runs_created_at ON fleet_runs (created_at)`,
  `CREATE TABLE IF NOT EXISTS execution_runs (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    title TEXT NOT NULL,
    target_json TEXT NOT NULL,
    topology_json TEXT NOT NULL,
    legacy_mission_id TEXT,
    legacy_fleet_run_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_execution_runs_status ON execution_runs (status)`,
  `CREATE INDEX IF NOT EXISTS idx_execution_runs_kind ON execution_runs (kind)`,
  `CREATE INDEX IF NOT EXISTS idx_execution_runs_legacy_mission_id ON execution_runs (legacy_mission_id)`,
  `CREATE INDEX IF NOT EXISTS idx_execution_runs_legacy_fleet_run_id ON execution_runs (legacy_fleet_run_id)`,
  `CREATE TABLE IF NOT EXISTS execution_run_nodes (
    id TEXT PRIMARY KEY NOT NULL,
    execution_run_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    target_star_id TEXT NOT NULL,
    prompt TEXT NOT NULL,
    runtime TEXT NOT NULL,
    role TEXT NOT NULL,
    sandbox_mode TEXT NOT NULL,
    worktree_path TEXT,
    wave_index INTEGER,
    lane_id TEXT,
    depends_on_node_ids_json TEXT NOT NULL,
    legacy_mission_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_execution_run_nodes_run_id ON execution_run_nodes (execution_run_id)`,
  `CREATE INDEX IF NOT EXISTS idx_execution_run_nodes_status ON execution_run_nodes (status)`,
  `CREATE INDEX IF NOT EXISTS idx_execution_run_nodes_legacy_mission_id ON execution_run_nodes (legacy_mission_id)`,
  `CREATE INDEX IF NOT EXISTS idx_execution_run_nodes_lane ON execution_run_nodes (execution_run_id, lane_id)`,
  `CREATE TABLE IF NOT EXISTS model_catalog (
    provider TEXT NOT NULL,
    model_id TEXT NOT NULL,
    identity_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (provider, model_id)
  )`,
  `INSERT OR IGNORE INTO model_catalog (
    provider,
    model_id,
    identity_json,
    created_at,
    updated_at
  ) VALUES (
    'anthropic',
    'claude-sonnet-4-6',
    '{"id":"claude-sonnet-4-6","provider":"anthropic","displayName":"Claude Sonnet 4.6","family":"claude-sonnet","version":"4.6","capabilities":{"contextWindowTokens":null,"supportsToolUse":true,"supportsVision":false,"supportsReasoningTokens":false},"pricing":null}',
    '1970-01-01T00:00:00.000Z',
    '1970-01-01T00:00:00.000Z'
  )`,
  `CREATE TABLE IF NOT EXISTS execution_node_model_assignments (
    execution_node_id TEXT PRIMARY KEY NOT NULL,
    provider TEXT NOT NULL,
    requested_model_id TEXT NOT NULL,
    effective_provider TEXT,
    effective_model_id TEXT,
    routing_policy TEXT NOT NULL,
    fallback_model_ids_json TEXT NOT NULL,
    selection_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_execution_node_model_assignments_requested ON execution_node_model_assignments (provider, requested_model_id)`,
  `CREATE TABLE IF NOT EXISTS usage_events (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    runtime TEXT NOT NULL,
    provider TEXT NOT NULL,
    mission_id TEXT,
    project_id TEXT,
    occurred_at TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cache_write_tokens INTEGER NOT NULL,
    reasoning_tokens INTEGER NOT NULL,
    cost_usd REAL,
    model TEXT,
    payload_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_usage_events_occurred_at ON usage_events (occurred_at)`,
  `CREATE INDEX IF NOT EXISTS idx_usage_events_mission_id ON usage_events (mission_id)`,
  `CREATE INDEX IF NOT EXISTS idx_usage_events_project_id ON usage_events (project_id)`,
  `CREATE TABLE IF NOT EXISTS _schema_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )`
];

/**
 * SQL statement that records (or refreshes) the catalog schema version inside
 * `_schema_meta`. Emitted at the end of a successful migration apply so the
 * on-disk schema version is observable on the next bootstrap. Idempotent via
 * `INSERT OR REPLACE` keyed on the constant id=1 row. Bind the integer
 * version first, the ISO timestamp second.
 */
export const CATALOG_DB_SCHEMA_META_UPSERT =
  `INSERT OR REPLACE INTO _schema_meta (id, version, updated_at) VALUES (1, ?, ?)` as const;

/**
 * SQL statement that reads the recorded schema version from `_schema_meta`.
 * Returns zero rows when the table is empty (fresh DB or one that predates
 * this meta table); the bootstrap treats that as `version === null` and
 * proceeds with the normal migration apply.
 */
export const CATALOG_DB_SCHEMA_META_SELECT =
  `SELECT version FROM _schema_meta WHERE id = 1` as const;
