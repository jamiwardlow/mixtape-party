import { Platform } from 'react-native';
import { Auth, AuthStatus } from '@wwdrew/expo-apple-music';

// Native half of Apple Music linking. The web half is appleMusicAuth.web.ts (MusicKit JS); Metro
// picks it on web, so nothing outside these two files branches on platform (#243).

// Android is degraded (needs the Apple Music app) and isn't offered; see docs/research on #202.
export const appleMusicSupported = Platform.OS === 'ios';

/** Web-only warm-up (see appleMusicAuth.web.ts); nothing to do natively. */
export async function prepareAppleMusic(_developerToken: string): Promise<void> {}

/** Web-only: forget MusicKit's cached token before a relink. */
export async function resetAppleMusicAuth(): Promise<void> {}

/** Asks the player's permission; resolves the Music User Token, or null when they decline. */
export async function authorizeAppleMusic(developerToken: string): Promise<string | null> {
  const { status, musicUserToken } = await Auth.authorize(developerToken);
  return status === AuthStatus.AUTHORIZED && musicUserToken ? musicUserToken : null;
}

/** Whether the account can play catalog content. Throws when the token no longer works. */
export async function appleMusicSubscribed(userToken: string, _developerToken: string): Promise<boolean> {
  return (await Auth.checkSubscription(userToken)).canPlayCatalogContent;
}
