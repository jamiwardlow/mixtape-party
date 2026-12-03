-- #232: the YouTube playlist a player saved for a round, so a second visit opens it, and so the
-- daily cap on the YouTube API quota can count today's saves. Additive: one new table.
CREATE TABLE IF NOT EXISTS youtube_library_playlists (
  round_id UUID NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  playlist_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (round_id, account_id)
);
CREATE INDEX IF NOT EXISTS youtube_library_playlists_created_at ON youtube_library_playlists (created_at);
