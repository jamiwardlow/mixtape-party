import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { OAUTH_STATE_TTL_MS, signYoutubeState, timingSafeStringEqual, verifyYoutubeState } from '../auth.js';
import { loadRound } from '../rounds.js';
import { gateError } from '../visibility.js';
import { open, seal } from '../secretBox.js';
import { requireAuth, type AccountsDeps, type AuthedRequest } from './accounts.js';
import { readCookie } from './googleAuth.js';

/** What proves the player's consent: a fresh authorization code (one-shot save) or a linked account's refresh token. */
export type YoutubeGrant = { code: string } | { refreshToken: string };

/** Google says the linked account's grant is gone (revoked, or unused for six months). */
export class YoutubeGrantRevoked extends Error {}

/** The link worked but can't save playlists: the YouTube box was unticked on Google's consent screen
 *  (granular consent), the account has no YouTube channel, or YouTube refused it for another reason. */
export class YoutubeLinkUnusable extends Error {
  constructor(readonly reason: 'noscope' | 'nochannel' | 'refused') {
    super(`youtube link unusable: ${reason}`);
  }
}

/** Writes the round's tracks into the consenting Google account's YouTube library; returns the playlist id. */
export type YoutubeCreatePlaylist = (grant: YoutubeGrant, playlist: { title: string; videoIds: string[] }) => Promise<string>;

