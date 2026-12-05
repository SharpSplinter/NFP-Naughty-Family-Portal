-- Add the all-star-level denominator to each sparse tracked-company global rank.
-- Existing historical rows are preserved; zero means the denominator was not stored.
ALTER TABLE global_company_rank_snapshots
  ADD COLUMN company_type_count INTEGER NOT NULL DEFAULT 0 CHECK (company_type_count >= 0);
