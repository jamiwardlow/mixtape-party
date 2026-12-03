import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDb, type TestDb } from '../../__tests__/testDb.js';
import { resolveMatch } from '../matchCache.js';
import { isSameRecording } from '../trackIdentity.js';
import type { MatchingService, TrackRef, TrackResult } from '../types.js';

let testDb: TestDb;
beforeAll(async () => {
  testDb = await startTestDb();
});
beforeEach(async () => {
  await testDb.pool.query('DELETE FROM track_matches');
});
afterAll(async () => {
  await testDb.teardown();
});

// Catalog with a 200 s and a 300 s cut of the same song; matches like the real adapters do.
const catalog: TrackResult[] = [
  { externalId: 'short', title: 'Song', artist: 'Artist', durationMs: 200_000, service: 'youtube_music' },
  { externalId: 'long', title: 'Song', artist: 'Artist', durationMs: 300_000, service: 'youtube_music' },
];
function adapter() {
  const calls: TrackRef[] = [];
  const a = {
    service: 'youtube_music',
    match: async (t: TrackRef) => {
      calls.push(t);
      return catalog.find((h) => isSameRecording(t, h)) ?? null;
    },
  } as unknown as MatchingService;
  return { a, calls };
}
const ref = (durationMs?: number, isrc?: string): TrackRef => ({ title: 'Song', artist: 'Artist', isrc, ...(durationMs && { durationMs }) });

describe('resolveMatch', () => {
  it.each([undefined, 'USX123'])('resolves same-titled tracks of different lengths independently (isrc %s)', async (isrc) => {
    const { a } = adapter();
    expect((await resolveMatch(testDb.pool, a, ref(200_000, isrc)))?.externalId).toBe('short');
    expect((await resolveMatch(testDb.pool, a, ref(300_000, isrc)))?.externalId).toBe('long');
    expect((await resolveMatch(testDb.pool, a, ref(201_000, isrc)))?.externalId).toBe('short');
  });

  it('does not reuse a confirmed no-match for a different-length track', async () => {
    const { a } = adapter();
    expect(await resolveMatch(testDb.pool, a, ref(250_000))).toBeNull();
    expect((await resolveMatch(testDb.pool, a, ref(300_000)))?.externalId).toBe('long');
  });

  it('still serves the cache when durations agree or one side is unknown', async () => {
    const { a, calls } = adapter();
    await resolveMatch(testDb.pool, a, ref(200_000));
    await resolveMatch(testDb.pool, a, ref(201_500));
    await resolveMatch(testDb.pool, a, ref());
    expect(calls).toHaveLength(1);
  });

  it('treats a row cached without a duration (pre-#252) as unchanged', async () => {
    const { a, calls } = adapter();
    await testDb.pool.query(
      "INSERT INTO track_matches (match_key, service, external_id, title, artist) VALUES ('ta:song|artist', 'youtube_music', 'old', 'Song', 'Artist')",
    );
    expect((await resolveMatch(testDb.pool, a, ref(300_000)))?.externalId).toBe('old');
    expect(calls).toHaveLength(0);
  });
});
