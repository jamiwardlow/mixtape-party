import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { startTestDb, type TestDb } from './testDb.js';
import {
  buildApp as buildTestApp,
  closeGuessingWindow as closeGuessingWindowFor,
  closeSubmissionWindow as closeSubmissionWindowFor,
  createLeagueWithPlayers,
  round1,
  signUp,
} from './testHelpers.js';
import { FAKE_BANDCAMP_URL } from '../adapters/fakeAdapter.js';
import { ServiceUnavailableError } from '../adapters/types.js';
import { YouTubeMusicAdapter } from '../adapters/youtubeMusicAdapter.js';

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

function buildApp() {
  return buildTestApp(testDb.pool);
}

async function closeSubmissionWindow(roundId: string) {
  await closeSubmissionWindowFor(testDb.pool, roundId);
}

async function closeGuessingWindow(roundId: string) {
  await closeGuessingWindowFor(testDb.pool, roundId);
}

function exportRound(app: Express, roundId: string, token: string) {
  return request(app).post(`/rounds/${roundId}/export`).set('Authorization', `Bearer ${token}`);
}

describe('POST /rounds/:roundId/export', () => {
  it('404s for an unknown round', async () => {
    const { app } = buildApp();
    const { members } = await createLeagueWithPlayers(app, 4);

    const res = await exportRound(app, '00000000-0000-0000-0000-000000000000', members[0].token);
    expect(res.status).toBe(404);
  });

  it('rejects a requester who has not joined the season', async () => {
    const { app } = buildApp();
    const { roundId } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    await closeGuessingWindow(roundId);
    const outsider = await signUp(app, 'export-outsider@example.com');

    const res = await exportRound(app, roundId, outsider.token);
    expect(res.status).toBe(403);
  });

  it('rejects export before the submission deadline passes', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);

    const res = await exportRound(app, roundId, members[0].token);
    expect(res.status).toBe(403);
  });

  it('serves the export while guessing is still open', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);

    const res = await exportRound(app, roundId, members[0].token);
    expect(res.status).toBe(200);
    expect(res.body.services[0].status).toBe('ok');
  });

  it('builds a youtube_music playlist matching every non-bandcamp submission', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    await closeGuessingWindow(roundId);

    const res = await exportRound(app, roundId, members[0].token);

    expect(res.status).toBe(200);
    expect(res.body.services).toHaveLength(1);
    const youtubeMusicExport = res.body.services[0];
    expect(youtubeMusicExport.service).toBe('youtube_music');
    expect(youtubeMusicExport.status).toBe('ok');
    expect(youtubeMusicExport.matchedCount).toBe(4);
    expect(youtubeMusicExport.skipped).toEqual([]);
    expect(youtubeMusicExport.playlistExternalId.split(',')).toHaveLength(4);
  });

  it('returns a playlist link built from the playlist id', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    await closeGuessingWindow(roundId);

    const res = await exportRound(app, roundId, members[0].token);

    expect(res.status).toBe(200);
    const youtubeMusicExport = res.body.services.find((s: { service: string }) => s.service === 'youtube_music');
    expect(youtubeMusicExport.playlistUrl).toBe(new YouTubeMusicAdapter().playlistUrl(youtubeMusicExport.playlistExternalId));
  });

  it('shares one youtube_music playlist across every player', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    await closeGuessingWindow(roundId);

    const first = await exportRound(app, roundId, members[0].token);
    const second = await exportRound(app, roundId, members[1].token);

    const youtubeMusicLink = (res: { body: { services: Array<{ service: string; playlistUrl: string }> } }) =>
      res.body.services.find((s) => s.service === 'youtube_music')!.playlistUrl;
    expect(youtubeMusicLink(first)).toBeTruthy();
    expect(youtubeMusicLink(second)).toBe(youtubeMusicLink(first));
  });

  it('never includes a bandcamp submission in an exported playlist', async () => {
    const { app } = buildApp();
    const host = await signUp(app, `host-${Date.now()}@example.com`);
    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Bandcamp League', seasonLength: 8, ...round1 });
    const roundId = created.body.round.id as string;
    const inviteCode = created.body.inviteCode as string;

    const bandcampPlayer = await signUp(app, `bandcamp-player-${Date.now()}@example.com`);
    await request(app).post(`/leagues/invite/${inviteCode}/join`).set('Authorization', `Bearer ${bandcampPlayer.token}`);

    await request(app)
      .post(`/rounds/${roundId}/submissions`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ externalId: 'track-host', title: 'A Fine Song', artist: 'Artist', service: 'youtube_music' });
    await request(app)
      .post(`/rounds/${roundId}/submissions`)
      .set('Authorization', `Bearer ${bandcampPlayer.token}`)
      .send({ service: 'bandcamp', url: FAKE_BANDCAMP_URL });

    await closeSubmissionWindow(roundId);
    await closeGuessingWindow(roundId);

    const res = await exportRound(app, roundId, host.token);
    expect(res.status).toBe(200);
    const youtubeMusicExport = res.body.services.find((s: { service: string }) => s.service === 'youtube_music');
    expect(youtubeMusicExport.matchedCount).toBe(1);
    expect(youtubeMusicExport.skipped).toEqual([]); // bandcamp submission is excluded entirely, not skipped-with-fallback
    expect(youtubeMusicExport.playlistExternalId).toBe('track-host');
  });

  it('matches an exportable service with no playlist of its own into the playlists (#267)', async () => {
    const { app, bandcampAdapter } = buildApp();
    // Stands in for a service whose picks go into playlists but that has no playlist (and no match) itself.
    Object.assign(bandcampAdapter, { exportable: true });
    const host = await signUp(app, `host-${Date.now()}@example.com`);
    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Bandcamp League', seasonLength: 8, ...round1 });
    const roundId = created.body.round.id as string;
    const player = await signUp(app, `bandcamp-player-${Date.now()}@example.com`);
    await request(app).post(`/leagues/invite/${created.body.inviteCode}/join`).set('Authorization', `Bearer ${player.token}`);
    await request(app)
      .post(`/rounds/${roundId}/submissions`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ externalId: 'track-host', title: 'A Fine Song', artist: 'Artist', service: 'youtube_music' });
    await request(app)
      .post(`/rounds/${roundId}/submissions`)
      .set('Authorization', `Bearer ${player.token}`)
      .send({ service: 'bandcamp', url: FAKE_BANDCAMP_URL });
    await closeSubmissionWindow(roundId);
    await closeGuessingWindow(roundId);

    const res = await exportRound(app, roundId, host.token);
    expect(res.body.services.map((s: { service: string }) => s.service)).toEqual(['youtube_music']);
    expect(res.body.services[0].matchedCount).toBe(2);
  });

  it('reports an unreachable service as failed', async () => {
    const { app, youtubeMusicAdapter } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);
    youtubeMusicAdapter.isTrackId = () => {
      throw new ServiceUnavailableError('youtube_music', 'youtube music is unreachable');
    };
    await closeSubmissionWindow(roundId);
    await closeGuessingWindow(roundId);

    const res = await exportRound(app, roundId, members[0].token);

    expect(res.status).toBe(200);
    const youtubeMusicExport = res.body.services.find((s: { service: string }) => s.service === 'youtube_music');
    expect(youtubeMusicExport.status).toBe('failed');
    expect(youtubeMusicExport.playlistUrl).toBeNull();
  });

  it('skips a same-service submission whose id the service would reject, instead of failing the playlist', async () => {
    const { app, youtubeMusicAdapter } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);
    youtubeMusicAdapter.isTrackId = () => false;
    await closeSubmissionWindow(roundId);
    await closeGuessingWindow(roundId);

    const res = await exportRound(app, roundId, members[0].token);

    const youtubeMusicExport = res.body.services.find((s: { service: string }) => s.service === 'youtube_music');
    expect(youtubeMusicExport.status).toBe('no_matches');
    expect(youtubeMusicExport.skipped).toHaveLength(4);
  });

  it('runs the export once per round, reusing the same playlist on a repeat request', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    await closeGuessingWindow(roundId);

    const first = await exportRound(app, roundId, members[0].token);
    const second = await exportRound(app, roundId, members[0].token);

    const firstExport = first.body.services.find((s: { service: string }) => s.service === 'youtube_music');
    const secondExport = second.body.services.find((s: { service: string }) => s.service === 'youtube_music');
    expect(secondExport.playlistExternalId).toBe(firstExport.playlistExternalId);
  });
});

