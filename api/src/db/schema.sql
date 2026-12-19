CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  display_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Repeat-safe fixes for accounts tables created before #46. A magic-link or Google user never
-- sets a password, so password_hash is nullable; google_sub is a column rather than an
-- identities table because there is exactly one provider and an account has at most one login.
ALTER TABLE accounts ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS google_sub TEXT UNIQUE;

-- #114: profile picture, stored inline (see the ponytail note in routes/accounts.ts).
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS avatar BYTEA;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS avatar_content_type TEXT;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS avatar_updated_at TIMESTAMPTZ;

-- #143: set when the account is deleted (scrubbed in place; see DELETE /accounts/me).
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- #176: optional pronouns/pronunciation and About Me.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS pronouns TEXT;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS about_me TEXT;

-- #240: which service a player opens exported playlists in; null until they choose.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS listen_on TEXT CHECK (listen_on IN ('youtube_music', 'apple_music'));

CREATE TABLE IF NOT EXISTS leagues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  season_length INTEGER NOT NULL CHECK (season_length > 0),
  host_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  invite_code TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  concluded_notified_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS rounds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id UUID NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL,
  theme TEXT,
  submission_opens_at TIMESTAMPTZ,
  submission_deadline TIMESTAMPTZ NOT NULL,
  guessing_deadline TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submission_reminder_sent_at TIMESTAMPTZ,
  guessing_reminder_sent_at TIMESTAMPTZ,
  submission_last_call_sent_at TIMESTAMPTZ,
  guessing_last_call_sent_at TIMESTAMPTZ,
  guessing_notified_at TIMESTAMPTZ,
  results_notified_at TIMESTAMPTZ,
  UNIQUE (league_id, round_number)
);

-- Repeat-safe fixes for rounds tables created before #74. The whole season is inserted when the
-- league is created, so rounds 2..N have no theme yet, and created_at is no longer the moment a
-- round's submission window opened -- submission_opens_at records that instead.
ALTER TABLE rounds ALTER COLUMN theme DROP NOT NULL;
ALTER TABLE rounds ADD COLUMN IF NOT EXISTS submission_opens_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS league_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id UUID NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (league_id, account_id)
);

-- Players the host removed; the invite code won't let them back in.
CREATE TABLE IF NOT EXISTS league_removed (
  league_id UUID NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY (league_id, account_id)
);

CREATE TABLE IF NOT EXISTS submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id UUID NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  service TEXT NOT NULL CHECK (service IN ('youtube_music', 'bandcamp', 'apple_music')),
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  isrc TEXT,
  comment TEXT,
  guessing_note TEXT,
  art_id BIGINT,
  page_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (round_id, account_id)
);

CREATE TABLE IF NOT EXISTS guesses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id UUID NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  guesser_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  guessed_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (submission_id, guesser_account_id)
);

