import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { startTestDb, type TestDb } from './testDb.js';
import {
  buildApp as buildTestApp,
  closeGuessingWindow,
  closeSubmissionWindow as closeSubmissionWindowFor,
  createLeagueWithPlayers,
  signUp,
} from './testHelpers.js';
import { FAKE_BANDCAMP_URL } from '../adapters/fakeAdapter.js';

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

describe('GET /rounds/:roundId/guessing', () => {
  it('lists every other submitted track, anonymized and tagged with service', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);

    const res = await request(app)
      .get(`/rounds/${roundId}/guessing`)
      .set('Authorization', `Bearer ${members[0].token}`);

    expect(res.status).toBe(200);
    expect(res.body.tracks).toHaveLength(4);
    for (const track of res.body.tracks) {
      expect(track.service).toBe('youtube_music');
      expect(typeof track.title).toBe('string');
      expect(track.playback.deepLink).toBeTruthy();
      expect(track.accountId).toBeUndefined();
    }
  });

  it('includes the other season members as guessable players', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);

    const res = await request(app)
      .get(`/rounds/${roundId}/guessing`)
      .set('Authorization', `Bearer ${members[0].token}`);

    expect(res.body.players).toHaveLength(3);
    expect(res.body.players.map((p: { accountId: string }) => p.accountId)).not.toContain(members[0].accountId);
  });

  it('shows a player the requester blocked as "Blocked player"', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    await request(app).put(`/blocks/${members[1].accountId}`).set('Authorization', `Bearer ${members[0].token}`).expect(204);

    const res = await request(app)
      .get(`/rounds/${roundId}/guessing`)
      .set('Authorization', `Bearer ${members[0].token}`);

    const names = Object.fromEntries(res.body.players.map((p: { accountId: string; displayName: string }) => [p.accountId, p.displayName]));
    expect(names[members[1].accountId]).toBe('Blocked player');
    expect(names[members[2].accountId]).not.toBe('Blocked player');
  });

  it('includes the requester own submission, flagged as theirs and nobody else\'s', async () => {
    const { app } = buildApp();
    const { roundId, members, submissions } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    const ownSubmissionId = submissions.find((s) => s.accountId === members[0].accountId)?.submissionId;

    const res = await request(app)
      .get(`/rounds/${roundId}/guessing`)
      .set('Authorization', `Bearer ${members[0].token}`);

    expect(res.body.tracks).toHaveLength(4);
    const mine = res.body.tracks.filter((t: { mine?: boolean }) => t.mine);
    expect(mine.map((t: { submissionId: string }) => t.submissionId)).toEqual([ownSubmissionId]);
    expect(mine[0].guessedAccountId).toBeNull();
    expect(res.body.tracks.filter((t: { mine?: boolean }) => !t.mine)).toHaveLength(3);
  });

  it('rejects requests without a session', async () => {
    const { app } = buildApp();
    const { roundId } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);

    const res = await request(app).get(`/rounds/${roundId}/guessing`);
    expect(res.status).toBe(401);
  });

  it('404s for an unknown round', async () => {
    const { app } = buildApp();
    const { members } = await createLeagueWithPlayers(app, 4);

    const res = await request(app)
      .get('/rounds/00000000-0000-0000-0000-000000000000/guessing')
      .set('Authorization', `Bearer ${members[0].token}`);
    expect(res.status).toBe(404);
  });

  it('rejects a requester who has not joined the season', async () => {
    const { app } = buildApp();
    const { roundId } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    const outsider = await signUp(app, 'outsider@example.com');

    const res = await request(app)
      .get(`/rounds/${roundId}/guessing`)
      .set('Authorization', `Bearer ${outsider.token}`);
    expect(res.status).toBe(403);
  });

  it('rejects guessing before the submission window has closed', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);

    const res = await request(app)
      .get(`/rounds/${roundId}/guessing`)
      .set('Authorization', `Bearer ${members[0].token}`);
    expect(res.status).toBe(403);
  });

  it('flags a bandcamp track as excluded from export and still resolves its playback handle', async () => {
    const { app } = buildApp();
    const host = await signUp(app, `host-${Date.now()}@example.com`);
    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({
        name: 'Bandcamp League',
        seasonLength: 8,
        theme: 'One-hit wonders',
        submissionDeadline: '2030-01-10T00:00:00.000Z',
        guessingDeadline: '2030-01-17T00:00:00.000Z',
      });
    const roundId = created.body.round.id as string;
    const players = [];
    for (let i = 0; i < 3; i++) {
      const player = await signUp(app, `bcplayer-${i}-${Date.now()}@example.com`);
      await request(app).post(`/leagues/invite/${created.body.inviteCode}/join`).set('Authorization', `Bearer ${player.token}`);
      players.push(player);
    }
    await request(app)
      .post(`/rounds/${roundId}/submissions`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ service: 'bandcamp', url: FAKE_BANDCAMP_URL });
    for (const player of players) {
      await request(app)
        .post(`/rounds/${roundId}/submissions`)
        .set('Authorization', `Bearer ${player.token}`)
        .send({
          externalId: `track-${player.accountId}`,
          title: `Song by ${player.accountId}`,
          artist: 'Artist',
          service: 'youtube_music',
        });
    }
    await closeSubmissionWindow(roundId);

    const res = await request(app)
      .get(`/rounds/${roundId}/guessing`)
      .set('Authorization', `Bearer ${players[0].token}`);

    expect(res.status).toBe(200);
    const bandcampTrack = res.body.tracks.find((t: { service: string }) => t.service === 'bandcamp');
    expect(bandcampTrack.excludedFromExport).toBe(true);
    expect(bandcampTrack.playback.deepLink).toBeTruthy();
    const youtubeMusicTrack = res.body.tracks.find((t: { service: string }) => t.service === 'youtube_music');
    expect(youtubeMusicTrack.excludedFromExport).toBe(false);
  });
});

