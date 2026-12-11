-- #262: optional one-line note under a round's theme. Null = none; no backfill.
ALTER TABLE rounds ADD COLUMN IF NOT EXISTS subtitle TEXT;
