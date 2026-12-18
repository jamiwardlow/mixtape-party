import request from 'supertest';
import type { Express } from 'express';
import type { Pool } from 'pg';
import { createApp } from '../app.js';
import { AppleMusicAdapter } from '../adapters/appleMusicAdapter.js';
import { FakeBandcampAdapter, FakeMusicServiceAdapter } from '../adapters/fakeAdapter.js';
import { FakeEmailChannel, FakePushChannel } from '../notifications/fakeChannels.js';
import type { GoogleProfile } from '../routes/googleAuth.js';
import { YoutubeGrantRevoked, YoutubeLinkUnusable, type YoutubeGrant } from '../routes/youtubeExport.js';

/** In-memory stand-in for Google's token endpoint: hand it a code, get back the profile it maps to. */
export class FakeGoogleTokenExchange {
  private readonly profiles = new Map<string, GoogleProfile>();

  /** Registers an authorization code. Verified and nameless unless the test says otherwise. */
  issue(code: string, profile: Pick<GoogleProfile, 'sub' | 'email'> & Partial<GoogleProfile>): void {
    this.profiles.set(code, { emailVerified: true, name: null, ...profile });
  }

  exchange = async (code: string): Promise<GoogleProfile> => {
    const profile = this.profiles.get(code);
    if (!profile) throw new Error(`no fake google profile registered for code ${code}`);
    return profile;
  };
}

export const FakeAppleTokenExchange = FakeGoogleTokenExchange;

export function buildApp(
  pool: Pool,
  {
    googleConfigured = true,
    appBaseUrl = 'https://app.test',
    sweepSecret = 'test-sweep-secret',
    youtubeAllowedEmails,
  }: { googleConfigured?: boolean; appBaseUrl?: string; sweepSecret?: string | null; youtubeAllowedEmails?: string[] | null } = {},
) {
  const youtubeMusicAdapter = new FakeMusicServiceAdapter();
  const bandcampAdapter = new FakeBandcampAdapter();
  const appleMusicAdapter = new AppleMusicAdapter(null);
  const pushChannel = new FakePushChannel();
  const emailChannel = new FakeEmailChannel();
  const googleTokenExchange = new FakeGoogleTokenExchange();
  const appleTokenExchange = new FakeAppleTokenExchange();
  // Off unless a test opts in with youtubeAllowedEmails (null = everyone).
  const youtubeCreated: { code?: string; refreshToken?: string; title: string; videoIds: string[] }[] = [];
  const youtubeLink = { exchanged: [] as string[], revoked: [] as string[], revokeGrants: false, unusable: null as YoutubeLinkUnusable['reason'] | null };
  const youtubeExport =
    youtubeAllowedEmails === undefined
      ? undefined
      : {
          clientId: 'test-google-client-id',
          redirectUri: 'https://api.test/auth/youtube/callback',
          allowedEmails: youtubeAllowedEmails,
          createPlaylist: async (grant: YoutubeGrant, playlist: { title: string; videoIds: string[] }) => {
            if ('refreshToken' in grant && youtubeLink.revokeGrants) throw new YoutubeGrantRevoked();
            if (youtubeLink.unusable) throw new YoutubeLinkUnusable(youtubeLink.unusable);
            youtubeCreated.push({ ...grant, ...playlist });
            return 'PLfake';
          },
          exchangeCode: async (code: string) => {
            youtubeLink.exchanged.push(code);
            // A code named after a reason stands in for Google saying the link can't save playlists.
            if (code === 'noscope' || code === 'nochannel' || code === 'refused') throw new YoutubeLinkUnusable(code);
            return `refresh-for-${code}`;
          },
          revoke: async (token: string) => {
            youtubeLink.revoked.push(token);
          },
        };
  const app = createApp({
    youtubeExport,
    pool,
    sessionSecret: 'test-secret',
    appBaseUrl,
    // Left genuinely undefined when opted out, matching an unset env var rather than a blank one.
    googleClientId: googleConfigured ? 'test-google-client-id' : undefined,
    googleRedirectUri: googleConfigured ? 'https://api.test/auth/google/callback' : undefined,
    googleTokenExchange: googleTokenExchange.exchange,
    appleClientId: googleConfigured ? 'test.apple.client' : undefined,
    appleRedirectUri: googleConfigured ? 'https://api.test/auth/apple/callback' : undefined,
    appleTokenExchange: appleTokenExchange.exchange,
    // Stands in for the signature check; the real one is covered in appleAuth.test.ts. The "token" is just a registered code.
    appleIdentityVerifier: appleTokenExchange.exchange,
    youtubeMusicAdapter,
    bandcampAdapter,
    appleMusicAdapter,
    pushChannel,
    emailChannel,
    reportEmail: 'owner@app.test',
    sweepSecret: sweepSecret ?? undefined,
  });
  return { app, youtubeMusicAdapter, bandcampAdapter, pushChannel, emailChannel, googleTokenExchange, appleTokenExchange, youtubeCreated, youtubeLink };
}

