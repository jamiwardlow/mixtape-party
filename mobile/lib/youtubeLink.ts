import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';
import type { Api } from './client';

// Must match the API's YOUTUBE_NATIVE_RETURN_URL.
const NATIVE_RETURN_URL = 'mixtapeparty://youtube/complete';

export type YoutubeLinkStatus = { enabled: boolean; linked: boolean };

const MESSAGES: Record<string, string> = {
  cancelled: 'You didn’t give YouTube access.',
  failed: 'Couldn’t link YouTube. Try again.',
  noscope: 'Google didn’t give us YouTube access. Link again and tick the YouTube box.',
  nochannel: 'Your Google account has no YouTube channel, so there’s nowhere to save playlists. Create one on YouTube, then link again.',
  refused: 'YouTube won’t let this account save playlists. Try a different Google account.',
};

/** The error to show for a `result` the API handed back, or null for success or unknown. */
export const youtubeLinkMessage = (result: string | null | undefined) => (result ? (MESSAGES[result] ?? null) : null);

export async function youtubeLinkStatus(api: Api): Promise<YoutubeLinkStatus> {
  const res = await api<YoutubeLinkStatus>('/youtube/link');
  return res.ok ? res.data : { enabled: false, linked: false };
}

export const unlinkYoutube = (api: Api) => api('/youtube/link', { method: 'DELETE' });

export type LinkYoutubeResult = { ok: true } | { ok: false; error: string };

/**
 * Sends the player through Google's consent. On web this leaves the page (the redirect lands on
 * My Account with `?youtubeLink=`), so the promise never settles in practice; on native it resolves
 * when the auth session returns.
 */
export async function linkYoutube(api: Api): Promise<LinkYoutubeResult> {
  const native = Platform.OS !== 'web';
  const res = await api<{ url: string }>('/youtube/link/start', { method: 'POST', body: { native } });
  if (!res.ok) return { ok: false, error: res.error };
  if (!native) {
    window.location.href = res.data.url;
    return new Promise<LinkYoutubeResult>(() => {});
  }
  try {
    const result = await WebBrowser.openAuthSessionAsync(res.data.url, NATIVE_RETURN_URL);
    if (result.type !== 'success') return { ok: false, error: MESSAGES.cancelled };
    const outcome = new URLSearchParams(result.url.split('#')[1] ?? '').get('result');
    return outcome === 'ok' ? { ok: true } : { ok: false, error: youtubeLinkMessage(outcome) ?? MESSAGES.failed };
  } catch {
    return { ok: false, error: MESSAGES.failed };
  }
}