export interface YoutubeExportConfig {
  clientId: string;
  /** Registered on the Google client; points at /auth/youtube/callback on this API. */
  redirectUri: string;
  /** Lower-cased emails who may see the button, or null for everyone. Until Google verifies the
   *  scope only 100 accounts can ever grant it, so the caller decides when null is safe. */
  allowedEmails: string[] | null;
  createPlaylist: YoutubeCreatePlaylist;
  /** Swaps the code from a link flow (asked for offline access) for the refresh token to keep;
   *  throws YoutubeLinkUnusable when that token could never save a playlist. */
  exchangeCode: (code: string) => Promise<string>;
  /** Tells Google to drop the grant; best effort. */
  revoke: (refreshToken: string) => Promise<void>;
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

async function isLinked(deps: YoutubeExportDeps, accountId: string): Promise<boolean> {
  const { rowCount } = await deps.pool.query('SELECT 1 FROM youtube_links WHERE account_id = $1', [accountId]);
  return !!rowCount;
}

async function savedToday(deps: YoutubeExportDeps): Promise<number> {
  const { rows } = await deps.pool.query<{ n: string }>(
    "SELECT count(*) AS n FROM youtube_library_playlists WHERE created_at > now() - interval '1 day'",
  );
  return Number(rows[0].n);
}

type SaveResult = 'ok' | 'failed' | 'capped' | 'revoked' | YoutubeLinkUnusable['reason'];

/** Everything after consent, shared by the one-shot callback and the linked save: re-checks the gates, writes the playlist, remembers it. */
async function savePlaylist(deps: YoutubeExportDeps, config: YoutubeExportConfig, accountId: string, roundId: string, grant: YoutubeGrant): Promise<SaveResult> {
  // Re-checked here rather than trusted from the state: the window could have been open for ten minutes.
  const round = await loadRound(deps.pool, roundId);
  if (!round || (await gateError(deps.pool, accountId, round, 'guessing')) || !(await enabledFor(deps, accountId))) return 'failed';
  if ((await savedToday(deps)) >= YOUTUBE_DAILY_CAP) return 'capped';

  // The ids the results screen's export already matched (#215): no search.list, so no extra quota.
  const matched = await deps.pool.query<{ playlist_external_id: string }>(
    "SELECT playlist_external_id FROM round_exports WHERE round_id = $1 AND service = 'youtube_music' AND playlist_external_id IS NOT NULL LIMIT 1",
    [roundId],
  );
  const videoIds = matched.rows[0]?.playlist_external_id.split(',') ?? [];
  if (!videoIds.length) return 'failed';

  let playlistId: string;
  try {
    playlistId = await config.createPlaylist(grant, {
      title: (round.theme ?? `Round ${round.roundNumber}`).slice(0, 150),
      videoIds,
    });
  } catch (err) {
    if (err instanceof YoutubeGrantRevoked) return 'revoked';
    if (err instanceof YoutubeLinkUnusable) return err.reason;
    console.error('youtube playlist save failed', err);
    return 'failed';
  }
  await deps.pool.query(
    `INSERT INTO youtube_library_playlists (round_id, account_id, playlist_id) VALUES ($1, $2, $3)
     ON CONFLICT (round_id, account_id) DO UPDATE SET playlist_id = EXCLUDED.playlist_id, created_at = now()`,
    [roundId, accountId, playlistId],
  );
  return 'ok';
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
      res.json({ enabled: false, linked: false, playlistId: null, capped: false });
      return;
    }
    const saved = await deps.pool.query<{ playlist_id: string }>(
      'SELECT playlist_id FROM youtube_library_playlists WHERE round_id = $1 AND account_id = $2',
      [req.params.roundId, accountId],
    );
    res.json({ enabled: true, linked: await isLinked(deps, accountId), playlistId: saved.rows[0]?.playlist_id ?? null, capped: (await savedToday(deps)) >= YOUTUBE_DAILY_CAP });
  });

  // The standing link (#232): whether this player may link, and whether they have.
  router.get('/youtube/link', requireAuth(deps), async (req, res) => {
    const accountId = (req as unknown as AuthedRequest).accountId;
    const enabled = !!(await enabledFor(deps, accountId));
    res.json({ enabled, linked: enabled && (await isLinked(deps, accountId)) });
  });

  router.post('/youtube/link/start', requireAuth(deps), async (req, res) => {
    const accountId = (req as unknown as AuthedRequest).accountId;
    const config = await enabledFor(deps, accountId);
    if (!config) {
      res.status(404).json({ error: 'linking youtube is not available' });
      return;
    }
    const native = (req.body as { native?: unknown } | undefined)?.native === true;
    const state = signYoutubeState(randomBytes(16).toString('base64url'), accountId, null, native, deps.sessionSecret);
    res.json({ url: `${new URL(config.redirectUri).origin}/auth/youtube/start?s=${encodeURIComponent(state)}` });
  });

  router.delete('/youtube/link', requireAuth(deps), async (req, res) => {
    const accountId = (req as unknown as AuthedRequest).accountId;
    const { rows } = await deps.pool.query<{ refresh_token_sealed: string }>('DELETE FROM youtube_links WHERE account_id = $1 RETURNING refresh_token_sealed', [accountId]);
    const token = rows[0] && open(rows[0].refresh_token_sealed, deps.sessionSecret);
    if (token) await deps.youtubeExport?.revoke(token).catch((err) => console.error('youtube revoke failed', err));
    res.status(204).end();
  });

  // Save with the standing link: no consent screen, so no redirect.
  router.post('/rounds/:roundId/youtube/save', requireAuth(deps), async (req, res) => {
    const accountId = (req as unknown as AuthedRequest).accountId;
    const config = await enabledFor(deps, accountId);
    const link = await deps.pool.query<{ refresh_token_sealed: string }>('SELECT refresh_token_sealed FROM youtube_links WHERE account_id = $1', [accountId]);
    const refreshToken = link.rows[0] && open(link.rows[0].refresh_token_sealed, deps.sessionSecret);
    if (!config || !refreshToken) {
      if (link.rows[0]) await deps.pool.query('DELETE FROM youtube_links WHERE account_id = $1', [accountId]);
      res.status(config ? 409 : 404).json({ error: config ? 'link YouTube again' : 'saving to youtube is not available' });
      return;
    }
    const result = await savePlaylist(deps, config, accountId, req.params.roundId, { refreshToken });
    if (result === 'revoked') {
      await deps.pool.query('DELETE FROM youtube_links WHERE account_id = $1', [accountId]);
      res.status(409).json({ error: 'link YouTube again' });
    } else if (result === 'noscope' || result === 'nochannel' || result === 'refused') {
      // Same verdict the link check gives (links made before it existed get here): drop it, and the error is the reason code.
      await deps.pool.query('DELETE FROM youtube_links WHERE account_id = $1', [accountId]);
      res.status(409).json({ error: result });
    } else if (result === 'capped') res.status(429).json({ error: 'too many playlists saved to YouTube today' });
    else if (result === 'failed') res.status(502).json({ error: 'could not save the playlist to YouTube' });
    else res.json({ ok: true });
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
        // Linking keeps a refresh token, which Google only issues for offline access, and only on consent.
        ...(verified.roundId === null ? { access_type: 'offline', prompt: 'consent' } : {}),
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
          : verified.roundId
            ? `${deps.appBaseUrl}/round/${verified.roundId}/results?youtube=${result}`
            : `${deps.appBaseUrl}/account?youtubeLink=${result}`,
      );
    if (typeof code !== 'string') return back(error === 'access_denied' ? 'cancelled' : 'failed');

    if (verified.roundId === null) {
      if (!(await enabledFor(deps, verified.accountId))) return back('failed');
      try {
        const refreshToken = await config.exchangeCode(code);
        await deps.pool.query(
          `INSERT INTO youtube_links (account_id, refresh_token_sealed) VALUES ($1, $2)
           ON CONFLICT (account_id) DO UPDATE SET refresh_token_sealed = EXCLUDED.refresh_token_sealed, created_at = now()`,
          [verified.accountId, seal(refreshToken, deps.sessionSecret)],
        );
        return back('ok');
      } catch (err) {
        // Nothing stored: the player sees why and can fix it (tick the box, make a channel) and link again.
        if (err instanceof YoutubeLinkUnusable) return back(err.reason);
        console.error('youtube link failed', err);
        return back('failed');
      }
    }

    // The access token lives only inside createPlaylist: used once, never stored.
    back(await savePlaylist(deps, config, verified.accountId, verified.roundId, { code }).then((r) => (r === 'revoked' ? 'failed' : r)));
  });

  return router;
}

