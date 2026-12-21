-- Apple Music was searched with the remaster tag in the query ("10:15 Saturday Night (2005 Remaster)") and found nothing.
-- Repeat 0026 + 0027 so the fixed search reruns: drop cached no-matches and stored matches of rounds with unmatched tracks.
DELETE FROM track_matches WHERE service = 'apple_music' AND external_id IS NULL;
DELETE FROM round_exports re
WHERE re.service = 'apple_music'
  AND cardinality(re.matched_submission_ids) < (SELECT count(*) FROM submissions s WHERE s.round_id = re.round_id);
