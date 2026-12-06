-- TornStats spy and personal-stat evidence for weekly battle-stat rankings.
-- One JSON snapshot row per scheduled faction collection keeps D1 writes bounded;
-- completed rows are immutable and preserve source timestamps per member/field.

CREATE TABLE IF NOT EXISTS faction_tornstats_snapshots (
  snapshot_id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL UNIQUE,
  collection_key TEXT NOT NULL UNIQUE,
  faction_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  scheduled_at TEXT NOT NULL,
  started_at TEXT,
  captured_at TEXT,
  completed_at TEXT,
  last_enqueued_at TEXT,
  target_user_ids_json TEXT NOT NULL DEFAULT '[]',
  next_index INTEGER NOT NULL DEFAULT 0 CHECK (next_index >= 0),
  members_json TEXT NOT NULL DEFAULT '[]',
  member_count INTEGER NOT NULL DEFAULT 0 CHECK (member_count >= 0),
  battle_stats_member_count INTEGER NOT NULL DEFAULT 0 CHECK (battle_stats_member_count >= 0),
  fresh_battle_stats_member_count INTEGER NOT NULL DEFAULT 0 CHECK (fresh_battle_stats_member_count >= 0),
  personal_stats_fallback_count INTEGER NOT NULL DEFAULT 0 CHECK (personal_stats_fallback_count >= 0),
  missing_personal_stats_count INTEGER NOT NULL DEFAULT 0 CHECK (missing_personal_stats_count >= 0),
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS faction_tornstats_snapshots_period_idx
  ON faction_tornstats_snapshots(faction_id, status, scheduled_at DESC);
CREATE INDEX IF NOT EXISTS faction_tornstats_snapshots_recent_idx
  ON faction_tornstats_snapshots(faction_id, captured_at DESC);

CREATE TABLE IF NOT EXISTS faction_tornstats_collection_state (
  faction_id TEXT PRIMARY KEY,
  last_success_at TEXT,
  last_run_id TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS faction_tornstats_snapshots_no_update_after_complete
BEFORE UPDATE ON faction_tornstats_snapshots
WHEN OLD.status = 'completed'
BEGIN
  SELECT RAISE(ABORT, 'Completed TornStats snapshots are immutable.');
END;

CREATE TRIGGER IF NOT EXISTS faction_tornstats_snapshots_no_delete
BEFORE DELETE ON faction_tornstats_snapshots
BEGIN
  SELECT RAISE(ABORT, 'TornStats snapshots are retained as weekly reporting evidence.');
END;