-- #101: replies to a guess's comment (or to another reply), and emoji reactions on a comment (the
-- guess), a reply, or the submitted track itself. Deleting a reply deletes the replies under it.
CREATE TABLE IF NOT EXISTS guess_replies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guess_id UUID NOT NULL REFERENCES guesses(id) ON DELETE CASCADE,
  parent_reply_id UUID REFERENCES guess_replies(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS comment_reactions (
  submission_id UUID REFERENCES submissions(id) ON DELETE CASCADE,
  guess_id UUID REFERENCES guesses(id) ON DELETE CASCADE,
  reply_id UUID REFERENCES guess_replies(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  CHECK (num_nonnulls(submission_id, guess_id, reply_id) = 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS comment_reactions_submission_uniq ON comment_reactions (submission_id, account_id, emoji) WHERE submission_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS comment_reactions_guess_uniq ON comment_reactions (guess_id, account_id, emoji) WHERE guess_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS comment_reactions_reply_uniq ON comment_reactions (reply_id, account_id, emoji) WHERE reply_id IS NOT NULL;

-- Private per-player favorites (#105). Never exposed to other players.
CREATE TABLE IF NOT EXISTS favorites (
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  submission_id UUID NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, submission_id)
);

-- A player's personal favorites playlist per service (#109). exported_submission_ids is what has
-- been appended so far, so a re-export adds only newer favorites.
CREATE TABLE IF NOT EXISTS favorite_exports (
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  service TEXT NOT NULL CHECK (service IN ('youtube_music', 'apple_music')),
  playlist_external_id TEXT NOT NULL,
  exported_submission_ids UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, service)
);

-- Global, permanent cross-service match cache (#29): a track is only ever searched for once per
-- service, keyed by ISRC when known else normalized artist+title. A NULL external_id records a
-- confirmed no-match so it's never re-searched either.
CREATE TABLE IF NOT EXISTS track_matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_key TEXT NOT NULL,
  service TEXT NOT NULL CHECK (service IN ('youtube_music', 'apple_music')),
  external_id TEXT,
  title TEXT,
  artist TEXT,
  isrc TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_key, service)
);

-- Tracks that a round's cross-service export has already run for a given player+service, so it
-- runs at most once per round rather than re-matching/re-appending on every request. A
-- youtube_music export is read back per round+service, ignoring account_id: the playlist is the same
-- for everyone, so the first player's row is the link every player in the round gets.
-- playlist_external_id holds the matched video ids, comma-joined (#215); older rows hold a PL... id.
CREATE TABLE IF NOT EXISTS round_exports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id UUID NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  service TEXT NOT NULL CHECK (service IN ('youtube_music', 'apple_music')),
  playlist_external_id TEXT,
  matched_submission_ids UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (round_id, account_id, service)
);

-- The Apple Music library playlist a player created for a round (#244), so it is never created twice.
CREATE TABLE IF NOT EXISTS apple_library_playlists (
  round_id UUID NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  library_playlist_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (round_id, account_id)
);

-- Per-account on/off toggle for each notification delivery channel (#30). No per-league or
-- per-notification-type granularity; a missing row means both channels default to enabled.
CREATE TABLE IF NOT EXISTS notification_settings (
  account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  push_enabled BOOLEAN NOT NULL DEFAULT true,
  email_enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Device push tokens/subscriptions an account has registered, so a reminder or alert can reach them.
CREATE TABLE IF NOT EXISTS push_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('expo', 'web')),
  token TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, platform, token)
);

-- Expo push tickets awaiting a receipt, so the sweep can prune tokens Expo reports as dead.
CREATE TABLE IF NOT EXISTS push_receipts (
  ticket_id TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- In-app notification inbox. Always populated regardless of the push/email toggles above, since
-- the inbox itself has no channel toggle per #30's acceptance criteria.
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('submission_reminder', 'guessing_reminder', 'submission_last_call', 'guessing_last_call', 'guessing_open', 'results_ready', 'season_concluded', 'comment_reply', 'comment_reaction', 'track_favorite')),
  round_id UUID REFERENCES rounds(id) ON DELETE CASCADE,
  league_id UUID REFERENCES leagues(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Single-use, hashed tokens backing password reset, magic-link sign-in and the Google handoff
-- (#46). Only the sha256 of the token is stored, so a database dump is not a pile of usable links.
CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash TEXT PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('password_reset', 'sign_in')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_tokens_account_created_idx ON auth_tokens (account_id, created_at);

-- Sign-out's revocation list. Session tokens are stateless signed payloads, so signing out cannot
-- un-sign one -- the only way to kill a token before its TTL is to record it here and have
-- requireAuth check (#64). One row per revoked token, not a version on accounts: signing out on
-- the phone must leave the laptop signed in. Stores the sha256, same as auth_tokens, so a database
-- dump is not a pile of live bearer tokens.
CREATE TABLE IF NOT EXISTS revoked_sessions (
  token_hash TEXT PRIMARY KEY,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- #144: App Store 1.2. A report on a comment (guess), reply, or an account's avatar or display
-- name. target_id is the guess/reply/account id, deliberately not a foreign key: the report must
-- outlive a deleted comment. Reviewed by hand; the owner is emailed on each one.
CREATE TABLE IF NOT EXISTS reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
  reported_account_id UUID NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('comment', 'reply', 'avatar', 'display_name')),
  target_id UUID NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('spam', 'harassment', 'inappropriate', 'other')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- (reports_once_idx, one report per reporter per target, comes from migration 0011, which dedupes first.)

-- One player hiding another's comments, replies and reactions from their own results.
CREATE TABLE IF NOT EXISTS blocks (
  blocker_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  blocked_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id)
);
