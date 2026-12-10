-- Add explicit faction lineage to the legacy director history and weekly star distribution.
-- Existing director rows are only attributed where the current directory proves the
-- same player/company/faction relationship. Ambiguous historical rows remain NULL.
ALTER TABLE faction_director_snapshots ADD COLUMN faction_id TEXT;

UPDATE faction_director_snapshots
SET faction_id = (
  SELECT cache.faction_id
  FROM faction_member_cache cache
  WHERE cache.player_id = faction_director_snapshots.player_id
    AND cache.company_id = faction_director_snapshots.company_id
    AND cache.is_director = 1
  LIMIT 1
)
WHERE faction_id IS NULL
  AND (
    SELECT COUNT(DISTINCT cache.faction_id)
    FROM faction_member_cache cache
    WHERE cache.player_id = faction_director_snapshots.player_id
      AND cache.company_id = faction_director_snapshots.company_id
      AND cache.is_director = 1
  ) = 1;

CREATE INDEX IF NOT EXISTS faction_director_snapshots_faction_history_idx
  ON faction_director_snapshots(faction_id, player_id, company_id, snapshot_day);

ALTER TABLE faction_star_weekly_counts RENAME TO faction_star_weekly_counts_legacy;

CREATE TABLE faction_star_weekly_counts (
  faction_id TEXT NOT NULL,
  week_key TEXT NOT NULL,
  star_rating INTEGER NOT NULL,
  company_count INTEGER NOT NULL,
  captured_at TEXT NOT NULL,
  PRIMARY KEY (faction_id, week_key, star_rating)
);

-- This table was populated exclusively from faction 8317's directory cache.
INSERT INTO faction_star_weekly_counts (faction_id, week_key, star_rating, company_count, captured_at)
SELECT '8317', week_key, star_rating, company_count, captured_at
FROM faction_star_weekly_counts_legacy;

DROP TABLE faction_star_weekly_counts_legacy;

CREATE INDEX faction_star_weekly_counts_recent_idx
  ON faction_star_weekly_counts(faction_id, week_key DESC);