describe('POST /rounds/:roundId/submissions/:submissionId/guesses', () => {
  it('records a guess', async () => {
    const { app } = buildApp();
    const { roundId, members, submissions } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    const target = submissions.find((s) => s.accountId !== members[0].accountId)!;

    const res = await request(app)
      .post(`/rounds/${roundId}/submissions/${target.submissionId}/guesses`)
      .set('Authorization', `Bearer ${members[0].token}`)
      .send({ guessedAccountId: members[1].accountId });

    expect(res.status).toBe(201);
    expect(res.body.guessId).toBeTruthy();
  });

  it('lets only players who submitted guess; others still see the tracks', async () => {
    const { app } = buildApp();
    const { roundId, members, submissions } = await createLeagueWithPlayers(app, 4);
    const [submitter, , , skipper] = members;
    await testDb.pool.query('DELETE FROM submissions WHERE round_id = $1 AND account_id = $2', [roundId, skipper.accountId]);
    await closeSubmissionWindow(roundId);
    const target = submissions.find((s) => s.accountId === members[1].accountId)!;

    const view = (m: { token: string }) =>
      request(app).get(`/rounds/${roundId}/guessing`).set('Authorization', `Bearer ${m.token}`);
    expect((await view(submitter)).body.canGuess).toBe(true);
    const skipperView = await view(skipper);
    expect(skipperView.body.canGuess).toBe(false);
    expect(skipperView.body.tracks).toHaveLength(3);

    const res = await request(app)
      .post(`/rounds/${roundId}/submissions/${target.submissionId}/guesses`)
      .set('Authorization', `Bearer ${skipper.token}`)
      .send({ guessedAccountId: members[1].accountId });
    expect(res.status).toBe(403);
  });

  it('rejects a guesser guessing their own submission', async () => {
    const { app } = buildApp();
    const { roundId, members, submissions } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    const own = submissions.find((s) => s.accountId === members[0].accountId)!;

    const res = await request(app)
      .post(`/rounds/${roundId}/submissions/${own.submissionId}/guesses`)
      .set('Authorization', `Bearer ${members[0].token}`)
      .send({ guessedAccountId: members[1].accountId });

    expect(res.status).toBe(403);
  });

  it('lets a guesser change their guess before the guessing deadline, keeping the comment', async () => {
    const { app } = buildApp();
    const { roundId, members, submissions } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    const target = submissions.find((s) => s.accountId !== members[0].accountId)!;
    const url = `/rounds/${roundId}/submissions/${target.submissionId}/guesses`;

    await request(app)
      .post(url)
      .set('Authorization', `Bearer ${members[0].token}`)
      .send({ guessedAccountId: members[1].accountId, comment: 'groovy' });
    const res = await request(app)
      .post(url)
      .set('Authorization', `Bearer ${members[0].token}`)
      .send({ guessedAccountId: members[2].accountId });

    expect(res.status).toBe(200);
    const row = await testDb.pool.query('SELECT guessed_account_id, comment FROM guesses WHERE submission_id = $1', [
      target.submissionId,
    ]);
    expect(row.rows).toEqual([{ guessed_account_id: members[2].accountId, comment: 'groovy' }]);
  });

  it('rejects a new or changed guess after the guessing deadline', async () => {
    const { app } = buildApp();
    const { roundId, members, submissions } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    const [first, second] = submissions.filter((s) => s.accountId !== members[0].accountId);
    const post = (submissionId: string, guessed: string) =>
      request(app)
        .post(`/rounds/${roundId}/submissions/${submissionId}/guesses`)
        .set('Authorization', `Bearer ${members[0].token}`)
        .send({ guessedAccountId: guessed });
    await post(first.submissionId, members[1].accountId);
    await closeGuessingWindow(testDb.pool, roundId);

    expect((await post(first.submissionId, members[2].accountId)).status).toBe(403);
    expect((await post(second.submissionId, members[2].accountId)).status).toBe(403);
  });

  it('rejects requests without a session', async () => {
    const { app } = buildApp();
    const { roundId, submissions } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);

    const res = await request(app)
      .post(`/rounds/${roundId}/submissions/${submissions[0].submissionId}/guesses`)
      .send({ guessedAccountId: submissions[1].accountId });
    expect(res.status).toBe(401);
  });

  it('404s for an unknown submission', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);

    const res = await request(app)
      .post(`/rounds/${roundId}/submissions/00000000-0000-0000-0000-000000000000/guesses`)
      .set('Authorization', `Bearer ${members[0].token}`)
      .send({ guessedAccountId: members[1].accountId });
    expect(res.status).toBe(404);
  });

  it('rejects a missing guessedAccountId', async () => {
    const { app } = buildApp();
    const { roundId, members, submissions } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    const target = submissions.find((s) => s.accountId !== members[0].accountId)!;

    const res = await request(app)
      .post(`/rounds/${roundId}/submissions/${target.submissionId}/guesses`)
      .set('Authorization', `Bearer ${members[0].token}`)
      .send({});
    expect(res.status).toBe(400);
  });

  it('rejects a guessedAccountId that is not a member of the season', async () => {
    const { app } = buildApp();
    const { roundId, members, submissions } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(roundId);
    const target = submissions.find((s) => s.accountId !== members[0].accountId)!;
    const outsider = await signUp(app, 'outsider2@example.com');

    const res = await request(app)
      .post(`/rounds/${roundId}/submissions/${target.submissionId}/guesses`)
      .set('Authorization', `Bearer ${members[0].token}`)
      .send({ guessedAccountId: outsider.accountId });
    expect(res.status).toBe(400);
  });
});

