import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { OAUTH_STATE_TTL_MS, signYoutubeState, timingSafeStringEqual, verifyYoutubeState } from '../auth.js';
import { loadRound } from '../rounds.js';
import { gateError } from '../visibility.js';
import { requireAuth, type AccountsDeps, type AuthedRequest } from './accounts.js';
import { readCookie } from './googleAuth.js';

/** Writes the round's tracks into the consenting Google account's YouTube library; returns the playlist id. */
export type YoutubeCreatePlaylist = (code: string, playlist: { title: string; videoIds: string[] }) => Promise<string>;

export interface YoutubeExportConfig {
  clientId: string;
  /** Registered on the Google client; points at /auth/youtube/callback on this API. */
  redirectUri: string;
  /** Lower-cased emails who may see the button, or null for everyone. Until Google verifies the
   *  scope only 100 accounts can ever grant it, so the caller decides when null is safe. */
  allowedEmails: string[] | null;
  createPlaylist: YoutubeCreatePlaylist;
}

export interface YoutubeExportDeps extends AccountsDeps {
  appBaseUrl: string;
  youtubeExport?: YoutubeExportConfig;
}

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube';
const STATE_COOKIE = 'y_state';
export const YOUTUBE_NATIVE_RETURN_URL = 'mixtapeparty://youtube/complete';
// Default quota is 10,000 units/day and a round costs about 1,050 (#230), so 8 saves a day leaves
// headroom. Past it the button says so and the watch_videos link carries on.
export const YOUTUBE_DAILY_CAP = 8;

async function enabledFor(deps: YoutubeExportDeps, accountId: string): Promise<YoutubeExportConfig | null> {
  const config = deps.youtubeExport;
  if (!config) return null;
  if (!config.allowedEmails) return config;
  const { rows } = await deps.pool.query<{ email: string }>('SELECT email FROM accounts WHERE id = $1', [accountId]);
  return rows[0] && config.allowedEmails.includes(rows[0].email.toLowerCase()) ? config : null;
}

async function savedToday(deps: YoutubeExportDeps): Promise<number> {
  const { rows } = await deps.pool.query<{ n: string }>(
    "SELECT count(*) AS n FROM youtube_library_playlists WHERE created_at > now() - interval '1 day'",
  );
  return Number(rows[0].n);
}

