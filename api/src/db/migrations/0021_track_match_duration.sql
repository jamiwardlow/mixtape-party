-- #252: the duration a cached match verdict was made for (the hit's, or the query's for a no-match), so a
-- cache hit can be rejected for a same-titled track of a different length. Null = unknown; no backfill.
ALTER TABLE track_matches ADD COLUMN IF NOT EXISTS duration_ms INTEGER;
