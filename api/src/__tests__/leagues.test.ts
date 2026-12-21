import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { startTestDb, type TestDb } from './testDb.js';
import {
  buildApp as sharedBuildApp,
  closeGuessingWindow as closeGuessingWindowFor,
  closeSubmissionWindow,
  createLeagueWithPlayers,
  guess,
  markRemindersSent,
  round1,
  signUp,
  submitTrack,
} from './testHelpers.js';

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

// The shared helper is the single place AppDeps is assembled for tests.
const buildApp = () => sharedBuildApp(testDb.pool);

async function closeGuessingWindow(roundId: string) {
  await closeGuessingWindowFor(testDb.pool, roundId);
}

/** Every round of a season, oldest first -- the schedule POST /leagues derived. */
async function scheduleOf(leagueId: string) {
  const res = await testDb.pool.query<{
    id: string;
    round_number: number;
    theme: string | null;
    subtitle: string | null;
    submission_opens_at: Date;
    submission_deadline: Date;
    guessing_deadline: Date;
    submission_reminder_sent_at: Date | null;
    guessing_reminder_sent_at: Date | null;
    submission_last_call_sent_at: Date | null;
    guessing_last_call_sent_at: Date | null;
  }>(
    `SELECT id, round_number, theme, subtitle, submission_opens_at, submission_deadline, guessing_deadline,
            submission_reminder_sent_at, guessing_reminder_sent_at,
            submission_last_call_sent_at, guessing_last_call_sent_at
     FROM rounds WHERE league_id = $1 ORDER BY round_number`,
    [leagueId],
  );
  return res.rows;
}

/** A host plus the whole pre-created season (#74), oldest round first. */
async function createSeason(app: Express, email: string, seasonLength = 4) {
  const host = await signUp(app, email);
  const created = await request(app)
    .post('/leagues')
    .set('Authorization', `Bearer ${host.token}`)
    .send({ name: 'Office League', seasonLength, ...round1 });
  const leagueId = created.body.leagueId as string;
  return { host, leagueId, inviteCode: created.body.inviteCode as string, rounds: await scheduleOf(leagueId) };
}

describe('POST /leagues', () => {
  it('creates a season with its first round and an invite code in one call', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host@example.com');

    const res = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Office League', seasonLength: 8, ...round1 });

    expect(res.status).toBe(201);
    expect(res.body.leagueId).toBeTruthy();
    expect(res.body.inviteCode).toBeTruthy();
    expect(res.body.round).toMatchObject({ number: 1, theme: round1.theme });
  });

  it('rejects requests without a session', async () => {
    const { app } = buildApp();
    const res = await request(app).post('/leagues').send({ name: 'Office League', seasonLength: 8, ...round1 });
    expect(res.status).toBe(401);
  });

  it('rejects a missing name or season length', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host2@example.com');

    const res = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ seasonLength: 8, ...round1 });

    expect(res.status).toBe(400);
  });

  it('rejects a guessing deadline that is not after the submission deadline', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host3@example.com');

    const res = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({
        name: 'Office League',
        seasonLength: 8,
        theme: round1.theme,
        submissionDeadline: '2030-01-17T00:00:00.000Z',
        guessingDeadline: '2030-01-10T00:00:00.000Z',
      });

    expect(res.status).toBe(400);
  });

  it('rejects a season longer than the cap, now that seasonLength is a row count', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host-long-season@example.com');

    const res = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Forever League', seasonLength: 1_000_000, ...round1 });

    expect(res.status).toBe(400);
    expect((await testDb.pool.query('SELECT 1 FROM rounds')).rowCount).toBe(0);
  });

  it('schedules the whole season without overlap, from round 1 and the moment of creation', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host-season@example.com');
    const now = new Date();

    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Office League', seasonLength: 4, ...round1, now: now.toISOString() });
    expect(created.status).toBe(201);

    const rounds = await scheduleOf(created.body.leagueId);
    expect(rounds.map((r) => r.round_number)).toEqual([1, 2, 3, 4]);

    const submitMs = Date.parse(round1.guessingDeadline) - Date.parse(round1.submissionDeadline);
    const guessMs = Date.parse(round1.submissionDeadline) - now.getTime();
    expect(rounds[0].submission_opens_at).toEqual(now);
    expect(rounds[0].submission_deadline).toEqual(new Date(round1.submissionDeadline));
    expect(rounds[0].guessing_deadline).toEqual(new Date(round1.guessingDeadline));
    // Every round after the first: submissions open as the previous round's guessing closes, run
    // for round 1's guessing length, then guessing runs for creation -> round 1's first deadline.
    for (const [i, round] of rounds.slice(1).entries()) {
      const previous = rounds[i];
      expect(round.submission_opens_at).toEqual(previous.guessing_deadline);
      expect(round.submission_deadline.getTime() - round.submission_opens_at.getTime()).toBe(submitMs);
      expect(round.guessing_deadline.getTime() - round.submission_deadline.getTime()).toBe(guessMs);
    }
  });

  it('rejects a now that is far from the server clock', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host-skew@example.com');

    const res = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Skewed League', seasonLength: 2, ...round1, now: '2001-01-01T00:00:00.000Z' });

    expect(res.status).toBe(400);
    expect((await testDb.pool.query('SELECT 1 FROM rounds')).rowCount).toBe(0);
  });

  it('leaves rounds 2..N unnamed, keeping the theme the host submitted on round 1', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host-themes@example.com');

    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Office League', seasonLength: 4, ...round1 });

    expect((await scheduleOf(created.body.leagueId)).map((r) => r.theme)).toEqual([
      round1.theme,
      null,
      null,
      null,
    ]);
  });

  it('names rounds 2..N from themes[n - 1], leaving the blanks unnamed', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host-season-themes@example.com');

    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Office League', seasonLength: 4, ...round1, themes: [null, 'Deep cuts', '  ', 'One hit wonders'] });

    expect((await scheduleOf(created.body.leagueId)).map((r) => r.theme)).toEqual([
      round1.theme,
      'Deep cuts',
      null,
      'One hit wonders',
    ]);
  });

  it('stores subtitles for round 1 and rounds 2..N, blank as null', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host-subtitles@example.com');

    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Office League', seasonLength: 3, ...round1, subtitle: ' Vibes only ', subtitles: [null, 'No repeat artists', '  '] });

    expect(created.status).toBe(201);
    expect(created.body.round.subtitle).toBe('Vibes only');
    expect((await scheduleOf(created.body.leagueId)).map((r) => r.subtitle)).toEqual(['Vibes only', 'No repeat artists', null]);
  });

  it('rejects an over-length subtitle at creation', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host-subtitle-long@example.com');
    const post = (body: object) =>
      request(app).post('/leagues').set('Authorization', `Bearer ${host.token}`).send({ name: 'L', seasonLength: 3, ...round1, ...body });

    expect((await post({ subtitle: 'x'.repeat(101) })).status).toBe(400);
    expect((await post({ subtitles: [null, 'x'.repeat(101)] })).status).toBe(400);
    expect((await testDb.pool.query('SELECT 1 FROM rounds')).rowCount).toBe(0);
  });

  it('rejects themes that are not strings', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host-bad-themes@example.com');

    const res = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Office League', seasonLength: 4, ...round1, themes: [null, 7] });

    expect(res.status).toBe(400);
    expect((await testDb.pool.query('SELECT 1 FROM rounds')).rowCount).toBe(0);
  });
});

describe('GET /leagues/invite/:code', () => {
  it('shows a preview without requiring auth', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host4@example.com');
    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Office League', seasonLength: 8, ...round1 });

    const res = await request(app).get(`/leagues/invite/${created.body.inviteCode}`);

    expect(res.status).toBe(200);
    expect(res.body.league.name).toBe('Office League');
    expect(res.body.currentRound).toMatchObject({ number: 1, theme: round1.theme });
    expect(res.body.playerCount).toBe(1);
  });

  it('404s for an unknown invite code', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/leagues/invite/does-not-exist');
    expect(res.status).toBe(404);
  });
});

