-- Track incremental gym-log reconciliation after live Battle Stats change.
-- A NULL stop boundary preserves the original full-history collection behavior.
ALTER TABLE gym_training_collection_jobs ADD COLUMN stop_before_timestamp INTEGER;
ALTER TABLE gym_training_collection_jobs ADD COLUMN last_battle_stats_signature TEXT;
