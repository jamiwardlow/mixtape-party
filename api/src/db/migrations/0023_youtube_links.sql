-- #232: a player's standing YouTube link: the refresh token from a separate, opt-in Google grant,
-- sealed with AES-GCM (src/secretBox.ts), so saving a round needs no new consent screen.
-- Additive: one new table, nothing backfilled.
CREATE TABLE IF NOT EXISTS youtube_links (
  account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  refresh_token_sealed TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