describe('POST /leagues/invite/:code/join', () => {
  async function createLeague(app: Express, host: { token: string }) {
    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Office League', seasonLength: 8, ...round1 });
    return created.body.inviteCode as string;
  }

  it('rejects requests without a session', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host5@example.com');
    const inviteCode = await createLeague(app, host);

    const res = await request(app).post(`/leagues/invite/${inviteCode}/join`);
    expect(res.status).toBe(401);
  });

  // A linked service is export credential storage, not a precondition -- and since the linking
  // screen was deleted, requiring one here locked every invitee out of every season.
  it('joins with no linked music service', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host6@example.com');
    const inviteCode = await createLeague(app, host);
    const player = await signUp(app, 'player@example.com');

    const res = await request(app)
      .post(`/leagues/invite/${inviteCode}/join`)
      .set('Authorization', `Bearer ${player.token}`);

    expect(res.status).toBe(200);

    const preview = await request(app).get(`/leagues/invite/${inviteCode}`);
    expect(preview.body.playerCount).toBe(2);
  });

  it('joins immediately, with no host approval step', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host7@example.com');
    const inviteCode = await createLeague(app, host);
    const player = await signUp(app, 'player2@example.com');

    const res = await request(app)
      .post(`/leagues/invite/${inviteCode}/join`)
      .set('Authorization', `Bearer ${player.token}`);

    expect(res.status).toBe(200);
    expect(res.body.leagueId).toBeTruthy();

    const preview = await request(app).get(`/leagues/invite/${inviteCode}`);
    expect(preview.body.playerCount).toBe(2);
  });

  it('is idempotent when the same player joins twice', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'host8@example.com');
    const inviteCode = await createLeague(app, host);
    const player = await signUp(app, 'player3@example.com');

    await request(app).post(`/leagues/invite/${inviteCode}/join`).set('Authorization', `Bearer ${player.token}`);
    await request(app).post(`/leagues/invite/${inviteCode}/join`).set('Authorization', `Bearer ${player.token}`);

    const preview = await request(app).get(`/leagues/invite/${inviteCode}`);
    expect(preview.body.playerCount).toBe(2);
  });

  it('404s for an unknown invite code', async () => {
    const { app } = buildApp();
    const player = await signUp(app, 'player4@example.com');

    const res = await request(app)
      .post('/leagues/invite/does-not-exist/join')
      .set('Authorization', `Bearer ${player.token}`);

    expect(res.status).toBe(404);
  });
});

describe('GET /leagues/mine', () => {
  it('rejects requests without a session', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/leagues/mine');
    expect(res.status).toBe(401);
  });

  it('lists the caller\'s seasons with the current round phase', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'mine-host@example.com');
    await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({
        name: 'Office League',
        seasonLength: 8,
        theme: round1.theme,
        submissionDeadline: '2030-01-10T00:00:00.000Z',
        guessingDeadline: '2030-01-17T00:00:00.000Z',
      });

    const res = await request(app).get('/leagues/mine').set('Authorization', `Bearer ${host.token}`);

    expect(res.status).toBe(200);
    expect(res.body.leagues).toHaveLength(1);
    expect(res.body.leagues[0]).toMatchObject({
      name: 'Office League',
      round: { number: 1, theme: round1.theme, phase: 'submission' },
    });
  });

  it('reports guessing and results phases once their deadlines pass', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'mine-host2@example.com');
    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({
        name: 'Guessing League',
        seasonLength: 1,
        theme: round1.theme,
        submissionDeadline: '2000-01-01T00:00:00.000Z',
        guessingDeadline: '2030-01-17T00:00:00.000Z',
      });

    const guessingRes = await request(app).get('/leagues/mine').set('Authorization', `Bearer ${host.token}`);
    expect(guessingRes.body.leagues[0].round.phase).toBe('guessing');

    // A one-round season has nothing to move on to, so the last round stays current once revealed.
    await closeGuessingWindow(created.body.round.id);
    const resultsRes = await request(app).get('/leagues/mine').set('Authorization', `Bearer ${host.token}`);
    expect(resultsRes.body.leagues[0].round.phase).toBe('results');
  });

  it('flags needsAction while your track or your guesses are still owed (the iOS badge)', async () => {
    const { app } = buildApp();
    const mineOf = async (token: string) =>
      (await request(app).get('/leagues/mine').set('Authorization', `Bearer ${token}`)).body.leagues[0].round.needsAction;
    const host = await signUp(app, 'badge-host@example.com');
    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Badge League', seasonLength: 3, ...round1 });
    const roundId = created.body.round.id as string;
    const other = await signUp(app, 'badge-other@example.com');
    await request(app).post(`/leagues/invite/${created.body.inviteCode}/join`).set('Authorization', `Bearer ${other.token}`);

    expect(await mineOf(host.token)).toBe(false); // submitting, but no reminder has gone out yet
    await testDb.pool.query('UPDATE rounds SET submission_reminder_sent_at = now() WHERE id = $1', [roundId]);
    expect(await mineOf(host.token)).toBe(true); // reminded, nothing in yet
    await submitTrack(app, roundId, host);
    expect(await mineOf(host.token)).toBe(false);

    await submitTrack(app, roundId, other);
    await closeSubmissionWindow(testDb.pool, roundId);
    expect(await mineOf(host.token)).toBe(false); // guessing: one guess owed, but not reminded yet
    await testDb.pool.query('UPDATE rounds SET guessing_reminder_sent_at = now() WHERE id = $1', [roundId]);
    expect(await mineOf(host.token)).toBe(true);
    const otherSubmission = (await testDb.pool.query('SELECT id FROM submissions WHERE account_id = $1', [other.accountId])).rows[0].id;
    const guessedAllOf = async (token: string) =>
      (await request(app).get('/leagues/mine').set('Authorization', `Bearer ${token}`)).body.leagues[0].round.guessedAll;
    expect(await guessedAllOf(host.token)).toBe(false);
    await guess(app, roundId, otherSubmission, host.token, other.accountId);
    expect(await mineOf(host.token)).toBe(false);
    expect(await guessedAllOf(host.token)).toBe(true);
  });

  it('stays on round 1 while it is open, even though the whole season already exists', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'mine-host-round1@example.com');
    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Office League', seasonLength: 8, ...round1 });

    const res = await request(app).get('/leagues/mine').set('Authorization', `Bearer ${host.token}`);

    expect(res.body.leagues[0].round).toMatchObject({
      id: created.body.round.id,
      number: 1,
      theme: round1.theme,
      phase: 'submission',
    });
  });

  it('moves on to round 2 once round 1 is revealed', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'mine-host-round2@example.com');
    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Office League', seasonLength: 8, ...round1 });

    await closeGuessingWindow(created.body.round.id);
    const res = await request(app).get('/leagues/mine').set('Authorization', `Bearer ${host.token}`);

    expect(res.body.leagues[0].round).toMatchObject({ number: 2, theme: null });
  });

  it('reports seasonLength, joinedAt and concluded: false mid-season', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'mine-host-meta@example.com');
    await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Meta League', seasonLength: 8, ...round1 });

    const res = await request(app).get('/leagues/mine').set('Authorization', `Bearer ${host.token}`);

    expect(res.body.leagues[0]).toMatchObject({ name: 'Meta League', seasonLength: 8, concluded: false });
    expect(Number.isNaN(Date.parse(res.body.leagues[0].joinedAt))).toBe(false);
  });

  it('reports concluded: true once the last round\'s guessing deadline has passed', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'mine-host-done@example.com');
    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Done League', seasonLength: 1, ...round1 });

    await closeGuessingWindow(created.body.round.id);
    const res = await request(app).get('/leagues/mine').set('Authorization', `Bearer ${host.token}`);

    expect(res.body.leagues[0].concluded).toBe(true);
  });

  it('omits seasons the caller is not a member of', async () => {
    const { app } = buildApp();
    const host = await signUp(app, 'mine-host3@example.com');
    await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ name: 'Other Season', seasonLength: 8, ...round1 });
    const other = await signUp(app, 'mine-other@example.com');

    const res = await request(app).get('/leagues/mine').set('Authorization', `Bearer ${other.token}`);

    expect(res.status).toBe(200);
    expect(res.body.leagues).toHaveLength(0);
  });
});

