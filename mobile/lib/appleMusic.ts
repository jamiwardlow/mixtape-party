import { Auth, AuthStatus } from '@wwdrew/expo-apple-music';
import { deviceStorage } from './storage';
import type { Api } from './client';

// Linking is device-only: the Music User Token lives in device storage and is never sent to the server (#242).
const TOKEN_KEY = 'apple_music_user_token';
const EXPIRED_KEY = 'apple_music_expired';

export type AppleMusicState = 'unlinked' | 'linked' | 'expired';

/**
 * Where Apple Music linking stands on this device. `verify` asks MusicKit whether the token still
 * works, and marks it expired if not. Reuse this and `markAppleMusicExpired` for #245's 401s.
 */
export async function appleMusicState({ verify = false } = {}): Promise<AppleMusicState> {
  const token = await deviceStorage.get(TOKEN_KEY);
  if (!token) return 'unlinked';
  if (await deviceStorage.get(EXPIRED_KEY)) return 'expired';
  if (verify) {
    try {
      await Auth.checkSubscription(token);
    } catch {
      await markAppleMusicExpired();
      return 'expired';
    }
  }
  return 'linked';
}

export const markAppleMusicExpired = () => deviceStorage.set(EXPIRED_KEY, '1');

export async function unlinkAppleMusic() {
  await deviceStorage.set(TOKEN_KEY, null);
  await deviceStorage.set(EXPIRED_KEY, null);
}

export type LinkResult = { ok: true; subscribed: boolean } | { ok: false; error: string };

/** Asks the player's permission through MusicKit; the developer token it needs comes from our server. */
export async function linkAppleMusic(api: Api): Promise<LinkResult> {
  const developer = await api<{ token: string }>('/apple-music/developer-token', { fallback: "Couldn't reach Apple Music. Try again." });
  if (!developer.ok) return { ok: false, error: developer.error };
  try {
    const { status, musicUserToken } = await Auth.authorize(developer.data.token);
    if (status !== AuthStatus.AUTHORIZED || !musicUserToken) return { ok: false, error: "Apple Music access wasn't allowed." };
    const { canPlayCatalogContent } = await Auth.checkSubscription(musicUserToken);
    await deviceStorage.set(TOKEN_KEY, musicUserToken);
    await deviceStorage.set(EXPIRED_KEY, null);
    return { ok: true, subscribed: canPlayCatalogContent };
  } catch {
    return { ok: false, error: "Couldn't link Apple Music. Try again." };
  }
}
