PRAGMA foreign_keys = ON;

-- One latest-only, faction-scoped public roster for the Live Member Status view.
-- Historical roster snapshots remain hourly and immutable; this compact cache
-- is refreshed on demand while the live-status view is open.
CREATE TABLE IF NOT EXISTS faction_live_member_status_cache (
  faction_id TEXT PRIMARY KEY,
  captured_at TEXT,
  member_count INTEGER NOT NULL DEFAULT 0 CHECK (member_count >= 0),
  members_json TEXT NOT NULL DEFAULT '[]',
  last_attempt_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);