describe('DELETE /rounds/:roundId', () => {
  it('lets the host drop a future round and renumbers the rest', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'delete-round@example.com');
    const res = await request(app).delete(`/rounds/${rounds[2].id}`).set('Authorization', `Bearer ${host.token}`);
    expect(res.status).toBe(204);
    const after = await scheduleOf(leagueId);
    expect(after.map((r) => [r.id, r.round_number])).toEqual([
      [rounds[0].id, 1],
      [rounds[1].id, 2],
      [rounds[3].id, 3],
    ]);
    const len = await testDb.pool.query('SELECT season_length FROM leagues WHERE id = $1', [leagueId]);
    expect(len.rows[0].season_length).toBe(3);
    // The round after the gap opens where the deleted one did, so submissions are never closed.
    expect(after[2].submission_opens_at).toEqual(rounds[2].submission_opens_at);
  });

  it('refuses a non-host and a finished round', async () => {
    const { app } = buildApp();
    const { host, rounds } = await createSeason(app, 'delete-round-403@example.com');
    const other = await signUp(app, 'delete-round-other@example.com');
    const forbidden = await request(app).delete(`/rounds/${rounds[2].id}`).set('Authorization', `Bearer ${other.token}`);
    expect(forbidden.status).toBe(403);
    await closeGuessingWindow(rounds[0].id);
    const over = await request(app).delete(`/rounds/${rounds[0].id}`).set('Authorization', `Bearer ${host.token}`);
    expect(over.status).toBe(409);
  });
});

