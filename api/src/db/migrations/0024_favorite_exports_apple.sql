-- Favorites can be exported to Apple Music too: the row holds the matched song ids (the device writes the
-- library playlist). Relaxes a CHECK only; no data changes.
ALTER TABLE favorite_exports DROP CONSTRAINT IF EXISTS favorite_exports_service_check;
ALTER TABLE favorite_exports ADD CONSTRAINT favorite_exports_service_check CHECK (service IN ('youtube_music', 'apple_music'));