describe('PUT /rounds/:roundId/submissions/mine/note', () => {
  it('saves a note on your own track, shown back only to you on the guessing screen', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 3);
    await closeSubmissionWindow(roundId);

    const res = await request(app)
      .put(`/rounds/${roundId}/submissions/mine/note`)
      .set('Authorization', `Bearer ${members[0].token}`)
      .send({ note: ' my pick ' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ note: 'my pick' });

    const get = (token: string) =>
      request(app).get(`/rounds/${roundId}/guessing`).set('Authorization', `Bearer ${token}`);
    const own = (await get(members[0].token)).body.tracks.find((t: { mine?: boolean }) => t.mine);
    expect(own.comment).toBe('my pick');
    expect(JSON.stringify((await get(members[1].token)).body)).not.toContain('my pick');
  });

  it('is closed until guessing opens', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 3);

    const res = await request(app)
      .put(`/rounds/${roundId}/submissions/mine/note`)
      .set('Authorization', `Bearer ${members[0].token}`)
      .send({ note: 'early' });
    expect(res.status).toBe(403);
  });

  it('is closed once the guessing deadline passes', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 3);
    await closeSubmissionWindow(roundId);
    await closeGuessingWindow(testDb.pool, roundId);

    const res = await request(app)
      .put(`/rounds/${roundId}/submissions/mine/note`)
      .set('Authorization', `Bearer ${members[0].token}`)
      .send({ note: 'late' });
    expect(res.status).toBe(403);
  });

  it('404s when you have no submission in the round', async () => {
    const { app } = buildApp();
    const { roundId } = await createLeagueWithPlayers(app, 3);
    await closeSubmissionWindow(roundId);
    const outsider = await signUp(app, 'outsider@example.com');

    const res = await request(app)
      .put(`/rounds/${roundId}/submissions/mine/note`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .send({ note: 'hi' });
    expect(res.status).toBe(404);
  });
});