describe('PATCH /rounds/:roundId', () => {
  const DAY = 24 * 60 * 60 * 1000;

  it('sets, edits and clears a subtitle without touching the theme', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'patch-subtitle@example.com');
    const patch = (body: object) =>
      request(app).patch(`/rounds/${rounds[2].id}`).set('Authorization', `Bearer ${host.token}`).send(body);

    await patch({ theme: 'Deep cuts' });
    const set = await patch({ subtitle: '  No repeat artists  ' });
    expect(set.status).toBe(200);
    expect(set.body.rounds[0]).toMatchObject({ theme: 'Deep cuts', subtitle: 'No repeat artists' });
    expect((await scheduleOf(leagueId))[2]).toMatchObject({ theme: 'Deep cuts', subtitle: 'No repeat artists' });

    // Sending only a theme leaves the note alone.
    await patch({ theme: 'Deeper cuts' });
    expect((await scheduleOf(leagueId))[2].subtitle).toBe('No repeat artists');

    expect((await patch({ subtitle: '' })).body.rounds[0].subtitle).toBeNull();
    await patch({ subtitle: 'again' });
    expect((await patch({ subtitle: null })).body.rounds[0].subtitle).toBeNull();
    expect((await scheduleOf(leagueId))[2]).toMatchObject({ theme: 'Deeper cuts', subtitle: null });
  });

  it('rejects an over-length or non-string subtitle', async () => {
    const { app } = buildApp();
    const { host, rounds } = await createSeason(app, 'patch-subtitle-bad@example.com');
    const patch = (subtitle: unknown) =>
      request(app).patch(`/rounds/${rounds[2].id}`).set('Authorization', `Bearer ${host.token}`).send({ subtitle });
    expect((await patch('x'.repeat(101))).status).toBe(400);
    expect((await patch(7)).status).toBe(400);
    expect((await patch('x'.repeat(100))).status).toBe(200);
  });

  it('rejects requests without a session', async () => {
    const { app } = buildApp();
    const { rounds } = await createSeason(app, 'patch-anon@example.com');
    const res = await request(app).patch(`/rounds/${rounds[2].id}`).send({ theme: 'Deep cuts' });
    expect(res.status).toBe(401);
  });

  it('404s for an unknown round', async () => {
    const { app } = buildApp();
    const { host } = await createSeason(app, 'patch-404@example.com');
    const res = await request(app)
      .patch('/rounds/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ theme: 'Deep cuts' });
    expect(res.status).toBe(404);
  });

  it('lets the host name a future round and move both of its deadlines', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'patch-host@example.com');
    // Round 3's window pulled in a day at each end -- the preset has it flush against rounds 2
    // and 4, so shrinking is the only move that does not cross a neighbour.
    const submissionDeadline = new Date(rounds[2].submission_deadline.getTime() + DAY).toISOString();
    const guessingDeadline = new Date(rounds[2].guessing_deadline.getTime() - DAY).toISOString();

    const res = await request(app)
      .patch(`/rounds/${rounds[2].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ theme: 'Deep cuts', submissionDeadline, guessingDeadline });

    expect(res.status).toBe(200);
    expect(res.body.rounds[0]).toMatchObject({ id: rounds[2].id, number: 3, theme: 'Deep cuts' });
    expect(new Date(res.body.rounds[0].submissionDeadline)).toEqual(new Date(submissionDeadline));
    expect(new Date(res.body.rounds[0].guessingDeadline)).toEqual(new Date(guessingDeadline));

    const after = await scheduleOf(leagueId);
    expect(after[2].theme).toBe('Deep cuts');
    expect(after[2].submission_deadline).toEqual(new Date(submissionDeadline));
    expect(after[2].guessing_deadline).toEqual(new Date(guessingDeadline));
  });

  it('shows a renamed current round in GET /leagues/mine', async () => {
    const { app } = buildApp();
    const { host, rounds } = await createSeason(app, 'patch-mine@example.com');

    await request(app)
      .patch(`/rounds/${rounds[0].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ theme: 'Songs about rain' });

    const res = await request(app).get('/leagues/mine').set('Authorization', `Bearer ${host.token}`);
    expect(res.body.leagues[0].round).toMatchObject({ number: 1, theme: 'Songs about rain' });
  });

  it('403s a season member who is not the host', async () => {
    const { app } = buildApp();
    const { inviteCode, rounds } = await createSeason(app, 'patch-member-host@example.com');
    const player = await signUp(app, 'patch-member@example.com');
    await request(app).post(`/leagues/invite/${inviteCode}/join`).set('Authorization', `Bearer ${player.token}`);

    const res = await request(app)
      .patch(`/rounds/${rounds[2].id}`)
      .set('Authorization', `Bearer ${player.token}`)
      .send({ theme: 'Deep cuts' });

    expect(res.status).toBe(403);
  });

  it('403s someone outside the season', async () => {
    const { app } = buildApp();
    const { rounds } = await createSeason(app, 'patch-outsider-host@example.com');
    const outsider = await signUp(app, 'patch-outsider@example.com');

    const res = await request(app)
      .patch(`/rounds/${rounds[2].id}`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .send({ theme: 'Deep cuts' });

    expect(res.status).toBe(403);
  });

  it('rejects a guessing deadline that is not after the submission deadline', async () => {
    const { app } = buildApp();
    const { host, rounds } = await createSeason(app, 'patch-order@example.com');

    const res = await request(app)
      .patch(`/rounds/${rounds[2].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ guessingDeadline: new Date(rounds[2].submission_deadline.getTime() - DAY).toISOString() });

    expect(res.status).toBe(400);
  });

  // #79: guessing_deadline is the boundary between round N and round N+1, so moving it slides
  // the rest of the season instead of being refused for crossing round N+1. A season that can
  // only ever be shrunk is not a schedule that flexes.
  //
  // Every later round slides whole, window lengths intact: round N+1's submissions open as round
  // N's guessing closes, so they move with it.
  it.each([
    ['later', 7 * DAY],
    ['earlier', -3 * DAY],
  ])('slides the rest of the season when a round boundary moves %s', async (label, delta) => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, `patch-slide-${label}@example.com`);
    const guessingDeadline = new Date(rounds[1].guessing_deadline.getTime() + delta).toISOString();

    const res = await request(app)
      .patch(`/rounds/${rounds[1].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ guessingDeadline });

    expect(res.status).toBe(200);
    const after = await scheduleOf(leagueId);

    // Round 1 is before the boundary and must not have moved at all.
    expect(after[0]).toEqual(rounds[0]);
    // Round 2's own guessing phase resizes by the delta; its submission phase is untouched.
    expect(after[1].submission_deadline).toEqual(rounds[1].submission_deadline);
    expect(after[1].guessing_deadline).toEqual(new Date(guessingDeadline));

    for (const index of [2, 3]) {
      expect(after[index].submission_deadline).toEqual(new Date(rounds[index].submission_deadline.getTime() + delta));
      expect(after[index].guessing_deadline).toEqual(new Date(rounds[index].guessing_deadline.getTime() + delta));
      // Guessing window length preserved for every slid round.
      expect(after[index].guessing_deadline.getTime() - after[index].submission_deadline.getTime()).toBe(
        rounds[index].guessing_deadline.getTime() - rounds[index].submission_deadline.getTime(),
      );
    }
    for (const index of [2, 3]) {
      expect(after[index].submission_opens_at).toEqual(new Date(rounds[index].submission_opens_at.getTime() + delta));
    }
    // Still no overlap after the slide: each round opens as the previous one's guessing closes.
    expect(after[2].submission_opens_at).toEqual(after[1].guessing_deadline);
    expect(after[3].submission_opens_at).toEqual(after[2].guessing_deadline);
  });

  // A one-round patch that silently moves the season's end date is a surprise, and the schedule
  // screen has to redraw every round it moved.
  it('answers with every round the slide moved', async () => {
    const { app } = buildApp();
    const { host, rounds } = await createSeason(app, 'patch-slide-response@example.com');

    const res = await request(app)
      .patch(`/rounds/${rounds[1].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ guessingDeadline: new Date(rounds[1].guessing_deadline.getTime() + DAY).toISOString() });

    expect(res.body.rounds[0]).toMatchObject({ id: rounds[1].id, number: 2 });
    expect(res.body.rounds.map((r: { number: number }) => r.number)).toEqual([2, 3, 4]);
  });

  // The sweep sends each reminder once (`... IS NULL`), so a slid round whose flag is still set
  // fires its reminder against a time that no longer exists -- or never fires it at all.
  it('clears both reminder flags on every round the slide moved', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'patch-slide-reminders@example.com');
    await markRemindersSent(testDb.pool, leagueId);

    await request(app)
      .patch(`/rounds/${rounds[1].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ guessingDeadline: new Date(rounds[1].guessing_deadline.getTime() + DAY).toISOString() });

    const after = await scheduleOf(leagueId);
    for (const index of [2, 3]) {
      expect(after[index].submission_reminder_sent_at).toBeNull();
      expect(after[index].guessing_reminder_sent_at).toBeNull();
      expect(after[index].submission_last_call_sent_at).toBeNull();
      expect(after[index].guessing_last_call_sent_at).toBeNull();
    }
    // Round 2's guessing window moved so its guessing reminder is due again, but nothing touched
    // its submission window -- and round 1 is before the boundary entirely.
    expect(after[1].guessing_reminder_sent_at).toBeNull();
    expect(after[1].guessing_last_call_sent_at).toBeNull();
    expect(after[1].submission_reminder_sent_at).not.toBeNull();
    expect(after[1].submission_last_call_sent_at).not.toBeNull();
    expect(after[0].submission_reminder_sent_at).not.toBeNull();
    expect(after[0].guessing_reminder_sent_at).not.toBeNull();
  });

  // The split point inside a round cascades to nothing but the next round's submission window --
  // the asymmetry is the point, and this is the behaviour #75 shipped.
  it('slides nothing when only the submission deadline moves', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'patch-no-slide@example.com');

    const res = await request(app)
      .patch(`/rounds/${rounds[1].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ submissionDeadline: new Date(rounds[1].submission_deadline.getTime() + DAY).toISOString() });

    expect(res.status).toBe(200);
    const after = await scheduleOf(leagueId);
    expect(after[1].guessing_deadline).toEqual(rounds[1].guessing_deadline);
    expect(after[2].submission_deadline).toEqual(rounds[2].submission_deadline);
    expect(after[2].guessing_deadline).toEqual(rounds[2].guessing_deadline);
    expect(after[3]).toEqual(rounds[3]);
  });

  // The slide runs off the end of the season here: nothing follows round 4 to move.
  it('patches the last round of the season with nothing after it to slide', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'patch-slide-last@example.com');
    const guessingDeadline = new Date(rounds[3].guessing_deadline.getTime() + 7 * DAY).toISOString();

    const res = await request(app)
      .patch(`/rounds/${rounds[3].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ guessingDeadline });

    expect(res.status).toBe(200);
    expect(res.body.rounds.map((r: { number: number }) => r.number)).toEqual([4]);
    const after = await scheduleOf(leagueId);
    expect(after[3].guessing_deadline).toEqual(new Date(guessingDeadline));
    expect(after.slice(0, 3)).toEqual(rounds.slice(0, 3));
  });

  // A hand-edited or legacy season need not be monotonic, so the guarantee that a slide only ever
  // touches future rounds is asserted rather than assumed.
  it('409s a slide that would move a round that is already over', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'patch-slide-played@example.com');
    await closeGuessingWindow(rounds[3].id);

    const res = await request(app)
      .patch(`/rounds/${rounds[1].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ guessingDeadline: new Date(rounds[1].guessing_deadline.getTime() + DAY).toISOString() });

    expect(res.status).toBe(409);
    expect((await scheduleOf(leagueId))[1]).toEqual(rounds[1]);
  });

  it('409s a round whose guessing deadline has already passed', async () => {
    const { app } = buildApp();
    const { host, rounds } = await createSeason(app, 'patch-over@example.com');
    await closeGuessingWindow(rounds[2].id);

    const res = await request(app)
      .patch(`/rounds/${rounds[2].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ theme: 'Deep cuts' });

    expect(res.status).toBe(409);
  });

  it('still names a round that is already being guessed', async () => {
    const { app } = buildApp();
    const { host, rounds } = await createSeason(app, 'patch-guessing-theme@example.com');
    await closeSubmissionWindow(testDb.pool, rounds[2].id);

    const res = await request(app)
      .patch(`/rounds/${rounds[2].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ theme: 'Deep cuts' });

    expect(res.status).toBe(200);
    expect(res.body.rounds[0].theme).toBe('Deep cuts');
  });

  // new Date(null) is the epoch, not an invalid date, so a null slides past a validity check.
  it('rejects a deadline that is not a string', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'patch-null@example.com');

    const res = await request(app)
      .patch(`/rounds/${rounds[0].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ submissionDeadline: null });

    expect(res.status).toBe(400);
    expect((await scheduleOf(leagueId))[0].submission_deadline).toEqual(rounds[0].submission_deadline);
  });

  // The sweep sends each reminder once (`... IS NULL`), so a flag left set from the old window
  // would mean the moved deadline is never announced.
  it('clears the reminder already sent against a window it moves', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'patch-reminders@example.com');
    await markRemindersSent(testDb.pool, leagueId);

    await request(app)
      .patch(`/rounds/${rounds[1].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ submissionDeadline: new Date(rounds[1].submission_deadline.getTime() + DAY).toISOString() });

    const after = await scheduleOf(leagueId);
    // Round 2's submission deadline moved: that ends its submission window and starts its guessing
    // window, so both reminders reset. The guessing last call is timed off the guessing deadline
    // alone and stays; rounds 3 and 4 are untouched.
    expect(after[1].submission_reminder_sent_at).toBeNull();
    expect(after[1].submission_last_call_sent_at).toBeNull();
    expect(after[1].guessing_reminder_sent_at).toBeNull();
    expect(after[1].guessing_last_call_sent_at).not.toBeNull();
    expect(after[2].submission_reminder_sent_at).not.toBeNull();
    expect(after[3].submission_reminder_sent_at).not.toBeNull();
  });

  it('leaves both deadlines untouched on a theme-only patch', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'patch-theme-only@example.com');

    await request(app)
      .patch(`/rounds/${rounds[2].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ theme: 'Deep cuts' });

    const after = await scheduleOf(leagueId);
    expect(after[2].submission_deadline).toEqual(rounds[2].submission_deadline);
    expect(after[2].guessing_deadline).toEqual(rounds[2].guessing_deadline);
    expect(after[2].submission_opens_at).toEqual(rounds[2].submission_opens_at);
  });

  it('keeps the theme on a deadline-only patch', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'patch-deadline-only@example.com');

    const res = await request(app)
      .patch(`/rounds/${rounds[0].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ guessingDeadline: new Date(rounds[0].guessing_deadline.getTime() - DAY).toISOString() });

    expect(res.status).toBe(200);
    expect(res.body.rounds[0].theme).toBe(round1.theme);
    expect((await scheduleOf(leagueId))[0].theme).toBe(round1.theme);
  });

  // Round N+1's submissions open as round N's guessing closes, so moving only round N's
  // submission deadline must leave every other round exactly where it is.
  it('leaves the next round alone when only the submission deadline moves', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'patch-opens-at@example.com');

    await request(app)
      .patch(`/rounds/${rounds[1].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ submissionDeadline: new Date(rounds[1].submission_deadline.getTime() + DAY).toISOString() });

    const after = await scheduleOf(leagueId);
    expect(after[2]).toEqual(rounds[2]);
    expect(after[3]).toEqual(rounds[3]);
  });

  it('moves the next round\'s submission window with the patched round\'s guessing deadline', async () => {
    const { app } = buildApp();
    const { host, leagueId, rounds } = await createSeason(app, 'patch-opens-at-held@example.com');
    const guessingDeadline = new Date(rounds[1].guessing_deadline.getTime() - DAY);

    await request(app)
      .patch(`/rounds/${rounds[1].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ guessingDeadline: guessingDeadline.toISOString() });

    expect((await scheduleOf(leagueId))[2].submission_opens_at).toEqual(guessingDeadline);
  });


  it('accepts a patch to the final round of a season', async () => {
    const { app } = buildApp();
    const { host, rounds } = await createSeason(app, 'patch-last@example.com', 2);

    const res = await request(app)
      .patch(`/rounds/${rounds[1].id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ guessingDeadline: new Date(rounds[1].guessing_deadline.getTime() + 5 * DAY).toISOString() });

    expect(res.status).toBe(200);
  });
});

