import { appleMusicSubscribed, authorizeAppleMusic, prepareAppleMusic, resetAppleMusicAuth } from './appleMusicAuth';
import { deviceStorage } from './storage';
import type { Api } from './client';

// Linking is device-only: the Music User Token lives in device storage and is never sent to the server (#242).
const TOKEN_KEY = 'apple_music_user_token';
const EXPIRED_KEY = 'apple_music_expired';

export type AppleMusicState = 'unlinked' | 'linked' | 'expired';

const DEVELOPER_TOKEN_FALLBACK = "Couldn't reach Apple Music. Try again.";

/**
 * Where Apple Music linking stands on this device. Pass `verify: api` to ask Apple whether the
 * token still works (it needs a developer token from our server), marking it expired if not.
 * Reuse this and `markAppleMusicExpired` for #245's 401s.
 */
export async function appleMusicState({ verify }: { verify?: Api } = {}): Promise<AppleMusicState> {
  const token = await deviceStorage.get(TOKEN_KEY);
  if (!token) return 'unlinked';
  if (await deviceStorage.get(EXPIRED_KEY)) return 'expired';
  if (verify) {
    try {
      const developer = await developerToken(verify);
      if (developer.ok) await appleMusicSubscribed(token, developer.data.token);
      // Can't reach our server: don't call a working link expired.
    } catch (err) {
      // A web check that failed without Apple saying 401/403 (offline, 5xx, CORS) proves nothing.
      const status = (err as { status?: number }).status;
      if (status !== undefined && status !== 401 && status !== 403) return 'linked';
      await markAppleMusicExpired();
      return 'expired';
    }
  }
  return 'linked';
}

export const markAppleMusicExpired = () => deviceStorage.set(EXPIRED_KEY, '1');

export async function unlinkAppleMusic() {
  cachedDeveloperToken = null;
  await deviceStorage.set(TOKEN_KEY, null);
  await deviceStorage.set(EXPIRED_KEY, null);
  await resetAppleMusicAuth().catch(() => {});
}

export type LinkResult = { ok: true; subscribed: boolean } | { ok: false; error: string };

export const appleMusicUserToken = () => deviceStorage.get(TOKEN_KEY);

export const developerToken = (api: Api) => api<{ token: string }>('/apple-music/developer-token', { fallback: DEVELOPER_TOKEN_FALLBACK });

// The developer token is a long-lived JWT; keeping it lets a web click call authorize() with no await first.
let cachedDeveloperToken: string | null = null;

/** Call on mount of the link UI: fetches the developer token and readies MusicKit so a later press keeps its user gesture. */
export async function warmAppleMusic(api: Api) {
  const developer = await developerToken(api);
  if (!developer.ok) return;
  cachedDeveloperToken = developer.data.token;
  await prepareAppleMusic(cachedDeveloperToken).catch(() => {});
  // Not trusted as linked, so MusicKit's own cached token is stale: clear it now, while no click is waiting.
  if ((await appleMusicState()) !== 'linked') await resetAppleMusicAuth().catch(() => {});
}

/** Asks the player's permission through MusicKit; the developer token it needs comes from our server. */
export async function linkAppleMusic(api: Api): Promise<LinkResult> {
  let token = cachedDeveloperToken;
  if (!token) {
    const developer = await developerToken(api);
    if (!developer.ok) return { ok: false, error: developer.error };
    token = cachedDeveloperToken = developer.data.token;
  }
  try {
    const musicUserToken = await authorizeAppleMusic(token);
    if (!musicUserToken) return { ok: false, error: "Apple Music access wasn't allowed." };
    // The token is fresh, so a failed check (Apple answers non-subscribers 403/401) is "not subscribed", not a failed link.
    const subscribed = await appleMusicSubscribed(musicUserToken, token).catch(() => false);
    await deviceStorage.set(TOKEN_KEY, musicUserToken);
    await deviceStorage.set(EXPIRED_KEY, null);
    return { ok: true, subscribed };
  } catch (err) {
    console.warn('Apple Music link failed', err);
    cachedDeveloperToken = null; // may be the stale one
    // ponytail: shows the raw reason so a failure is diagnosable from a screenshot; drop once linking is stable.
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Couldn't link Apple Music (${reason.slice(0, 120)}). Try again.` };
  }
}
