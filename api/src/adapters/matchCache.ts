import type { Pool } from 'pg';
import { sameDuration } from './trackIdentity.js';
import { ServiceUnavailableError, type MatchingService, type TrackRef, type TrackResult } from './types.js';

function matchKeyFor(track: TrackRef): string {
  return track.isrc ? `isrc:${track.isrc}` : `ta:${track.title.trim().toLowerCase()}|${track.artist.trim().toLowerCase()}`;
}

/**
 * Resolves a track against a service's catalog through the global, permanent match cache
 * (`track_matches`): a cache hit (including a confirmed no-match) is reused instead of re-searching.
 * A transient {@link ServiceUnavailableError} is treated as "no match for this attempt" but is
 * never written to the cache, so a later export can retry it.
 */
export async function resolveMatch(pool: Pool, adapter: MatchingService, track: TrackRef): Promise<TrackResult | null> {
  const matchKey = matchKeyFor(track);
  const cached = await pool.query<{ external_id: string | null; title: string; artist: string; isrc: string | null; duration_ms: number | null }>(
    'SELECT external_id, title, artist, isrc, duration_ms FROM track_matches WHERE match_key = $1 AND service = $2',
    [matchKey, adapter.service],
  );
  // The key is duration-blind, so a hit made for a different-length track is bypassed: re-match uncached, leaving the first verdict in place. Unknown on either side = reuse.
  const row = cached.rows[0];
  if (row && sameDuration(track.durationMs, row.duration_ms)) {
    return row.external_id
      ? { externalId: row.external_id, title: row.title, artist: row.artist, isrc: row.isrc ?? undefined, ...(row.duration_ms !== null && { durationMs: row.duration_ms }), service: adapter.service }
      : null;
  }

  let result: TrackResult | null;
  try {
    result = await adapter.match(track);
  } catch (err) {
    // ponytail: callers (export.ts) can't tell this "unavailable, try again later" null apart from a
    // genuine no-match — both land in the same skipped-with-fallback bucket for this export attempt.
    // Add a `reason` field to the resolved result if callers ever need to surface that distinction.
    if (err instanceof ServiceUnavailableError) return null;
    throw err;
  }

  if (row) return result; // key taken by a different-length track; ponytail: one verdict per key, first writer wins
  await pool.query(
    `INSERT INTO track_matches (match_key, service, external_id, title, artist, isrc, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (match_key, service) DO NOTHING`,
    [matchKey, adapter.service, result?.externalId ?? null, result?.title ?? track.title, result?.artist ?? track.artist, result?.isrc ?? track.isrc ?? null, result?.durationMs ?? track.durationMs ?? null],
  );
  return result;
}
