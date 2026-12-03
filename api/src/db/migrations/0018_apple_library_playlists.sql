-- #244: the Apple Music library playlist a player created for a round, so a second tap opens it
-- instead of creating a duplicate. Additive: one new table.
CREATE TABLE IF NOT EXISTS apple_library_playlists (
  round_id UUID NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  library_playlist_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (round_id, account_id)
);
