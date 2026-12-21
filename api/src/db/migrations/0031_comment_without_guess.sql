-- A guesses row with no guessed player is a comment only: how a player who didn't submit
-- (and so can't guess) still comments on a track. Never scores: a null guess matches nobody.
ALTER TABLE guesses ALTER COLUMN guessed_account_id DROP NOT NULL;
