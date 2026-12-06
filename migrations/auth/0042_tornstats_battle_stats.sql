PRAGMA foreign_keys = ON;

-- One TornStats spy snapshot is stored per member and Sunday 00:00 UTC
-- boundary. The source timestamp is retained separately from collection time:
-- a recent API read is not proof that the underlying spy itself is recent.
ALTER TABLE faction_weekly_boundary_runs
  ADD COLUMN battle_stats_run_id TEXT;

CREATE TABLE IF NOT EXISTS faction_battle_stats_collection_runs (
  run_id TEXT PRIMARY KEY,
  faction_id TEXT NOT NULL,
  boundary_at TEXT NOT NULL,
  target_user_ids_json TEXT NOT NULL,
  next_index INTEGER NOT NULL DEFAULT 0 CHECK (next_index >= 0),
  available_count INTEGER NOT NULL DEFAULT 0 CHECK (available_count >= 0),
  unavailable_count INTEGER NOT NULL DEFAULT 0 CHECK (unavailable_count >= 0),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'partial', 'failed')),
  last_enqueued_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (faction_id, boundary_at)
);

CREATE INDEX IF NOT EXISTS faction_battle_stats_runs_status_idx
  ON faction_battle_stats_collection_runs(status, boundary_at DESC);

CREATE TABLE IF NOT EXISTS faction_battle_stat_snapshots (
  snapshot_id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  faction_id TEXT NOT NULL,
  boundary_at TEXT NOT NULL,
  user_id TEXT NOT NULL,
  member_name TEXT,
  strength REAL,
  defense REAL,
  speed REAL,
  dexterity REAL,
  total REAL,
  source_timestamp_seconds INTEGER,
  source_type TEXT,
  collected_at TEXT NOT NULL,
  collection_status TEXT NOT NULL CHECK (collection_status IN ('available', 'stale', 'future', 'unavailable', 'error')),
  UNIQUE (faction_id, boundary_at, user_id)
);

CREATE INDEX IF NOT EXISTS faction_battle_stat_snapshots_period_idx
  ON faction_battle_stat_snapshots(faction_id, boundary_at DESC, user_id);

CREATE INDEX IF NOT EXISTS faction_battle_stat_snapshots_member_idx
  ON faction_battle_stat_snapshots(faction_id, user_id, boundary_at DESC);
