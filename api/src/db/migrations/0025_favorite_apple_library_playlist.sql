-- #254: the Apple Music library playlist a player made from their favorites, so the screen can open it after a
-- reload instead of exporting a duplicate. Additive: one nullable column.
ALTER TABLE favorite_exports ADD COLUMN IF NOT EXISTS apple_library_playlist_id TEXT;
