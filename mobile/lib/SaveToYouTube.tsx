import { useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useRef, useState } from 'react';
import { Linking, Platform, View } from 'react-native';
import { useApi } from './client';
import { ErrorNote, JCard, Label, TapeButton } from './ui';

// Must match the API's YOUTUBE_NATIVE_RETURN_URL.
const NATIVE_RETURN_URL = 'mixtapeparty://youtube/complete';

const MESSAGES: Record<string, string> = {
  cancelled: 'You didn’t give YouTube access, so nothing was saved.',
  capped: 'Too many playlists were saved to YouTube today. Try again tomorrow, or use the YouTube link above.',
  failed: 'Couldn’t save the playlist to YouTube. Try again.',
  // Same reasons the link check refuses with (youtubeLink.ts); tapping save again goes through Google's consent.
  noscope: 'Google didn’t give us YouTube access. Tap save and tick the YouTube box.',
  nochannel: 'Your Google account has no YouTube channel, so there’s nowhere to save playlists. Create one on YouTube, then try again.',
  refused: 'YouTube won’t let this account save playlists. Try a different Google account.',
};

/** The error to show for a `result` the API handed back, or null when it was a success or unknown. */
export function youtubeResultMessage(result: string | null | undefined): string | null {
  return result ? (MESSAGES[result] ?? null) : null;
}

type YoutubeState = { enabled: boolean; linked?: boolean; playlistId: string | null; capped: boolean };

export const youtubePlaylistUrl = (id: string) => `https://music.youtube.com/playlist?list=${encodeURIComponent(id)}`;

/**
 * "Save to my YouTube" (#232): an opt-in Google link (or one-shot grant) that writes a private playlist into the
 * player's own library. Renders nothing unless the API says this player may use it.
 */
export function SaveToYouTube({ roundId, onShown, linkedOnly }: { roundId: string; onShown?: (shown: boolean) => void; linkedOnly?: boolean }) {
  const api = useApi();
  const { youtube } = useLocalSearchParams<{ youtube?: string }>();
  const [state, setState] = useState<YoutubeState | null>(null);
  const [error, setError] = useState<string | null>(youtubeResultMessage(youtube));
  const busy = useRef(false);

  useEffect(() => {
    void api<YoutubeState>(`/rounds/${roundId}/youtube`).then((res) => {
      if (res.ok) setState(res.data);
    });
    // After the web redirect back, `youtube` changes and the saved playlist should show.
  }, [api, roundId, youtube]);

  // linkedOnly: an unlinked player gets nothing here, so the parent's generic playlist link stands in.
  const shown = !!state?.enabled && !(state.capped && !state.playlistId) && !(linkedOnly && !state.linked);
  // After a failed save the parent's generic playlist link comes back (the button and error stay for a retry).
  const replacesLink = shown && !error;
  useEffect(() => onShown?.(replacesLink), [replacesLink, onShown]);
  if (!state || !shown) return null;
  // With onShown the parent has swapped its own link for these: plain buttons, no card.
  const variant = onShown ? undefined : 'secondary';

  async function save() {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    if (state?.linked) {
      const saved = await api(`/rounds/${roundId}/youtube/save`, { method: 'POST' });
      busy.current = false;
      if (saved.ok) {
        const again = await api<YoutubeState>(`/rounds/${roundId}/youtube`);
        if (again.ok) setState(again.data);
        return;
      }
      if (saved.status === 409) setState({ ...state, linked: false }); // Google dropped the grant: fall back to consent
      setError(saved.status === 429 ? MESSAGES.capped : saved.status === 409 ? (youtubeResultMessage(saved.error) ?? 'YouTube needs linking again. Tap save to reconnect.') : saved.error);
      return;
    }
    const native = Platform.OS !== 'web';
    const res = await api<{ url: string }>(`/rounds/${roundId}/youtube/start`, { method: 'POST', body: { native } });
    if (!res.ok) {
      busy.current = false;
      setError(res.status === 429 ? MESSAGES.capped : res.error);
      return;
    }
    if (!native) {
      window.location.href = res.data.url; // leaves the page; the redirect lands back on this screen
      return;
    }
    try {
      const result = await WebBrowser.openAuthSessionAsync(res.data.url, NATIVE_RETURN_URL);
      if (result.type === 'success') {
        const outcome = new URLSearchParams(result.url.split('#')[1] ?? '').get('result');
        setError(youtubeResultMessage(outcome));
        if (outcome === 'ok') {
          const again = await api<YoutubeState>(`/rounds/${roundId}/youtube`);
          if (again.ok) setState(again.data);
        }
      }
    } catch {
      setError(MESSAGES.failed);
    } finally {
      busy.current = false;
    }
  }

  const body = (
      <View style={{ gap: 8 }}>
        {state.playlistId ? (
          <TapeButton title="Open in YouTube Music" onPress={() => Linking.openURL(youtubePlaylistUrl(state.playlistId!))} variant={variant} />
        ) : null}
        {!state.playlistId && !state.capped ? <TapeButton title="Save to my YouTube" onPress={save} variant={variant} /> : null}
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </View>
  );
  return onShown ? body : <JCard><Label>YouTube</Label>{body}</JCard>;
}