// The schedule screen (#77) needs every round of the season, not just the current one, plus
// whether the viewer is the host -- a member who sees edit affordances only finds out on the 403.
describe('GET /leagues/:leagueId/rounds', () => {
  it('rejects requests without a session', async () => {
    const { app } = buildApp();
    const { leagueId } = await createSeason(app, 'rounds-anon@example.com');
    expect((await request(app).get(`/leagues/${leagueId}/rounds`)).status).toBe(401);
  });

  it('404s for an unknown season', async () => {
    const { app } = buildApp();
    const { host } = await createSeason(app, 'rounds-404@example.com');
    const res = await request(app)
      .get('/leagues/00000000-0000-0000-0000-000000000000/rounds')
      .set('Authorization', `Bearer ${host.token}`);
    expect(res.status).toBe(404);
  });

  it('403s someone who is not in the season', async () => {
    const { app } = buildApp();
    const { leagueId } = await createSeason(app, 'rounds-outsider-host@example.com');
    const outsider = await signUp(app, 'rounds-outsider@example.com');
    const res = await request(app).get(`/leagues/${leagueId}/rounds`).set('Authorization', `Bearer ${outsider.token}`);
    expect(res.status).toBe(403);
  });

  it('returns the whole season in round order, with only round 1 themed', async () => {
    const { app } = buildApp();
    const { host, leagueId } = await createSeason(app, 'rounds-host@example.com');

    const res = await request(app).get(`/leagues/${leagueId}/rounds`).set('Authorization', `Bearer ${host.token}`);

    expect(res.status).toBe(200);
    expect(res.body.isHost).toBe(true);
    expect(res.body.rounds.map((r: { number: number }) => r.number)).toEqual([1, 2, 3, 4]);
    expect(res.body.rounds.map((r: { theme: string | null }) => r.theme)).toEqual([
      'One-hit wonders',
      null,
      null,
      null,
    ]);
    // Phases don't overlap: round 2's guessing closes before round 3's submissions do.
    expect(Date.parse(res.body.rounds[1].guessingDeadline)).toBeLessThan(
      Date.parse(res.body.rounds[2].submissionDeadline),
    );
  });

  it('tells a member they are not the host', async () => {
    const { app } = buildApp();
    const { leagueId, inviteCode } = await createSeason(app, 'rounds-member-host@example.com');
    const player = await signUp(app, 'rounds-member@example.com');
    await request(app).post(`/leagues/invite/${inviteCode}/join`).set('Authorization', `Bearer ${player.token}`);

    const res = await request(app).get(`/leagues/${leagueId}/rounds`).set('Authorization', `Bearer ${player.token}`);

    expect(res.status).toBe(200);
    expect(res.body.isHost).toBe(false);
    expect(res.body.rounds).toHaveLength(4);
  });

  // Round metadata only -- submissions stay anonymous until guesses lock (PRODUCT.md, Principle 1).
  it('leaks nothing beyond round metadata', async () => {
    const { app } = buildApp();
    const { host, leagueId } = await createSeason(app, 'rounds-shape@example.com');

    const res = await request(app).get(`/leagues/${leagueId}/rounds`).set('Authorization', `Bearer ${host.token}`);

    expect(Object.keys(res.body.rounds[0]).sort()).toEqual([
      'guessingDeadline',
      'id',
      'number',
      'submissionDeadline',
      'submissionOpensAt',
      'subtitle',
      'theme',
    ]);
  });
});

