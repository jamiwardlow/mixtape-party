-- Tell a submitter (anonymously) when someone favorites their track.
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('submission_reminder', 'guessing_reminder', 'submission_last_call', 'guessing_last_call', 'guessing_open', 'results_ready', 'season_concluded', 'comment_reply', 'comment_reaction', 'track_favorite'));