describe('GET /rounds/:roundId/apple-playlist', () => {
  const get = (app: Express, roundId: string, token: string) =>
    request(app).get(`/rounds/${roundId}/apple-playlist`).set('Authorization', `Bearer ${token}`);

  it('returns the stored ids and the caller\'s own library playlist', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 2);
    await closeSubmissionWindow(roundId);
    const { rows } = await testDb.pool.query<{ id: string }>('SELECT id FROM accounts ORDER BY created_at');
    await testDb.pool.query(
      "INSERT INTO round_exports (round_id, account_id, service, playlist_external_id) VALUES ($1, $2, 'apple_music', '11,22')",
      [roundId, rows[0].id],
    );

    const before = await get(app, roundId, members[0].token);
    expect(before.body).toEqual({ trackIds: ['11', '22'], name: expect.stringMatching(/^(?!Mixtape Party).+/), libraryPlaylistId: null });

    await testDb.pool.query("INSERT INTO apple_library_playlists (round_id, account_id, library_playlist_id) VALUES ($1, $2, 'p.abc')", [roundId, rows[0].id]);
    const mine = await get(app, roundId, members[0].token);
    const theirs = await get(app, roundId, members[1].token);
    expect([mine.body.libraryPlaylistId, theirs.body.libraryPlaylistId]).toContain('p.abc');
    expect(mine.body.libraryPlaylistId === theirs.body.libraryPlaylistId).toBe(false);
  });

  it('records the caller\'s library playlist, and an add-again overwrites it', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 2);
    await closeSubmissionWindow(roundId);
    const put = (id: unknown) =>
      request(app).put(`/rounds/${roundId}/apple-playlist`).set('Authorization', `Bearer ${members[0].token}`).send({ libraryPlaylistId: id });

    expect((await put('p.one')).status).toBe(204);
    expect((await put('p.two')).status).toBe(204);
    expect((await get(app, roundId, members[0].token)).body.libraryPlaylistId).toBe('p.two');
    expect((await get(app, roundId, members[1].token)).body.libraryPlaylistId).toBeNull();
    expect((await put(7)).status).toBe(400);
  });

  it('404s for an unknown round', async () => {
    const { app } = buildApp();
    const user = await signUp(app, 'apple-pl@example.com');
    expect((await get(app, '00000000-0000-0000-0000-000000000000', user.token)).status).toBe(404);
  });
});

