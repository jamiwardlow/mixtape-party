-- #240: which service a player opens exported playlists in. Null = never chose; no backfill.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS listen_on TEXT CHECK (listen_on IN ('youtube_music', 'apple_music'));