describe('GET /leagues/:leagueId/overview', () => {
  const overview = (app: Express, leagueId: string, token: string) =>
    request(app).get(`/leagues/${leagueId}/overview`).set('Authorization', `Bearer ${token}`);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the response body is raw JSON.
  const roundNumbered = (body: any, number: number): any =>
    body.rounds.find((r: { number: number }) => r.number === number);

  it('rejects requests without a session', async () => {
    const { app } = buildApp();
    const { leagueId } = await createLeagueWithPlayers(app, 4);
    expect((await request(app).get(`/leagues/${leagueId}/overview`)).status).toBe(401);
  });

  it('404s for an unknown season', async () => {
    const { app } = buildApp();
    const { members } = await createLeagueWithPlayers(app, 4);
    const res = await overview(app, '00000000-0000-0000-0000-000000000000', members[0].token);
    expect(res.status).toBe(404);
  });

  it('403s someone who is not in the season', async () => {
    const { app } = buildApp();
    const { leagueId } = await createLeagueWithPlayers(app, 4);
    const outsider = await signUp(app, 'overview-outsider@example.com');
    expect((await overview(app, leagueId, outsider.token)).status).toBe(403);
  });

  // PRODUCT.md Principle 1, one test per phase. Naming who has *not* submitted narrows the
  // guessing pool, so the submitter list is the server's to withhold -- never the client's to hide.
  it('names the submitters while the submission window is open', async () => {
    const { app } = buildApp();
    const { leagueId, members } = await createLeagueWithPlayers(app, 4);

    const res = await overview(app, leagueId, members[0].token);
    const round = roundNumbered(res.body, 1);

    expect(res.status).toBe(200);
    expect(round.phase).toBe('submission');
    expect(round.submittedCount).toBe(4);
    expect(round.submitters.map((p: { accountId: string }) => p.accountId).sort()).toEqual(
      members.map((m) => m.accountId).sort(),
    );
  });

  it('withholds the submitters once guessing opens, but still counts them', async () => {
    const { app } = buildApp();
    const { leagueId, roundId, members } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(testDb.pool, roundId);

    const res = await overview(app, leagueId, members[0].token);
    const round = roundNumbered(res.body, 1);

    expect(round.phase).toBe('guessing');
    // Absent, not empty: an empty array would read as "nobody submitted".
    expect('submitters' in round).toBe(false);
    expect(round.submittedCount).toBe(4);
  });

  // The playlist is final at the submission deadline (#88): a no-show must not wedge the round, so
  // guessing runs on whatever tracks are in.
  it('guesses on a partial playlist when a member never submits', async () => {
    const { app } = buildApp();
    const { leagueId, inviteCode, roundId, members } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(testDb.pool, roundId);

    // One more player, no track: the playlist is a member short, and the round is still guessable.
    const latecomer = await signUp(app, 'overview-guessing-open@example.com');
    await request(app).post(`/leagues/invite/${inviteCode}/join`).set('Authorization', `Bearer ${latecomer.token}`);

    const round = roundNumbered((await overview(app, leagueId, members[0].token)).body, 1);
    expect(round.phase).toBe('guessing');
    expect(round.submittedCount).toBe(4);
  });

  // `you.submission` is deliberately *outside* the anonymity branch: your own track tells you
  // nothing you didn't already know, so it is present in all three phases. Nobody else's is, ever.
  it('returns the viewer’s own track in every phase, and never anyone else’s', async () => {
    const { app } = buildApp();
    const { leagueId, roundId, members } = await createLeagueWithPlayers(app, 4);
    await request(app)
      .post(`/rounds/${roundId}/submissions`)
      .set('Authorization', `Bearer ${members[1].token}`)
      .send({
        externalId: 'someone-elses-track',
        title: 'SOMEONE ELSES SECRET',
        artist: 'SOMEONE ELSES ARTIST',
        service: 'youtube_music',
      });

    const mine = { service: 'youtube_music', title: `Song by ${members[0].accountId}`, artist: 'Artist', thumbnailUrl: expect.stringContaining('i.ytimg.com'), comment: null, submissionId: expect.any(String), playback: expect.objectContaining({ deepLink: expect.any(String) }) };
    const check = async (phase: string) => {
      const res = await overview(app, leagueId, members[0].token);
      const round = roundNumbered(res.body, 1);
      expect(round.phase).toBe(phase);
      expect(round.you.submission).toEqual(mine);
      expect(JSON.stringify(res.body)).not.toContain('SOMEONE ELSES');
    };

    await check('submission');
    await closeSubmissionWindow(testDb.pool, roundId);
    await check('guessing');
    await closeGuessingWindow(roundId);
    await check('results');
  });

  it('returns a null submission for a member who has not submitted', async () => {
    const { app } = buildApp();
    const { leagueId, inviteCode } = await createLeagueWithPlayers(app, 4);
    const latecomer = await signUp(app, 'overview-no-track@example.com');
    await request(app).post(`/leagues/invite/${inviteCode}/join`).set('Authorization', `Bearer ${latecomer.token}`);

    const round = roundNumbered((await overview(app, leagueId, latecomer.token)).body, 1);

    expect(round.you).toEqual({ submitted: false, guessesRemaining: 0, submission: null });
  });

  it('names the submitters again once the round is over', async () => {
    const { app } = buildApp();
    const { leagueId, roundId, members } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(testDb.pool, roundId);
    await closeGuessingWindow(roundId);

    const round = roundNumbered((await overview(app, leagueId, members[0].token)).body, 1);

    expect(round.phase).toBe('results');
    expect(round.submitters).toHaveLength(4);
  });

  it('counts a scored round in the standings and excludes one still being guessed', async () => {
    const { app } = buildApp();
    const { leagueId, roundId, members, submissions } = await createLeagueWithPlayers(app, 4, {
      seasonLength: 2,
    });
    const round2 = (await scheduleOf(leagueId))[1];

    await closeSubmissionWindow(testDb.pool, roundId);
    const round1Track = submissions.find((s) => s.accountId === members[1].accountId)!;
    await guess(app, roundId, round1Track.submissionId, members[0].token, members[1].accountId);

    const round2Submissions = [];
    for (const member of members) {
      const res = await submitTrack(app, round2.id, member);
      round2Submissions.push({ accountId: member.accountId, submissionId: res.body.submissionId as string });
    }
    await closeSubmissionWindow(testDb.pool, round2.id);
    const round2Track = round2Submissions.find((s) => s.accountId === members[1].accountId)!;
    await guess(app, round2.id, round2Track.submissionId, members[0].token, members[1].accountId);

    await closeGuessingWindow(roundId);

    const res = await overview(app, leagueId, members[0].token);

    // Two correct guesses were made; only round 1's counts, because round 2 is still in play and a
    // running correct-guess count would narrow what is left to guess.
    expect(res.body.standings.find((s: { accountId: string }) => s.accountId === members[0].accountId).score).toBe(1);
    expect(res.body.scoredRoundCount).toBe(1);
    expect(res.body.winners).toEqual([]);
    expect(res.body.league.concluded).toBe(false);
  });

  it('keeps a member who has done nothing on the roster and on zero', async () => {
    const { app } = buildApp();
    const { leagueId, inviteCode, members } = await createLeagueWithPlayers(app, 4);
    const latecomer = await signUp(app, 'overview-latecomer@example.com');
    await request(app).post(`/leagues/invite/${inviteCode}/join`).set('Authorization', `Bearer ${latecomer.token}`);

    const res = await overview(app, leagueId, members[0].token);

    expect(res.body.members.map((m: { accountId: string }) => m.accountId)).toContain(latecomer.accountId);
    expect(res.body.standings.find((s: { accountId: string }) => s.accountId === latecomer.accountId).score).toBe(0);
    // Ordered by joined_at, so the roster is stable between loads.
    expect(res.body.members.at(-1).accountId).toBe(latecomer.accountId);
    expect(res.body.members[0].joinedAt).toBeTruthy();
  });

  it('counts down your own guesses, never counting your own track', async () => {
    const { app } = buildApp();
    const { leagueId, roundId, members, submissions } = await createLeagueWithPlayers(app, 4);
    await closeSubmissionWindow(testDb.pool, roundId);

    const before = roundNumbered((await overview(app, leagueId, members[0].token)).body, 1);
    // Four tracks in the round, but never your own: three to guess.
    expect(before.you).toMatchObject({ submitted: true, guessesRemaining: 3 });
    expect(before.guessedPlayers).toEqual([]);

    for (const other of members.slice(1)) {
      const track = submissions.find((s) => s.accountId === other.accountId)!;
      await guess(app, roundId, track.submissionId, members[0].token, other.accountId);
    }

    const after = roundNumbered((await overview(app, leagueId, members[0].token)).body, 1);
    expect(after.you.guessesRemaining).toBe(0);
    // Who has answered, never what they answered -- safe in every phase.
    expect(after.guessedPlayers.map((p: { accountId: string }) => p.accountId)).toEqual([members[0].accountId]);
  });

  it('names every player tied at the top once the season concludes', async () => {
    const { app } = buildApp();
    const { leagueId, roundId, members, submissions } = await createLeagueWithPlayers(app, 4, {
      seasonLength: 1,
    });
    await closeSubmissionWindow(testDb.pool, roundId);

    const trackOf = (accountId: string) => submissions.find((s) => s.accountId === accountId)!;
    await guess(app, roundId, trackOf(members[1].accountId).submissionId, members[0].token, members[1].accountId);
    await guess(app, roundId, trackOf(members[0].accountId).submissionId, members[1].token, members[0].accountId);
    await closeGuessingWindow(roundId);

    const res = await overview(app, leagueId, members[0].token);

    expect(res.body.league.concluded).toBe(true);
    expect(res.body.scoredRoundCount).toBe(1);
    expect(res.body.winners.map((w: { accountId: string }) => w.accountId).sort()).toEqual(
      [members[0].accountId, members[1].accountId].sort(),
    );
    // Ranked, so the screen can render the list as it comes.
    expect(res.body.standings.map((s: { score: number }) => s.score)).toEqual([1, 1, 0, 0]);
  });

  it('gives a non-host member the invite code so they can top the season up', async () => {
    const { app } = buildApp();
    const { leagueId, inviteCode, members } = await createLeagueWithPlayers(app, 4);

    const res = await overview(app, leagueId, members[1].token);

    expect(res.body.league.isHost).toBe(false);
    expect(res.body.league.inviteCode).toBe(inviteCode);
    expect(res.body.league.name).toBe('Office League');
    expect(res.body.league.seasonLength).toBe(8);
    expect(res.body.host.accountId).toBe(members[0].accountId);
  });

  it('marks exactly one round current, agreeing with the home screen', async () => {
    const { app } = buildApp();
    const { leagueId, roundId, members } = await createLeagueWithPlayers(app, 4);

    const fresh = await overview(app, leagueId, members[0].token);
    expect(fresh.body.rounds.filter((r: { isCurrent: boolean }) => r.isCurrent).map((r: { id: string }) => r.id)).toEqual(
      [roundId],
    );

    // Round 1 over: the current round moves on, it does not vanish.
    await closeSubmissionWindow(testDb.pool, roundId);
    await closeGuessingWindow(roundId);
    const later = await overview(app, leagueId, members[0].token);
    expect(later.body.rounds.filter((r: { isCurrent: boolean }) => r.isCurrent)).toHaveLength(1);
    expect(roundNumbered(later.body, 2).isCurrent).toBe(true);
  });

  it('returns the whole season, unthemed rounds and all', async () => {
    const { app } = buildApp();
    const { leagueId, members } = await createLeagueWithPlayers(app, 4);

    const res = await overview(app, leagueId, members[0].token);

    expect(res.body.rounds.map((r: { number: number }) => r.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(roundNumbered(res.body, 2).theme).toBeNull();
    expect(roundNumbered(res.body, 2).submittedCount).toBe(0);
    expect(res.body.scoredRoundCount).toBe(0);
  });
});

describe('GET /rounds/:roundId/overview', () => {
  const roundOverview = (app: Express, roundId: string, token: string) =>
    request(app).get(`/rounds/${roundId}/overview`).set('Authorization', `Bearer ${token}`);

  /**
   * The same round as the season page sees it, minus `isCurrent` -- that is a fact about the
   * season, not about the round, and a single-round URL has no season to compare against.
   */
  async function seasonEntry(app: Express, leagueId: string, roundId: string, token: string) {
    const res = await request(app).get(`/leagues/${leagueId}/overview`).set('Authorization', `Bearer ${token}`);
    const entry = res.body.rounds.find((r: { id: string }) => r.id === roundId);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- stripping the one extra field.
    const { isCurrent, ...round } = entry;
    return round;
  }

  it('rejects requests without a session', async () => {
    const { app } = buildApp();
    const { roundId } = await createLeagueWithPlayers(app, 4);
    expect((await request(app).get(`/rounds/${roundId}/overview`)).status).toBe(401);
  });

  it('404s for an unknown round', async () => {
    const { app } = buildApp();
    const { members } = await createLeagueWithPlayers(app, 4);
    const res = await roundOverview(app, '00000000-0000-0000-0000-000000000000', members[0].token);
    expect(res.status).toBe(404);
  });

  it('403s someone who is not in the round’s season', async () => {
    const { app } = buildApp();
    const { roundId } = await createLeagueWithPlayers(app, 4);
    const outsider = await signUp(app, 'round-overview-outsider@example.com');
    expect((await roundOverview(app, roundId, outsider.token)).status).toBe(403);
  });

  it('names the season so the page can get back to the season without a second request', async () => {
    const { app } = buildApp();
    const { leagueId, roundId, members } = await createLeagueWithPlayers(app, 4);

    const res = await roundOverview(app, roundId, members[0].token);

    expect(res.status).toBe(200);
    expect(res.body.leagueId).toBe(leagueId);
    expect(res.body.leagueName).toBe('Office League');
  });

  // The test that earns its keep: one assembly helper means the two routes cannot disagree, and
  // the anonymity rule (PRODUCT.md Principle 1) stays implemented once instead of implemented
  // twice and updated once. Re-testing the rule here would only prove the copy still agrees today.
  it('answers with exactly the round the season page draws, in every phase', async () => {
    const { app } = buildApp();
    const { leagueId, roundId, members, submissions } = await createLeagueWithPlayers(app, 4);
    const token = members[0].token;

    const open = await roundOverview(app, roundId, token);
    expect(open.body.round.phase).toBe('submission');
    expect(open.body.round.submitters).toHaveLength(4);
    expect(open.body.round).toEqual(await seasonEntry(app, leagueId, roundId, token));

    await closeSubmissionWindow(testDb.pool, roundId);
    const track = submissions.find((s) => s.accountId === members[1].accountId)!;
    await guess(app, roundId, track.submissionId, token, members[1].accountId);

    const guessing = await roundOverview(app, roundId, token);
    expect(guessing.body.round.phase).toBe('guessing');
    // Absent, not empty -- toEqual would happily call an undefined field equal to a missing one.
    expect('submitters' in guessing.body.round).toBe(false);
    expect(guessing.body.round.you).toEqual({
      submitted: true,
      guessesRemaining: 2,
      submission: { service: 'youtube_music', title: `Song by ${members[0].accountId}`, artist: 'Artist', thumbnailUrl: expect.stringMatching(/^https:\/\/i\.ytimg\.com\/vi\/track-.+\/mqdefault\.jpg$/), comment: null, submissionId: expect.any(String), playback: expect.objectContaining({ deepLink: expect.any(String) }) },
    });
    expect(guessing.body.round).toEqual(await seasonEntry(app, leagueId, roundId, token));

    await closeGuessingWindow(roundId);
    const over = await roundOverview(app, roundId, token);
    expect(over.body.round.phase).toBe('results');
    expect(over.body.round.submitters).toHaveLength(4);
    expect(over.body.round).toEqual(await seasonEntry(app, leagueId, roundId, token));
  });

  it('serves a round nobody has touched, theme and all', async () => {
    const { app } = buildApp();
    const { leagueId, members } = await createLeagueWithPlayers(app, 4);
    const round2 = (await scheduleOf(leagueId))[1];

    const res = await roundOverview(app, round2.id, members[0].token);

    // Rounds 2..N are created themeless (#74) and this URL has to work before anyone plays them.
    expect(res.body.round.theme).toBeNull();
    expect(res.body.round.submittedCount).toBe(0);
    expect(res.body.round.you).toEqual({ submitted: false, guessesRemaining: 0, submission: null });
    expect(res.body.round).toEqual(await seasonEntry(app, leagueId, round2.id, members[0].token));
  });
});

describe('DELETE /leagues/:leagueId', () => {
  it('lets the host delete the season and its rounds, and 403s a member', async () => {
    const { app } = buildApp();
    const { host, leagueId, inviteCode } = await createSeason(app, 'delete-host@example.com');
    const player = await signUp(app, 'delete-member@example.com');
    await request(app).post(`/leagues/invite/${inviteCode}/join`).set('Authorization', `Bearer ${player.token}`);

    const denied = await request(app).delete(`/leagues/${leagueId}`).set('Authorization', `Bearer ${player.token}`);
    expect(denied.status).toBe(403);

    const res = await request(app).delete(`/leagues/${leagueId}`).set('Authorization', `Bearer ${host.token}`);
    expect(res.status).toBe(204);
    expect(await scheduleOf(leagueId)).toHaveLength(0);

    const again = await request(app).delete(`/leagues/${leagueId}`).set('Authorization', `Bearer ${host.token}`);
    expect(again.status).toBe(404);
  });

  it('lets the host remove a player, who may rejoin, and refuses anyone else or the host', async () => {
    const { app } = buildApp();
    const { host, leagueId, inviteCode } = await createSeason(app, 'remove-host@example.com');
    const player = await signUp(app, 'remove-member@example.com');
    const other = await signUp(app, 'remove-other@example.com');
    for (const p of [player, other]) {
      await request(app).post(`/leagues/invite/${inviteCode}/join`).set('Authorization', `Bearer ${p.token}`);
    }
    const url = (id: string) => `/leagues/${leagueId}/members/${id}`;
    const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

    expect((await request(app).delete(url(other.accountId)).set(auth(player.token))).status).toBe(403);
    expect((await request(app).delete(url(host.accountId)).set(auth(host.token))).status).toBe(400);
    expect((await request(app).delete(url(player.accountId)).set(auth(host.token))).status).toBe(204);
    expect((await request(app).delete(url(player.accountId)).set(auth(host.token))).status).toBe(404);

    const overview = await request(app).get(`/leagues/${leagueId}/overview`).set(auth(host.token));
    expect(overview.body.members.map((m: { accountId: string }) => m.accountId)).not.toContain(player.accountId);
    expect((await request(app).get(`/leagues/${leagueId}/overview`).set(auth(player.token))).status).toBe(403);
    expect((await request(app).post(`/leagues/invite/${inviteCode}/join`).set(auth(player.token))).status).toBe(200);
  });

  // #272: a plain removal keeps scored rounds intact; only the round still in play loses their track.
  it('keeps a removed player\'s past tracks and guesses, and gives them back on rejoin', async () => {
    const { app } = buildApp();
    const { host, leagueId, inviteCode, rounds } = await createSeason(app, 'keep-host@example.com');
    const player = await signUp(app, 'keep-member@example.com');
    const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
    await request(app).post(`/leagues/invite/${inviteCode}/join`).set(auth(player.token));
    const submit = async (roundId: string, accountId: string) =>
      (
        await testDb.pool.query<{ id: string }>(
          `INSERT INTO submissions (round_id, account_id, service, external_id, title, artist)
           VALUES ($1, $2, 'bandcamp', gen_random_uuid()::text, 't', 'a') RETURNING id`,
          [roundId, accountId],
        )
      ).rows[0].id;
    const hostTrack = await submit(rounds[0].id, host.accountId);
    await submit(rounds[0].id, player.accountId);
    await testDb.pool.query('INSERT INTO guesses (submission_id, guesser_account_id, guessed_account_id) VALUES ($1, $2, $3)', [
      hostTrack,
      player.accountId,
      host.accountId,
    ]);
    await closeGuessingWindow(rounds[0].id);
    await submit(rounds[1].id, player.accountId);

    expect((await request(app).delete(`/leagues/${leagueId}/members/${player.accountId}`).set(auth(host.token))).status).toBe(204);

    const theirs = async () =>
      (
        await testDb.pool.query<{ round_id: string }>('SELECT round_id FROM submissions WHERE account_id = $1', [player.accountId])
      ).rows.map((r) => r.round_id);
    expect(await theirs()).toEqual([rounds[0].id]);
    const overview = await request(app).get(`/leagues/${leagueId}/overview`).set(auth(host.token));
    const current = overview.body.rounds.find((r: { isCurrent: boolean }) => r.isCurrent);
    expect(current.submittedCount).toBe(0);
    expect(overview.body.members.map((m: { accountId: string }) => m.accountId)).not.toContain(player.accountId);

    expect((await request(app).post(`/leagues/invite/${inviteCode}/join`).set(auth(player.token))).status).toBe(200);
    expect(await theirs()).toEqual([rounds[0].id]);
    const guesses = await testDb.pool.query('SELECT 1 FROM guesses WHERE guesser_account_id = $1', [player.accountId]);
    expect(guesses.rowCount).toBe(1);
  });

  it('lets the host remove and block a player, list them as blocked, and unblock them', async () => {
    const { app } = buildApp();
    const { host, leagueId, inviteCode } = await createSeason(app, 'block-host@example.com');
    const player = await signUp(app, 'block-member@example.com');
    const other = await signUp(app, 'block-other@example.com');
    const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
    for (const p of [player, other]) await request(app).post(`/leagues/invite/${inviteCode}/join`).set(auth(p.token));
    const join = () => request(app).post(`/leagues/invite/${inviteCode}/join`).set(auth(player.token));
    const blocked = async (token: string) =>
      (await request(app).get(`/leagues/${leagueId}/overview`).set(auth(token))).body.blocked as { accountId: string }[] | undefined;

    expect((await request(app).delete(`/leagues/${leagueId}/members/${player.accountId}?block=true`).set(auth(host.token))).status).toBe(204);
    expect((await join()).status).toBe(403);
    expect((await blocked(host.token))?.map((p) => p.accountId)).toEqual([player.accountId]);
    expect(await blocked(other.token)).toBeUndefined();

    const unblock = (token: string) => request(app).delete(`/leagues/${leagueId}/blocked/${player.accountId}`).set(auth(token));
    expect((await unblock(other.token)).status).toBe(403);
    expect((await unblock(host.token)).status).toBe(204);
    expect((await unblock(host.token)).status).toBe(404);
    expect(await blocked(host.token)).toEqual([]);
    expect((await join()).status).toBe(200);
  });

  it('lets a player leave a season and rejoin later', async () => {
    const { app } = buildApp();
    const { leagueId, inviteCode } = await createSeason(app, 'leave-host@example.com');
    const player = await signUp(app, 'leave-member@example.com');
    const auth = { Authorization: `Bearer ${player.token}` };
    await request(app).post(`/leagues/invite/${inviteCode}/join`).set(auth);

    expect((await request(app).delete(`/leagues/${leagueId}/members/${player.accountId}`).set(auth)).status).toBe(204);
    expect((await request(app).get(`/leagues/${leagueId}/overview`).set(auth)).status).toBe(403);
    expect((await request(app).post(`/leagues/invite/${inviteCode}/join`).set(auth)).status).not.toBe(403);
  });
});
