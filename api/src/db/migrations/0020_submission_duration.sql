-- #248: the picked result's duration, so match can tell same-titled cuts apart. Null = unknown; no backfill.
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS duration_ms INTEGER;