export async function signUp(app: Express, email: string) {
  const res = await request(app).post('/accounts').send({ email, password: 'password123' });
  // A failed sign-up would otherwise surface as an unrelated 401 when the test uses its undefined token.
  if (res.status !== 201) throw new Error(`signUp(${email}) got ${res.status}: ${JSON.stringify(res.body)}`);
  return { accountId: res.body.accountId as string, token: res.body.token as string };
}

export const round1 = {
  theme: 'One-hit wonders',
  submissionDeadline: '2030-01-10T00:00:00.000Z',
  guessingDeadline: '2030-01-17T00:00:00.000Z',
};

/** One player's track for a round. The externalId is round-scoped so a season stays distinct. */
export function submitTrack(app: Express, roundId: string, member: { accountId: string; token: string }) {
  return request(app)
    .post(`/rounds/${roundId}/submissions`)
    .set('Authorization', `Bearer ${member.token}`)
    .send({
      externalId: `track-${roundId}-${member.accountId}`,
      title: `Song by ${member.accountId}`,
      artist: 'Artist',
      service: 'youtube_music',
    });
}

export function guess(app: Express, roundId: string, submissionId: string, token: string, guessedAccountId: string) {
  return request(app)
    .post(`/rounds/${roundId}/submissions/${submissionId}/guesses`)
    .set('Authorization', `Bearer ${token}`)
    .send({ guessedAccountId });
}

export async function createLeagueWithPlayers(
  app: Express,
  playerCount: number,
  overrides: Partial<typeof round1 & { seasonLength: number }> = {},
) {
  const host = await signUp(app, `host-${Date.now()}-${Math.random()}@example.com`);
  const created = await request(app)
    .post('/leagues')
    .set('Authorization', `Bearer ${host.token}`)
    .send({ name: 'Office League', seasonLength: 8, ...round1, ...overrides });
  const roundId = created.body.round.id as string;
  const inviteCode = created.body.inviteCode as string;

  const members = [host];
  for (let i = 1; i < playerCount; i++) {
    const player = await signUp(app, `player-${i}-${Date.now()}-${Math.random()}@example.com`);
    await request(app).post(`/leagues/invite/${inviteCode}/join`).set('Authorization', `Bearer ${player.token}`);
    members.push(player);
  }

  const submissions: Array<{ accountId: string; submissionId: string }> = [];
  for (const member of members) {
    const res = await submitTrack(app, roundId, member);
    submissions.push({ accountId: member.accountId, submissionId: res.body.submissionId });
  }

  return { roundId, inviteCode, leagueId: created.body.leagueId as string, members, submissions };
}

export async function closeSubmissionWindow(pool: Pool, roundId: string) {
  await pool.query("UPDATE rounds SET submission_deadline = '2000-01-01T00:00:00Z' WHERE id = $1", [roundId]);
}

export async function closeGuessingWindow(pool: Pool, roundId: string) {
  await pool.query("UPDATE rounds SET guessing_deadline = '2000-01-01T00:00:00Z' WHERE id = $1", [roundId]);
}

/** Every round of a season already reminded, so a test can watch a moved window clear its flag. */
export async function markRemindersSent(pool: Pool, leagueId: string) {
  await pool.query(
    `UPDATE rounds SET submission_reminder_sent_at = now(), guessing_reminder_sent_at = now(),
                       submission_last_call_sent_at = now(), guessing_last_call_sent_at = now()
     WHERE league_id = $1`,
    [leagueId],
  );
}

function tokenFrom(body: string, pattern: RegExp): string {
  const match = pattern.exec(body);
  if (!match) throw new Error(`no token matching ${pattern} in emailed body: ${body}`);
  return match[1];
}

/** Reset links carry the token as a query param... */
export const resetTokenFrom = (body: string) => tokenFrom(body, /\?token=([A-Za-z0-9_-]+)/);
/** ...and sign-in links as a fragment, never a query param — see #49. Kept strict so a link that
 *  switched form fails the test rather than quietly passing. */
export const signInTokenFrom = (body: string) => tokenFrom(body, /#t=([A-Za-z0-9_-]+)/);