describe('favorites apple-playlist (#254)', () => {
  it('records the library playlist on the export row and GET /favorites returns it', async () => {
    const { app } = buildApp();
    const user = await signUp(app, 'fav-apple@example.com');
    const auth = { Authorization: `Bearer ${user.token}` };
    const put = (id: unknown) => request(app).put('/favorites/apple-playlist').set(auth).send({ libraryPlaylistId: id });

    expect((await put('p.one')).status).toBe(404); // nothing exported yet
    const { rows } = await testDb.pool.query<{ id: string }>('SELECT id FROM accounts');
    await testDb.pool.query(
      "INSERT INTO favorite_exports (account_id, service, playlist_external_id, exported_submission_ids) VALUES ($1, 'apple_music', '11,22', '{}')",
      [rows[0].id],
    );
    expect((await request(app).get('/favorites').set(auth)).body.appleLibraryPlaylistId).toBeNull();
    expect((await put('p.one')).status).toBe(204);
    expect((await put('p.two')).status).toBe(204);
    expect((await request(app).get('/favorites').set(auth)).body.appleLibraryPlaylistId).toBe('p.two');
    expect((await put(7)).status).toBe(400);
  });
});

describe('YouTubeMusicAdapter.playlistUrl', () => {
  it('links an id list as watch_videos and a pre-#215 playlist id as a playlist', () => {
    expect(new YouTubeMusicAdapter().playlistUrl('dQw4w9WgXcQ,9bZkp7q19f0')).toBe(
      'https://www.youtube.com/watch_videos?video_ids=dQw4w9WgXcQ,9bZkp7q19f0',
    );
    expect(new YouTubeMusicAdapter().playlistUrl('PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf')).toBe(
      'https://music.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf',
    );
  });
});

describe('GET /apple-music/developer-token', () => {
  it('needs a session, and 503s when Apple Music is not configured', async () => {
    const { app } = buildApp();
    const { token } = await signUp(app, 'dev-token@example.com');

    await request(app).get('/apple-music/developer-token').expect(401);
    const res = await request(app).get('/apple-music/developer-token').set('Authorization', `Bearer ${token}`).expect(503);
    expect(res.body.error).toMatch(/not configured/);
  });
});
