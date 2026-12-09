PRAGMA foreign_keys = ON;

-- Store one TornStats lookup per member and exact fixed-EST weekly faction boundary.
-- A single user spy request returns both battle-stat estimates and any
-- compare.data personal-stat amounts made available by the member's settings.
ALTER TABLE faction_weekly_boundary_runs
  ADD COLUMN battle_stats_run_id TEXT;

CREATE TABLE IF NOT EXISTS faction_battle_stats_collection_runs (
  run_id TEXT PRIMARY KEY,
  collection_key TEXT NOT NULL UNIQUE,
  faction_id TEXT NOT NULL,
  boundary_at TEXT NOT NULL,
  target_user_ids_json TEXT NOT NULL,
  next_index INTEGER NOT NULL DEFAULT 0 CHECK (next_index >= 0),
  available_count INTEGER NOT NULL DEFAULT 0 CHECK (available_count >= 0),
  partial_count INTEGER NOT NULL DEFAULT 0 CHECK (partial_count >= 0),
  unavailable_count INTEGER NOT NULL DEFAULT 0 CHECK (unavailable_count >= 0),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'partial', 'failed')),
  last_enqueued_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE faction_battle_stats_collection_runs
  ADD COLUMN faction_personal_stats_json TEXT;
ALTER TABLE faction_battle_stats_collection_runs
  ADD COLUMN faction_personal_stats_fetched_at TEXT;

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
  spy_type TEXT,
  spy_difference TEXT,
  spy_timestamp_seconds INTEGER,
  spy_age_seconds INTEGER,
  personal_stats_json TEXT NOT NULL DEFAULT '[]',
  personal_stats_timestamp_seconds INTEGER,
  personal_stats_count INTEGER NOT NULL DEFAULT 0,
  collected_at TEXT NOT NULL,
  collection_status TEXT NOT NULL CHECK (collection_status IN ('available', 'stale', 'freshness_unknown', 'personal_only', 'unavailable', 'error')),
  error_status INTEGER,
  UNIQUE (run_id, user_id)
);

CREATE INDEX IF NOT EXISTS faction_battle_stat_snapshots_period_idx
  ON faction_battle_stat_snapshots(faction_id, boundary_at DESC, user_id);

CREATE INDEX IF NOT EXISTS faction_battle_stat_snapshots_member_idx
  ON faction_battle_stat_snapshots(faction_id, user_id, boundary_at DESC);

-- Source snapshots are append-only. Queue retries use INSERT OR IGNORE and
-- checkpoint progress in the same batch, so an accepted boundary cannot drift.
CREATE TRIGGER IF NOT EXISTS faction_battle_stat_snapshots_no_update
BEFORE UPDATE ON faction_battle_stat_snapshots
BEGIN
  SELECT RAISE(ABORT, 'TornStats weekly boundary snapshots are immutable.');
END;

CREATE TRIGGER IF NOT EXISTS faction_battle_stat_snapshots_no_delete
BEFORE DELETE ON faction_battle_stat_snapshots
BEGIN
  SELECT RAISE(ABORT, 'TornStats weekly boundary snapshots are immutable.');
END;

-- Compact cache for the latest Ranked War matrix. Store only faction-member
-- hit counts and war metadata, not entire Torn API payloads.
CREATE TABLE IF NOT EXISTS faction_ranked_war_cache (
  faction_id TEXT PRIMARY KEY,
  wars_json TEXT NOT NULL DEFAULT '[]',
  member_count INTEGER NOT NULL DEFAULT 0,
  war_count INTEGER NOT NULL DEFAULT 0,
  captured_at TEXT NOT NULL,
  cache_status TEXT NOT NULL CHECK (cache_status IN ('complete', 'partial', 'failed')),
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS idx_faction_ranked_war_cache_captured_at ON faction_ranked_war_cache(captured_at);
