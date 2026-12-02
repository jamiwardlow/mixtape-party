import { afterAll, beforeAll, expect, it } from 'vitest';
import { startTestDb, type TestDb } from './testDb.js';

let testDb: TestDb;
beforeAll(async () => {
  testDb = await startTestDb();
}, 60_000);
afterAll(() => testDb.teardown());

// Migrations run on top of schema.sql, so this exercises both: every service CHECK that an Apple
// track can reach admits apple_music, and the rest still reject unknown services.
it('0017 widens the service CHECKs to apple_music', async () => {
  const { rows } = await testDb.pool.query(
    `SELECT conrelid::regclass::text AS tbl, pg_get_constraintdef(oid) AS def
       FROM pg_constraint WHERE conname IN ('submissions_service_check','track_matches_service_check','round_exports_service_check')`,
  );
  expect(rows.map((r) => r.tbl).sort()).toEqual(['round_exports', 'submissions', 'track_matches']);
  for (const r of rows) {
    expect(r.def).toContain('apple_music');
    expect(r.def).toContain('youtube_music');
  }
  expect(rows.find((r) => r.tbl === 'submissions').def).toContain('bandcamp');
});
