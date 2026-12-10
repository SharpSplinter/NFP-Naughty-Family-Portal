PRAGMA foreign_keys = ON;

-- Keep a member-owned Battle Stats snapshot for scheduled hourly refreshes.
-- No API credential material is persisted in this table.
CREATE TABLE IF NOT EXISTS member_battle_stats_snapshots (
  player_id TEXT PRIMARY KEY REFERENCES players(player_id) ON DELETE CASCADE,
  captured_at TEXT,
  source_timestamp INTEGER,
  stats_json TEXT,
  last_attempt_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_member_battle_stats_refresh_attempt
  ON member_battle_stats_snapshots(last_attempt_at, player_id);
