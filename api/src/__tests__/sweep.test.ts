import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { startTestDb, type TestDb } from './testDb.js';
import { buildApp, signUp } from './testHelpers.js';
import { FakeEmailChannel, FakePushChannel } from '../notifications/fakeChannels.js';
import { AppleMusicAdapter } from '../adapters/appleMusicAdapter.js';
import { FakeBandcampAdapter, FakeMusicServiceAdapter } from '../adapters/fakeAdapter.js';
import { runNotificationSweep } from '../notifications/sweep.js';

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

async function createAccount(email: string): Promise<string> {
  const res = await testDb.pool.query<{ id: string }>(
    "INSERT INTO accounts (email, password_hash) VALUES ($1, 'hash') RETURNING id",
    [email],
  );
  return res.rows[0].id;
}

async function createLeague(hostId: string, seasonLength = 8): Promise<string> {
  const res = await testDb.pool.query<{ id: string }>(
    `INSERT INTO leagues (name, season_length, host_account_id, invite_code) VALUES ('L', $1, $2, $3) RETURNING id`,
    [seasonLength, hostId, `code-${Math.random()}`],
  );
  return res.rows[0].id;
}

async function addMember(leagueId: string, accountId: string) {
  await testDb.pool.query('INSERT INTO league_members (league_id, account_id) VALUES ($1, $2)', [leagueId, accountId]);
}

async function createRound(
  leagueId: string,
  roundNumber: number,
  createdAt: Date,
  submissionDeadline: Date,
  guessingDeadline: Date,
): Promise<string> {
  const res = await testDb.pool.query<{ id: string }>(
    `INSERT INTO rounds (league_id, round_number, theme, submission_deadline, guessing_deadline, created_at)
     VALUES ($1, $2, 'Theme', $3, $4, $5) RETURNING id`,
    [leagueId, roundNumber, submissionDeadline.toISOString(), guessingDeadline.toISOString(), createdAt.toISOString()],
  );
  return res.rows[0].id;
}

async function submit(roundId: string, accountId: string) {
  await testDb.pool.query(
    `INSERT INTO submissions (round_id, account_id, service, external_id, title, artist)
     VALUES ($1, $2, 'youtube_music', 'x', 'Song', 'Artist')`,
    [roundId, accountId],
  );
}

function buildDeps() {
  return { pool: testDb.pool, pushChannel: new FakePushChannel(), emailChannel: new FakeEmailChannel(), appBaseUrl: 'https://app.test' };
}

