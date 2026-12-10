PRAGMA foreign_keys = ON;

-- The member's current private Battle Stats snapshot is refreshed hourly from
-- the member-owned Portal key. No API credential material is stored here.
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