/**
 * The real thing: swap the code for an access token (no `access_type=offline`, so there is no
 * refresh token to keep), make a private playlist, add each video. A video YouTube refuses is
 * skipped; a playlist with nothing in it is an error.
 */
export function createYoutubeGoogle(config: { clientId: string; clientSecret: string; redirectUri: string }): Pick<YoutubeExportConfig, 'createPlaylist' | 'exchangeCode' | 'revoke'> {
  const token = async (params: Record<string, string>) => {
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...params, client_id: config.clientId, client_secret: config.clientSecret }),
    });
    if (!res.ok) {
      const { error } = (await res.json().catch(() => ({}))) as { error?: string };
      if (error === 'invalid_grant' && params.grant_type === 'refresh_token') throw new YoutubeGrantRevoked();
      throw new Error(`google token endpoint returned ${res.status}`);
    }
    return (await res.json()) as { access_token?: string; refresh_token?: string; scope?: string };
  };

  const createPlaylist: YoutubeCreatePlaylist = async (grant, { title, videoIds }) => {
    const { access_token: accessToken } = await token(
      'code' in grant
        ? { code: grant.code, redirect_uri: config.redirectUri, grant_type: 'authorization_code' }
        : { refresh_token: grant.refreshToken, grant_type: 'refresh_token' },
    );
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
    if (!created.ok) {
      const text = (await created.text().catch(() => '')).slice(0, 500);
      const reason = refusalReason(created.status, text);
      if (reason) {
        console.error('youtube playlists.insert refused', created.status, text);
        throw new YoutubeLinkUnusable(reason);
      }
      throw new Error(`playlists.insert returned ${created.status}: ${text}`);
    }
    const { id: playlistId } = (await created.json()) as { id?: string };
    if (!playlistId) throw new Error('playlists.insert returned no id');

    let added = 0;
    // Sequential on purpose: playlistItems.insert on one playlist rejects concurrent writes.
    for (const videoId of videoIds) {
      let item: Response;
      // 409/5xx are transient write conflicts (the playlist was just created); retry before giving up on a video.
      for (let attempt = 0; ; attempt++) {
        item = await call('playlistItems?part=snippet', {
          snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } },
        });
        if (item.ok || attempt >= 3 || !(item.status === 409 || item.status >= 500)) break;
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }
      if (item.ok) added++;
      else {
        console.error('youtube playlistItems.insert failed', videoId, item.status, await item.text().catch(() => ''));
        if (item.status === 403) throw new Error('youtube quota or permission refused playlistItems.insert');
      }
    }
    if (!added) throw new Error('no video could be added');
    return playlistId;
  };

  return {
    createPlaylist,
    exchangeCode: async (code) => {
      const { refresh_token, access_token, scope } = await token({ code, redirect_uri: config.redirectUri, grant_type: 'authorization_code' });
      if (!refresh_token) throw new Error('google token response had no refresh_token');
      // include_granted_scopes means Google returns a code even when only the sign-in scopes survived.
      if (!scope?.split(' ').includes(YOUTUBE_SCOPE)) throw new YoutubeLinkUnusable('noscope');
      if (access_token) await checkChannel(access_token);
      return refresh_token;
    },
    revoke: async (refreshToken) => {
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: refreshToken }),
      });
    },
  };
}

/**
 * One quota unit to learn now what playlists.insert would say later. Blocks only on a definite
 * answer about the account; YouTube being down or out of quota lets the link through.
 */
async function checkChannel(accessToken: string): Promise<void> {
  const res = await fetch('https://www.googleapis.com/youtube/v3/channels?part=id&mine=true', {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  const text = await res.text().catch(() => '');
  if (res.ok) {
    if (!(parse(text) as { items?: unknown[] }).items?.length) throw new YoutubeLinkUnusable('nochannel');
    return;
  }
  // Logged whole so unfamiliar refusals (Workspace with YouTube off, supervised accounts, ...) can be named later.
  console.error('youtube channels.list refused at link', res.status, text.slice(0, 500));
  const reason = refusalReason(res.status, text);
  if (reason) throw new YoutubeLinkUnusable(reason);
}

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
};

/** What a YouTube Data API refusal says about the account, shared by the link check and the save so
 *  both tell the player the same thing; null when it's YouTube's problem (quota, outage) or unknown. */
function refusalReason(status: number, text: string): YoutubeLinkUnusable['reason'] | null {
  const reason = (parse(text) as { error?: { errors?: { reason?: string }[] } }).error?.errors?.[0]?.reason;
  if (reason === 'youtubeSignupRequired') return 'nochannel';
  if (reason === 'insufficientPermissions') return 'noscope';
  if (status >= 500 || reason === 'quotaExceeded' || reason === 'rateLimitExceeded') return null;
  return status === 401 || status === 403 ? 'refused' : null;
}