export function createYoutubeExportRouter(deps: YoutubeExportDeps): Router {
  const router = Router();

  // The button's whole state: hidden unless enabled for this player.
  router.get('/rounds/:roundId/youtube', requireAuth(deps), async (req, res) => {
    const accountId = (req as unknown as AuthedRequest).accountId;
    const round = await loadRound(deps.pool, req.params.roundId);
    if (!round) {
      res.status(404).json({ error: 'round not found' });
      return;
    }
    const guardError = await gateError(deps.pool, accountId, round, 'guessing');
    if (guardError) {
      res.status(guardError.status).json({ error: guardError.error });
      return;
    }
    if (!(await enabledFor(deps, accountId))) {
      res.json({ enabled: false, playlistId: null, capped: false });
      return;
    }
    const saved = await deps.pool.query<{ playlist_id: string }>(
      'SELECT playlist_id FROM youtube_library_playlists WHERE round_id = $1 AND account_id = $2',
      [req.params.roundId, accountId],
    );
    res.json({ enabled: true, playlistId: saved.rows[0]?.playlist_id ?? null, capped: (await savedToday(deps)) >= YOUTUBE_DAILY_CAP });
  });

  // Authed by the bearer token, so it can't be a plain browser navigation: returns the URL to open.
  router.post('/rounds/:roundId/youtube/start', requireAuth(deps), async (req, res) => {
    const accountId = (req as unknown as AuthedRequest).accountId;
    const round = await loadRound(deps.pool, req.params.roundId);
    if (!round) {
      res.status(404).json({ error: 'round not found' });
      return;
    }
    const guardError = await gateError(deps.pool, accountId, round, 'guessing');
    if (guardError) {
      res.status(guardError.status).json({ error: guardError.error });
      return;
    }
    const config = await enabledFor(deps, accountId);
    if (!config) {
      res.status(404).json({ error: 'saving to youtube is not available' });
      return;
    }
    if ((await savedToday(deps)) >= YOUTUBE_DAILY_CAP) {
      res.status(429).json({ error: 'too many playlists saved to YouTube today' });
      return;
    }
    const native = (req.body as { native?: unknown } | undefined)?.native === true;
    const state = signYoutubeState(randomBytes(16).toString('base64url'), accountId, req.params.roundId, native, deps.sessionSecret);
    res.json({ url: `${new URL(config.redirectUri).origin}/auth/youtube/start?s=${encodeURIComponent(state)}` });
  });

  // Second hop: sets the cookie that binds the flow to this browser, then on to Google's consent screen.
  router.get('/auth/youtube/start', (req, res) => {
    const config = deps.youtubeExport;
    const state = typeof req.query.s === 'string' ? req.query.s : '';
    const verified = verifyYoutubeState(state, deps.sessionSecret);
    if (!config || !verified) {
      res.status(400).json({ error: 'invalid or expired link' });
      return;
    }
    res.cookie(STATE_COOKIE, verified.nonce, {
      httpOnly: true,
      secure: config.redirectUri.startsWith('https:'),
      sameSite: 'lax',
      maxAge: OAUTH_STATE_TTL_MS,
    });
    res.redirect(
      `${GOOGLE_AUTH_URL}?${new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        response_type: 'code',
        scope: YOUTUBE_SCOPE,
        // Incremental auth: sign-in never asks for this scope, so it stays a separate, optional grant.
        include_granted_scopes: 'true',
        state,
      })}`,
    );
  });

  router.get('/auth/youtube/callback', async (req, res) => {
    const config = deps.youtubeExport;
    const cookieNonce = readCookie(req.headers.cookie, STATE_COOKIE);
    res.clearCookie(STATE_COOKIE);
    const { code, state, error } = req.query;
    const verified = typeof state === 'string' ? verifyYoutubeState(state, deps.sessionSecret) : null;
    if (!config || !verified || !cookieNonce || !timingSafeStringEqual(verified.nonce, cookieNonce)) {
      res.status(400).json({ error: 'invalid state' });
      return;
    }

    const back = (result: string) =>
      res.redirect(
        verified.native
          ? `${YOUTUBE_NATIVE_RETURN_URL}#result=${result}`
          : `${deps.appBaseUrl}/round/${verified.roundId}/results?youtube=${result}`,
      );
    if (typeof code !== 'string') return back(error === 'access_denied' ? 'cancelled' : 'failed');

    // Re-checked here rather than trusted from the state: the window could have been open for ten minutes.
    const round = await loadRound(deps.pool, verified.roundId);
    if (!round || (await gateError(deps.pool, verified.accountId, round, 'guessing')) || !(await enabledFor(deps, verified.accountId))) {
      return back('failed');
    }
    if ((await savedToday(deps)) >= YOUTUBE_DAILY_CAP) return back('capped');

    // The ids the results screen's export already matched (#215): no search.list, so no extra quota.
    const matched = await deps.pool.query<{ playlist_external_id: string }>(
      "SELECT playlist_external_id FROM round_exports WHERE round_id = $1 AND service = 'youtube_music' AND playlist_external_id IS NOT NULL LIMIT 1",
      [verified.roundId],
    );
    const videoIds = matched.rows[0]?.playlist_external_id.split(',') ?? [];
    if (!videoIds.length) return back('failed');

    let playlistId: string;
    try {
      // The access token lives only inside this call: used once, never stored.
      playlistId = await config.createPlaylist(code, {
        title: `Mixtape Party: ${round.theme ?? `Round ${round.roundNumber}`}`.slice(0, 150),
        videoIds,
      });
    } catch (err) {
      console.error('youtube playlist save failed', err);
      return back('failed');
    }
    await deps.pool.query(
      `INSERT INTO youtube_library_playlists (round_id, account_id, playlist_id) VALUES ($1, $2, $3)
       ON CONFLICT (round_id, account_id) DO UPDATE SET playlist_id = EXCLUDED.playlist_id, created_at = now()`,
      [verified.roundId, verified.accountId, playlistId],
    );
    back('ok');
  });

  return router;
}

/**
 * The real thing: swap the code for an access token (no `access_type=offline`, so there is no
 * refresh token to keep), make a private playlist, add each video. A video YouTube refuses is
 * skipped; a playlist with nothing in it is an error.
 */
export function createYoutubePlaylistWriter(config: { clientId: string; clientSecret: string; redirectUri: string }): YoutubeCreatePlaylist {
  return async (code, { title, videoIds }) => {
    const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) throw new Error(`google token endpoint returned ${tokenRes.status}`);
    const { access_token: accessToken } = (await tokenRes.json()) as { access_token?: string };
    if (!accessToken) throw new Error('google token response had no access_token');

    const call = (path: string, body: unknown) =>
      fetch(`https://www.googleapis.com/youtube/v3/${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    const created = await call('playlists?part=snippet,status', {
      snippet: { title, description: 'Made with Mixtape Party' },
      status: { privacyStatus: 'private' },
    });
    if (!created.ok) throw new Error(`playlists.insert returned ${created.status}`);
    const { id: playlistId } = (await created.json()) as { id?: string };
    if (!playlistId) throw new Error('playlists.insert returned no id');

    let added = 0;
    // Sequential on purpose: playlistItems.insert on one playlist rejects concurrent writes.
    for (const videoId of videoIds) {
      const item = await call('playlistItems?part=snippet', {
        snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } },
      });
      if (item.ok) added++;
      else if (item.status === 403) throw new Error('youtube quota or permission refused playlistItems.insert');
    }
    if (!added) throw new Error('no video could be added');
    return playlistId;
  };
}
