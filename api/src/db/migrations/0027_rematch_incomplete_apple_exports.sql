-- A round's Apple match is stored once and reused (round_exports), so a track missed before a matcher fix stays missing.
-- Drop the stored match for rounds with unmatched submissions; the next export rebuilds it. Fully matched rounds are untouched.
DELETE FROM round_exports re
WHERE re.service = 'apple_music'
  AND cardinality(re.matched_submission_ids) < (SELECT count(*) FROM submissions s WHERE s.round_id = re.round_id);
