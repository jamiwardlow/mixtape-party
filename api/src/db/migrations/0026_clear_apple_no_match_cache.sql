-- Apple Music no-match verdicts are cached permanently, so they outlive the matcher fixes that would now find the track
-- (title-only retry, "w/" credits). Drop them so the next export re-searches; hits are untouched.
DELETE FROM track_matches WHERE service = 'apple_music' AND external_id IS NULL;
