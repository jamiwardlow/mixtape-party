import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { startTestDb, type TestDb } from './testDb.js';
import { buildApp, closeSubmissionWindow, createLeagueWithPlayers } from './testHelpers.js';
import { signYoutubeState } from '../auth.js';
import { YOUTUBE_DAILY_CAP } from '../routes/youtubeExport.js';

let testDb: TestDb;
beforeAll(async () => {
  testDb = await startTestDb();
}, 60_000);
afterEach(async () => {
  await testDb.reset();
});
afterAll(async () => {
  await testDb.teardown();
});

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** A season whose round is past submissions and already exported once, as the results screen does. */
async function setup(youtubeAllowedEmails: string[] | null | undefined) {
  const built = buildApp(testDb.pool, { youtubeAllowedEmails });
  const league = await createLeagueWithPlayers(built.app, 4);
  await closeSubmissionWindow(testDb.pool, league.roundId);
  const exported = await request(built.app).post(`/rounds/${league.roundId}/export`).set(auth(league.members[0].token));
  expect(exported.status).toBe(200);
  return { ...built, ...league, token: league.members[0].token };
}

async function startFlow(app: Express, roundId: string, token: string, native = false) {
  const start = await request(app).post(`/rounds/${roundId}/youtube/start`).set(auth(token)).send({ native });
  expect(start.status).toBe(200);
  const hop = await request(app).get(new URL(start.body.url).pathname + new URL(start.body.url).search);
  expect(hop.status).toBe(302);
  const cookie = (hop.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
  const state = new URL(hop.headers.location).searchParams.get('state')!;
  return { hop, cookie, state };
}

describe('Save to my YouTube (#232)', () => {
  it('is off, and hidden from the screen, when not configured', async () => {
    const { app, roundId, token } = await setup(undefined);
    const status = await request(app).get(`/rounds/${roundId}/youtube`).set(auth(token));
    expect(status.body.enabled).toBe(false);
    const start = await request(app).post(`/rounds/${roundId}/youtube/start`).set(auth(token)).send({});
    expect(start.status).toBe(404);
  });

  it('fails closed for players not on the allow-list', async () => {
    const { app, roundId, token } = await setup([]);
    expect((await request(app).get(`/rounds/${roundId}/youtube`).set(auth(token))).body.enabled).toBe(false);
    expect((await request(app).post(`/rounds/${roundId}/youtube/start`).set(auth(token)).send({})).status).toBe(404);
  });

  it('sends an allowed player to Google for the youtube scope only, with no offline access', async () => {
    const { app, roundId, token } = await setup(null);
    const { hop } = await startFlow(app, roundId, token);
    const url = new URL(hop.headers.location);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/youtube');
    expect(url.searchParams.get('include_granted_scopes')).toBe('true');
    expect(url.searchParams.has('access_type')).toBe(false);
  });

  it('writes the round to YouTube on callback and remembers the playlist', async () => {
    const { app, roundId, token, youtubeCreated } = await setup(null);
    const { cookie, state } = await startFlow(app, roundId, token);

    const cb = await request(app).get('/auth/youtube/callback').query({ code: 'abc', state }).set('Cookie', cookie);
    expect(cb.status).toBe(302);
    expect(cb.headers.location).toBe(`https://app.test/round/${roundId}/results?youtube=ok`);
    expect(youtubeCreated).toHaveLength(1);
    expect(youtubeCreated[0].code).toBe('abc');
    expect(youtubeCreated[0].videoIds.length).toBeGreaterThan(0);

    const status = await request(app).get(`/rounds/${roundId}/youtube`).set(auth(token));
    expect(status.body).toMatchObject({ enabled: true, playlistId: 'PLfake' });
  });

  it('returns native flows to the app scheme', async () => {
    const { app, roundId, token } = await setup(null);
    const { cookie, state } = await startFlow(app, roundId, token, true);
    const cb = await request(app).get('/auth/youtube/callback').query({ code: 'abc', state }).set('Cookie', cookie);
    expect(cb.headers.location).toBe('mixtapeparty://youtube/complete#result=ok');
  });

  it('reports a cancelled consent without writing anything', async () => {
    const { app, roundId, token, youtubeCreated } = await setup(null);
    const { cookie, state } = await startFlow(app, roundId, token);
    const cb = await request(app).get('/auth/youtube/callback').query({ error: 'access_denied', state }).set('Cookie', cookie);
    expect(cb.headers.location).toContain('youtube=cancelled');
    expect(youtubeCreated).toHaveLength(0);
  });

  it('rejects a callback without the browser-binding cookie, or with a foreign state', async () => {
    const { app, roundId, token, youtubeCreated } = await setup(null);
    const { state } = await startFlow(app, roundId, token);
    expect((await request(app).get('/auth/youtube/callback').query({ code: 'abc', state })).status).toBe(400);
    const forged = signYoutubeState('nonce', 'someone', roundId, false, 'wrong-secret');
    const res = await request(app).get('/auth/youtube/callback').query({ code: 'abc', state: forged }).set('Cookie', 'y_state=nonce');
    expect(res.status).toBe(400);
    expect(youtubeCreated).toHaveLength(0);
  });

  it('stops offering the button at the daily cap', async () => {
    const { app, roundId, token } = await setup(null);
    const rounds = await testDb.pool.query<{ id: string }>('SELECT id FROM rounds');
    for (let i = 0; i < YOUTUBE_DAILY_CAP; i++) {
      await testDb.pool.query(
        `INSERT INTO accounts (id, email) VALUES (gen_random_uuid(), $1)`,
        [`cap${i}@example.com`],
      );
    }
    const extra = await testDb.pool.query<{ id: string }>("SELECT id FROM accounts WHERE email LIKE 'cap%'");
    for (const a of extra.rows) {
      await testDb.pool.query('INSERT INTO youtube_library_playlists (round_id, account_id, playlist_id) VALUES ($1, $2, $3)', [rounds.rows[0].id, a.id, 'PLx']);
    }
    expect((await request(app).get(`/rounds/${roundId}/youtube`).set(auth(token))).body.capped).toBe(true);
    expect((await request(app).post(`/rounds/${roundId}/youtube/start`).set(auth(token)).send({})).status).toBe(429);
  });
});

describe('Linking YouTube (#232)', () => {
  async function link(app: Express, token: string, code = 'lc') {
    const start = await request(app).post('/youtube/link/start').set(auth(token)).send({});
    expect(start.status).toBe(200);
    const hop = await request(app).get(new URL(start.body.url).pathname + new URL(start.body.url).search);
    const cookie = (hop.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    const state = new URL(hop.headers.location).searchParams.get('state')!;
    const cb = await request(app).get('/auth/youtube/callback').query({ code, state }).set('Cookie', cookie);
    return { hop, cb };
  }

  it('asks Google for offline access, stores the refresh token sealed, and reports linked', async () => {
    const { app, token, youtubeLink } = await setup(null);
    expect((await request(app).get('/youtube/link').set(auth(token))).body).toEqual({ enabled: true, linked: false });
    const { hop, cb } = await link(app, token);
    const url = new URL(hop.headers.location);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(cb.headers.location).toBe('https://app.test/account?youtubeLink=ok');
    expect(youtubeLink.exchanged).toEqual(['lc']);
    const { rows } = await testDb.pool.query('SELECT refresh_token_sealed FROM youtube_links');
    expect(rows).toHaveLength(1);
    expect(rows[0].refresh_token_sealed).not.toContain('refresh-for-lc');
    expect((await request(app).get('/youtube/link').set(auth(token))).body).toEqual({ enabled: true, linked: true });
  });

  it('is closed to players off the allow-list', async () => {
    const { app, token } = await setup([]);
    expect((await request(app).post('/youtube/link/start').set(auth(token)).send({})).status).toBe(404);
    expect((await request(app).get('/youtube/link').set(auth(token))).body).toEqual({ enabled: false, linked: false });
  });

  it('saves with the stored token, no consent screen', async () => {
    const { app, roundId, token, youtubeCreated } = await setup(null);
    await link(app, token);
    expect((await request(app).get(`/rounds/${roundId}/youtube`).set(auth(token))).body.linked).toBe(true);
    const res = await request(app).post(`/rounds/${roundId}/youtube/save`).set(auth(token));
    expect(res.status).toBe(200);
    expect(youtubeCreated[0].refreshToken).toBe('refresh-for-lc');
    expect((await request(app).get(`/rounds/${roundId}/youtube`).set(auth(token))).body.playlistId).toBe('PLfake');
  });

  it('drops the link and asks to relink when Google has revoked the grant', async () => {
    const { app, roundId, token, youtubeLink } = await setup(null);
    await link(app, token);
    youtubeLink.revokeGrants = true;
    expect((await request(app).post(`/rounds/${roundId}/youtube/save`).set(auth(token))).status).toBe(409);
    expect((await request(app).get('/youtube/link').set(auth(token))).body.linked).toBe(false);
  });

  it.each(['noscope', 'nochannel', 'refused'] as const)('drops a link YouTube refuses to save with (%s) and names why', async (reason) => {
    const { app, roundId, token, youtubeLink } = await setup(null);
    await link(app, token);
    youtubeLink.unusable = reason;
    const res = await request(app).post(`/rounds/${roundId}/youtube/save`).set(auth(token));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(reason);
    expect((await request(app).get('/youtube/link').set(auth(token))).body.linked).toBe(false);
  });

  it('refuses to save without a link', async () => {
    const { app, roundId, token } = await setup(null);
    expect((await request(app).post(`/rounds/${roundId}/youtube/save`).set(auth(token))).status).toBe(409);
  });

  it('unlinks, revoking at Google', async () => {
    const { app, token, youtubeLink } = await setup(null);
    await link(app, token);
    expect((await request(app).delete('/youtube/link').set(auth(token))).status).toBe(204);
    expect(youtubeLink.revoked).toEqual(['refresh-for-lc']);
    expect((await request(app).get('/youtube/link').set(auth(token))).body.linked).toBe(false);
  });

  it.each(['noscope', 'nochannel', 'refused'])('reports a link that could never save (%s) and keeps nothing', async (reason) => {
    const { app, token } = await setup(null);
    const { cb } = await link(app, token, reason);
    expect(cb.headers.location).toBe(`https://app.test/account?youtubeLink=${reason}`);
    expect((await testDb.pool.query('SELECT 1 FROM youtube_links')).rowCount).toBe(0);
    expect((await request(app).get('/youtube/link').set(auth(token))).body.linked).toBe(false);
  });

  it('reports a cancelled link', async () => {
    const { app, token } = await setup(null);
    const start = await request(app).post('/youtube/link/start').set(auth(token)).send({});
    const hop = await request(app).get(new URL(start.body.url).pathname + new URL(start.body.url).search);
    const cookie = (hop.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    const state = new URL(hop.headers.location).searchParams.get('state')!;
    const cb = await request(app).get('/auth/youtube/callback').query({ error: 'access_denied', state }).set('Cookie', cookie);
    expect(cb.headers.location).toBe('https://app.test/account?youtubeLink=cancelled');
  });
});