describe('GET /rounds/:roundId/submissions/:submissionId/preview', () => {
  async function setup() {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 3);
    await closeSubmissionWindow(roundId);
    const guessing = await request(app)
      .get(`/rounds/${roundId}/guessing`)
      .set('Authorization', `Bearer ${members[0].token}`);
    return { app, roundId, members, submissionId: guessing.body.tracks[0].submissionId as string };
  }

  it('returns a preview url for a track, without the submitter', async () => {
    const { app, roundId, members, submissionId } = await setup();

    const res = await request(app)
      .get(`/rounds/${roundId}/submissions/${submissionId}/preview`)
      .set('Authorization', `Bearer ${members[0].token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ url: expect.stringMatching(/^https:\/\/fake\.test\/preview\//) });
  });

  it('is closed until guessing opens', async () => {
    const { app } = buildApp();
    const { roundId, members } = await createLeagueWithPlayers(app, 3);
    const sub = await testDb.pool.query('SELECT id FROM submissions WHERE round_id = $1 LIMIT 1', [roundId]);

    const res = await request(app)
      .get(`/rounds/${roundId}/submissions/${sub.rows[0].id}/preview`)
      .set('Authorization', `Bearer ${members[0].token}`);

    expect(res.status).toBe(403);
  });

  it('lets the submitter preview their own track before guessing opens, but nobody else', async () => {
    const { app } = buildApp();
    const { members } = await createLeagueWithPlayers(app, 3);
    const mine = await testDb.pool.query('SELECT id FROM submissions WHERE account_id = $1', [members[0].accountId]);

    const own = await request(app).get(`/submissions/${mine.rows[0].id}/preview`).set('Authorization', `Bearer ${members[0].token}`);
    const other = await request(app).get(`/submissions/${mine.rows[0].id}/preview`).set('Authorization', `Bearer ${members[1].token}`);

    expect(own.status).toBe(200);
    expect(other.status).toBe(403);
  });

  it('404s for a submission that is not in the round', async () => {
    const { app, roundId, members } = await setup();

    const res = await request(app)
      .get(`/rounds/${roundId}/submissions/00000000-0000-0000-0000-000000000000/preview`)
      .set('Authorization', `Bearer ${members[0].token}`);

    expect(res.status).toBe(404);
  });
});
