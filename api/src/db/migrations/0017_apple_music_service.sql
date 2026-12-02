-- Apple Music returns as a service (#235): a fallback search source and export target. Purely
-- additive: each CHECK is widened by one value, so every existing row still satisfies it. No backfill.
ALTER TABLE submissions DROP CONSTRAINT IF EXISTS submissions_service_check;
ALTER TABLE submissions ADD CONSTRAINT submissions_service_check CHECK (service IN ('youtube_music', 'bandcamp', 'apple_music'));

ALTER TABLE track_matches DROP CONSTRAINT IF EXISTS track_matches_service_check;
ALTER TABLE track_matches ADD CONSTRAINT track_matches_service_check CHECK (service IN ('youtube_music', 'apple_music'));

ALTER TABLE round_exports DROP CONSTRAINT IF EXISTS round_exports_service_check;
ALTER TABLE round_exports ADD CONSTRAINT round_exports_service_check CHECK (service IN ('youtube_music', 'apple_music'));