describe('runNotificationSweep', () => {
  it('badges the reminder push with its own round, since the reminder is only marked sent afterwards', async () => {
    const host = await createAccount(`host-${Math.random()}@example.com`);
    const leagueId = await createLeague(host);
    await addMember(leagueId, host);
    await testDb.pool.query("INSERT INTO push_tokens (account_id, platform, token) VALUES ($1, 'expo', 'tok-b')", [host]);
    const day = 24 * 3600 * 1000;
    const now = new Date();
    await createRound(leagueId, 1, new Date(+now - 4 * day), new Date(+now + day), new Date(+now + 8 * day)); // 20% left = now

    const deps = buildDeps();
    await runNotificationSweep(deps, now);

    expect(deps.pushChannel.sent[0]).toMatchObject({ tokens: [{ token: 'tok-b', badge: 1 }] });
  });

  it('reminds only members who have not submitted, once, via email by default', async () => {
    const host = await createAccount(`host-${Math.random()}@example.com`);
    const laggard = await createAccount(`laggard-${Math.random()}@example.com`);
    const leagueId = await createLeague(host);
    await addMember(leagueId, host);
    await addMember(leagueId, laggard);
    const roundId = await createRound(
      leagueId,
      1,
      new Date('2030-01-01T00:00:00Z'),
      new Date('2030-01-06T00:00:00Z'), // 5-day window, 20% remaining = Jan 5
      new Date('2030-01-13T00:00:00Z'),
    );
    await submit(roundId, host);

    const deps = buildDeps();
    await runNotificationSweep(deps, new Date('2030-01-05T00:00:00Z'));

    const notifs = await testDb.pool.query('SELECT account_id, type FROM notifications');
    expect(notifs.rows).toEqual([{ account_id: laggard, type: 'submission_reminder' }]);
    expect(deps.emailChannel.sent).toHaveLength(1);
    expect(deps.emailChannel.sent[0].payload.appLink).toBe(`https://app.test/round/${roundId}/submit`);
    expect(deps.pushChannel.sent).toHaveLength(0); // no push token registered for laggard

    await runNotificationSweep(deps, new Date('2030-01-05T00:00:00Z'));
    const again = await testDb.pool.query('SELECT * FROM notifications');
    expect(again.rows).toHaveLength(1); // idempotent
  });

  it('does not remind before the threshold, and skips email when disabled', async () => {
    const host = await createAccount(`host-${Math.random()}@example.com`);
    const leagueId = await createLeague(host);
    await addMember(leagueId, host);
    await testDb.pool.query(
      'INSERT INTO notification_settings (account_id, push_enabled, email_enabled) VALUES ($1, true, false)',
      [host],
    );
    await createRound(
      leagueId,
      1,
      new Date('2030-01-01T00:00:00Z'),
      new Date('2030-01-06T00:00:00Z'),
      new Date('2030-01-13T00:00:00Z'),
    );

    const deps = buildDeps();
    await runNotificationSweep(deps, new Date('2030-01-04T00:00:00Z')); // before threshold
    expect((await testDb.pool.query('SELECT * FROM notifications')).rows).toHaveLength(0);

    await runNotificationSweep(deps, new Date('2030-01-05T00:00:00Z')); // at threshold
    const notifs = await testDb.pool.query('SELECT account_id FROM notifications');
    expect(notifs.rows).toEqual([{ account_id: host }]);
    expect(deps.emailChannel.sent).toHaveLength(0); // disabled
  });

  it('reminds members who have not finished guessing every other submission', async () => {
    const host = await createAccount(`host-${Math.random()}@example.com`);
    const laggard = await createAccount(`laggard-${Math.random()}@example.com`);
    const leagueId = await createLeague(host);
    await addMember(leagueId, host);
    await addMember(leagueId, laggard);
    const roundId = await createRound(
      leagueId,
      1,
      new Date('2030-01-01T00:00:00Z'),
      new Date('2030-01-06T00:00:00Z'),
      new Date('2030-01-11T00:00:00Z'), // 5-day window from submission deadline, 20% remaining = Jan 10
    );
    const hostSub = await testDb.pool.query<{ id: string }>(
      `INSERT INTO submissions (round_id, account_id, service, external_id, title, artist)
       VALUES ($1, $2, 'youtube_music', 'x', 'Song', 'Artist') RETURNING id`,
      [roundId, host],
    );
    await testDb.pool.query(
      'INSERT INTO guesses (submission_id, guesser_account_id, guessed_account_id) VALUES ($1, $2, $3)',
      [hostSub.rows[0].id, host, laggard],
    );

    const deps = buildDeps();
    await runNotificationSweep(deps, new Date('2030-01-10T00:00:00Z'));

    const notifs = await testDb.pool.query("SELECT account_id, type FROM notifications WHERE type = 'guessing_reminder'");
    expect(notifs.rows).toEqual([{ account_id: laggard, type: 'guessing_reminder' }]);
    expect(deps.emailChannel.sent[0].payload.appLink).toMatch(/^https:\/\/app\.test\/round\/.+\/guess$/);
  });

  it('notifies every league member once results are ready, after the guessing deadline passes', async () => {
    const host = await createAccount(`host-${Math.random()}@example.com`);
    const other = await createAccount(`other-${Math.random()}@example.com`);
    const leagueId = await createLeague(host);
    await addMember(leagueId, host);
    await addMember(leagueId, other);
    const roundId = await createRound(
      leagueId,
      1,
      new Date('2030-01-01T00:00:00Z'),
      new Date('2000-01-01T00:00:00Z'),
      new Date('2000-01-02T00:00:00Z'),
    );
    await submit(roundId, host);

    const deps = buildDeps();
    await runNotificationSweep(deps);

    const notifs = await testDb.pool.query<{ account_id: string; type: string }>(
      "SELECT account_id, type FROM notifications WHERE type = 'results_ready' ORDER BY account_id",
    );
    expect(notifs.rows.map((r) => r.account_id).sort()).toEqual([host, other].sort());

    await runNotificationSweep(deps); // idempotent
    const again = await testDb.pool.query("SELECT * FROM notifications WHERE type = 'results_ready'");
    expect(again.rows).toHaveLength(2);
  });

  it('notifies members once a season-final round concludes', async () => {
    const host = await createAccount(`host-${Math.random()}@example.com`);
    const leagueId = await createLeague(host, 1);
    await addMember(leagueId, host);
    await createRound(
      leagueId,
      1,
      new Date('2030-01-01T00:00:00Z'),
      new Date('2000-01-01T00:00:00Z'),
      new Date('2000-01-02T00:00:00Z'),
    );

    const deps = buildDeps();
    await runNotificationSweep(deps);

    const notifs = await testDb.pool.query("SELECT account_id, type FROM notifications WHERE type = 'season_concluded'");
    expect(notifs.rows).toEqual([{ account_id: host, type: 'season_concluded' }]);
    expect(deps.emailChannel.sent[0].payload.data).toEqual({ leagueId, screen: 'final' });
    expect(deps.emailChannel.sent[0].payload.appLink).toBe(`https://app.test/league/${leagueId}/final`);
    // The final round's results_ready is suppressed: the wrap-up covers it.
    expect((await testDb.pool.query("SELECT 1 FROM notifications WHERE type = 'results_ready'")).rowCount).toBe(0);

    await runNotificationSweep(deps); // idempotent
    const again = await testDb.pool.query("SELECT * FROM notifications WHERE type = 'season_concluded'");
    expect(again.rows).toHaveLength(1);
  });

  it('says "Round N" rather than "null" for a round nobody has named yet', async () => {
    const host = await createAccount(`host-${Math.random()}@example.com`);
    const leagueId = await createLeague(host);
    await addMember(leagueId, host);
    await testDb.pool.query(
      `INSERT INTO rounds (league_id, round_number, theme, submission_deadline, guessing_deadline, created_at)
       VALUES ($1, 2, NULL, '2030-01-06T00:00:00Z', '2030-01-13T00:00:00Z', '2030-01-01T00:00:00Z')`,
      [leagueId],
    );

    await runNotificationSweep(buildDeps(), new Date('2030-01-05T00:00:00Z'));

    const notifs = await testDb.pool.query<{ body: string }>('SELECT body FROM notifications');
    expect(notifs.rows[0].body).toContain('"Round 2"');
  });

  it('leaves a round nobody submitted to out of the results announcements', async () => {
    const host = await createAccount(`host-${Math.random()}@example.com`);
    const leagueId = await createLeague(host);
    await addMember(leagueId, host);
    await createRound(
      leagueId,
      1,
      new Date('2000-01-01T00:00:00Z'),
      new Date('2000-01-01T00:00:00Z'),
      new Date('2000-01-02T00:00:00Z'),
    );

    await runNotificationSweep(buildDeps());

    expect((await testDb.pool.query("SELECT 1 FROM notifications WHERE type = 'results_ready'")).rowCount).toBe(0);
  });

  it('reminds about round 1 only, when a league has just scheduled its whole season', async () => {
    const { app } = buildApp(testDb.pool);
    const host = await signUp(app, `season-host-${Math.random()}@example.com`);
    const created = await request(app)
      .post('/leagues')
      .set('Authorization', `Bearer ${host.token}`)
      .send({
        name: 'Office League',
        seasonLength: 8,
        theme: 'One-hit wonders',
        submissionDeadline: '2030-01-10T00:00:00.000Z',
        guessingDeadline: '2030-01-17T00:00:00.000Z',
      });

    await runNotificationSweep(buildDeps(), new Date('2030-01-09T00:00:00Z'));

    const notifs = await testDb.pool.query<{ round_id: string; type: string }>(
      'SELECT round_id, type FROM notifications',
    );
    expect(notifs.rows).toEqual([{ round_id: created.body.round.id, type: 'submission_reminder' }]);
  });

  it('sends push to every registered device, split from the email channel', async () => {
    const host = await createAccount(`host-${Math.random()}@example.com`);
    const leagueId = await createLeague(host);
    await addMember(leagueId, host);
    await testDb.pool.query("INSERT INTO push_tokens (account_id, platform, token) VALUES ($1, 'expo', 'tok-1')", [
      host,
    ]);
    const roundId = await createRound(
      leagueId,
      1,
      new Date('2030-01-01T00:00:00Z'),
      new Date('2000-01-01T00:00:00Z'),
      new Date('2000-01-02T00:00:00Z'),
    );
    await submit(roundId, host);

    const deps = buildDeps();
    await runNotificationSweep(deps);

    const results = (sent: Array<{ payload: { title: string } }>) => sent.filter((s) => s.payload.title.includes('results'));
    expect(results(deps.pushChannel.sent)).toHaveLength(1);
    expect(results(deps.pushChannel.sent)[0]).toMatchObject({ tokens: [{ platform: 'expo', token: 'tok-1', badge: 0 }] }); // results are in: nothing left waiting on them
    expect(results(deps.emailChannel.sent)).toHaveLength(1);
  });

  describe('last call (#208)', () => {
    async function typesSent() {
      const res = await testDb.pool.query<{ account_id: string; type: string }>(
        'SELECT account_id, type FROM notifications ORDER BY created_at, type',
      );
      return res.rows;
    }

    it('sends a submission last call 3h out, not before, once, to non-submitters only', async () => {
      const host = await createAccount(`host-${Math.random()}@example.com`);
      const laggard = await createAccount(`laggard-${Math.random()}@example.com`);
      const leagueId = await createLeague(host);
      await addMember(leagueId, host);
      await addMember(leagueId, laggard);
      const roundId = await createRound(
        leagueId,
        1,
        new Date('2030-01-01T00:00:00Z'),
        new Date('2030-01-06T00:00:00Z'),
        new Date('2030-01-13T00:00:00Z'),
      );
      await submit(roundId, host);
      await testDb.pool.query('UPDATE rounds SET submission_reminder_sent_at = now() WHERE id = $1', [roundId]);

      const deps = buildDeps();
      await runNotificationSweep(deps, new Date('2030-01-05T20:59:00Z'));
      expect(await typesSent()).toEqual([]);

      await runNotificationSweep(deps, new Date('2030-01-05T21:00:00Z'));
      await runNotificationSweep(deps, new Date('2030-01-05T22:00:00Z'));
      expect(await typesSent()).toEqual([{ account_id: laggard, type: 'submission_last_call' }]);
      expect(deps.emailChannel.sent[0].payload.title).toBe('Last call: Round 1 submissions close in 3 hours');
      expect(deps.emailChannel.sent[0].payload.appLink).toBe(`https://app.test/round/${roundId}/submit`);
    });

    it('sends a guessing last call 3h out to members who have not guessed every track', async () => {
      const host = await createAccount(`host-${Math.random()}@example.com`);
      const laggard = await createAccount(`laggard-${Math.random()}@example.com`);
      const leagueId = await createLeague(host);
      await addMember(leagueId, host);
      await addMember(leagueId, laggard);
      const roundId = await createRound(
        leagueId,
        1,
        new Date('2030-01-01T00:00:00Z'),
        new Date('2000-01-01T00:00:00Z'),
        new Date('2030-01-11T00:00:00Z'),
      );
      const hostSub = await testDb.pool.query<{ id: string }>(
        `INSERT INTO submissions (round_id, account_id, service, external_id, title, artist)
         VALUES ($1, $2, 'youtube_music', 'x', 'Song', 'Artist') RETURNING id`,
        [roundId, host],
      );
      await testDb.pool.query(
        'INSERT INTO guesses (submission_id, guesser_account_id, guessed_account_id) VALUES ($1, $2, $3)',
        [hostSub.rows[0].id, host, laggard],
      );
      await testDb.pool.query(
        'UPDATE rounds SET guessing_reminder_sent_at = now(), guessing_notified_at = now() WHERE id = $1',
        [roundId],
      );

      const deps = buildDeps();
      await runNotificationSweep(deps, new Date('2030-01-10T20:59:00Z'));
      expect(await typesSent()).toEqual([]);

      await runNotificationSweep(deps, new Date('2030-01-10T21:00:00Z'));
      await runNotificationSweep(deps, new Date('2030-01-10T22:00:00Z'));
      expect(await typesSent()).toEqual([{ account_id: laggard, type: 'guessing_last_call' }]);
      expect(deps.emailChannel.sent[0].payload.title).toBe('Last call: Round 1 guessing closes in 3 hours');
      expect(deps.emailChannel.sent[0].payload.appLink).toBe(`https://app.test/round/${roundId}/guess`);
    });

    it('on a window under 15h, sends the last call and never the 20% reminder after it', async () => {
      const host = await createAccount(`host-${Math.random()}@example.com`);
      const leagueId = await createLeague(host);
      await addMember(leagueId, host);
      // 10h window: the 20% reminder would be due at 2h left, after the 3h last call.
      await createRound(
        leagueId,
        1,
        new Date('2030-01-01T00:00:00Z'),
        new Date('2030-01-01T10:00:00Z'),
        new Date('2030-01-08T00:00:00Z'),
      );

      const deps = buildDeps();
      await runNotificationSweep(deps, new Date('2030-01-01T07:00:00Z'));
      await runNotificationSweep(deps, new Date('2030-01-01T08:30:00Z'));
      expect(await typesSent()).toEqual([{ account_id: host, type: 'submission_last_call' }]);
    });

    it('fires again for the new deadline after a reschedule', async () => {
      const { app } = buildApp(testDb.pool);
      const host = await signUp(app, `resched-host-${Math.random()}@example.com`);
      const created = await request(app)
        .post('/leagues')
        .set('Authorization', `Bearer ${host.token}`)
        .send({
          name: 'L',
          seasonLength: 2,
          theme: 'T',
          submissionDeadline: '2030-01-10T00:00:00.000Z',
          guessingDeadline: '2030-01-17T00:00:00.000Z',
        });
      const lastCalls = async () =>
        (await testDb.pool.query("SELECT 1 FROM notifications WHERE type = 'submission_last_call'")).rowCount;

      await runNotificationSweep(buildDeps(), new Date('2030-01-09T21:00:00Z'));
      expect(await lastCalls()).toBe(1);

      await request(app)
        .patch(`/rounds/${created.body.round.id}`)
        .set('Authorization', `Bearer ${host.token}`)
        .send({ submissionDeadline: '2030-01-11T00:00:00.000Z' })
        .expect(200);
      await runNotificationSweep(buildDeps(), new Date('2030-01-10T21:00:00Z'));
      expect(await lastCalls()).toBe(2);
    });
  });

  describe('playlist build', () => {
    async function closedRound(service: string) {
      const host = await createAccount(`host-${Math.random()}@example.com`);
      const leagueId = await createLeague(host);
      await addMember(leagueId, host);
      const roundId = await createRound(
        leagueId,
        1,
        new Date('2030-01-01T00:00:00Z'),
        new Date('2000-01-01T00:00:00Z'),
        new Date('2031-01-01T00:00:00Z'),
      );
      await testDb.pool.query(
        `INSERT INTO submissions (round_id, account_id, service, external_id, title, artist)
         VALUES ($1, $2, $3, 'x', 'Song', 'Artist')`,
        [roundId, host, service],
      );
      return roundId;
    }

    function playlistDeps() {
      const youtubeMusicAdapter = new FakeMusicServiceAdapter();
      const deps = {
        ...buildDeps(),
        playlists: {
          youtubeMusicAdapter,
          bandcampAdapter: new FakeBandcampAdapter(),
          appleMusicAdapter: new AppleMusicAdapter(null),
        },
      };
      return { deps, youtubeMusicAdapter };
    }

    const exportRows = (roundId: string) =>
      testDb.pool.query<{ playlist_external_id: string | null }>(
        'SELECT playlist_external_id FROM round_exports WHERE round_id = $1',
        [roundId],
      );

    it('builds the playlist once after the submission deadline, while guessing is open', async () => {
      const roundId = await closedRound('youtube_music');
      const { deps } = playlistDeps();

      await runNotificationSweep(deps);
      await runNotificationSweep(deps);

      const rows = await exportRows(roundId);
      expect(rows.rows).toHaveLength(1);
      expect(rows.rows[0].playlist_external_id).toBeTruthy();
    });

    it('builds nothing for a bandcamp-only round', async () => {
      const roundId = await closedRound('bandcamp');
      const { deps } = playlistDeps();

      await runNotificationSweep(deps);

      expect((await exportRows(roundId)).rows).toHaveLength(0);
    });

    it('retries on the next sweep when a build fails', async () => {
      const roundId = await closedRound('youtube_music');
      const { deps, youtubeMusicAdapter } = playlistDeps();
      const isTrackId = youtubeMusicAdapter.isTrackId.bind(youtubeMusicAdapter);
      youtubeMusicAdapter.isTrackId = () => {
        throw new Error('boom');
      };
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});

      await runNotificationSweep(deps);
      expect((await exportRows(roundId)).rows).toHaveLength(0);

      youtubeMusicAdapter.isTrackId = isTrackId;
      await runNotificationSweep(deps);
      expect((await exportRows(roundId)).rows).toHaveLength(1);
      log.mockRestore();
    });

    describe('apple music ids (#244)', () => {
      class MatchingApple extends AppleMusicAdapter {
        async match(track: { title: string }) {
          return { externalId: `9${track.title.length}`, title: track.title, artist: 'A', service: this.service };
        }
      }
      const appleDeps = () => {
        const { deps } = playlistDeps();
        return { ...deps, playlists: { ...deps.playlists, appleMusicAdapter: new MatchingApple(null) } };
      };
      const appleRows = (roundId: string) =>
        testDb.pool.query<{ playlist_external_id: string }>(
          "SELECT playlist_external_id FROM round_exports WHERE round_id = $1 AND service = 'apple_music'",
          [roundId],
        );

      it('stores the matched ids once, beside the youtube music row', async () => {
        const roundId = await closedRound('youtube_music');
        const deps = appleDeps();

        await runNotificationSweep(deps);
        await runNotificationSweep(deps);

        expect((await appleRows(roundId)).rows).toEqual([{ playlist_external_id: '94' }]);
        expect((await exportRows(roundId)).rows).toHaveLength(2);
      });

      it('stores nothing when nothing matches, so the next sweep retries', async () => {
        const roundId = await closedRound('youtube_music');
        await testDb.pool.query("DELETE FROM track_matches WHERE service = 'apple_music'");

        await runNotificationSweep(playlistDeps().deps);

        expect((await appleRows(roundId)).rows).toHaveLength(0);
      });

      it('builds for a round whose youtube music row already exists', async () => {
        const roundId = await closedRound('youtube_music');
        await runNotificationSweep(playlistDeps().deps);
        await runNotificationSweep(appleDeps());

        expect((await appleRows(roundId)).rows).toHaveLength(1);
      });

      it('never puts the apple row in the guessing_open link', async () => {
        const roundId = await closedRound('apple_music');
        const deps = appleDeps();
        await testDb.pool.query("UPDATE submissions SET external_id = '123' WHERE round_id = $1", [roundId]);

        await runNotificationSweep(deps);

        expect((await appleRows(roundId)).rows).toHaveLength(1);
        const email = deps.emailChannel.sent.find((e) => e.payload.title.includes('guessing is open'));
        expect(email?.payload.link).toBeUndefined();
      });
    });

    describe('guessing_open notification', () => {
      const openRows = () => testDb.pool.query("SELECT account_id FROM notifications WHERE type = 'guessing_open'");
      const openEmails = (deps: ReturnType<typeof buildDeps>) =>
        deps.emailChannel.sent.filter((e) => e.payload.title.includes('guessing is open'));

      it('goes once to every member, with one app button and no playlist link in the email', async () => {
        const roundId = await closedRound('youtube_music');
        const other = await createAccount(`other-${Math.random()}@example.com`);
        const { rows } = await testDb.pool.query<{ league_id: string }>('SELECT league_id FROM rounds WHERE id = $1', [roundId]);
        await addMember(rows[0].league_id, other);
        const { deps } = playlistDeps();

        await runNotificationSweep(deps);
        await runNotificationSweep(deps);

        expect((await openRows()).rowCount).toBe(2);
        expect(openEmails(deps)).toHaveLength(2);
        expect(openEmails(deps)[0].payload.link).toBeUndefined();
        expect(openEmails(deps)[0].payload.data).toEqual({ roundId });
        expect(openEmails(deps)[0].payload.appLink).toBe(`https://app.test/round/${roundId}/guess`);
      });

      it('skips rounds with no submissions and respects the email setting', async () => {
        const host = await createAccount(`host-${Math.random()}@example.com`);
        const leagueId = await createLeague(host);
        await addMember(leagueId, host);
        const roundId = await createRound(leagueId, 1, new Date('2030-01-01T00:00:00Z'), new Date('2000-01-01T00:00:00Z'), new Date('2031-01-01T00:00:00Z'));
        const deps = buildDeps();
        await runNotificationSweep(deps);
        expect((await openRows()).rowCount).toBe(0);

        await submit(roundId, host);
        await testDb.pool.query('INSERT INTO notification_settings (account_id, email_enabled) VALUES ($1, false)', [host]);
        await runNotificationSweep(deps);
        expect((await openRows()).rowCount).toBe(1);
        expect(openEmails(deps)).toHaveLength(0);
      });
    });
  });
});
