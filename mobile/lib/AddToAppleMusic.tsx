import { useEffect, useRef, useState } from 'react';
import { Linking, Platform, View } from 'react-native';
import { appleMusicState, linkAppleMusic, warmAppleMusic, type AppleMusicState } from './appleMusic';
import { addToAppleMusic, appleLibraryPlaylistUrl } from './appleMusicPlaylist';
import { appleMusicSupported } from './appleMusicAuth';
import { useApi } from './client';
import { ErrorNote, JCard, Label, TapeButton } from './ui';

/** "Add to Apple Music" for any player who has linked (#207); the playlist is written from this device. */
export function AddToAppleMusic({ roundId, onShown }: { roundId: string; onShown?: (shown: boolean) => void }) {
  const api = useApi();
  const [state, setState] = useState<AppleMusicState>('unlinked');
  const linked = state !== 'unlinked';
  const [added, setAdded] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false); // a second tap mid-write must not start a second create

  useEffect(() => {
    if (!appleMusicSupported) return;
    void appleMusicState().then((s) => {
      setState(s);
      if (s === 'expired') void warmAppleMusic(api).catch(() => {}); // so the reconnect can authorize straight from the press
    });
  }, []);
  useEffect(() => onShown?.(linked), [linked, onShown]);
  if (!linked) return null;
  // With onShown the parent has swapped its own link for these: plain buttons, no card.
  const variant = onShown ? undefined : 'secondary';

  async function add(again: boolean) {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    // Reconnect first, before any await: web's MusicKit popup needs this press's user gesture.
    if (state === 'expired') {
      const link = await linkAppleMusic(api);
      if (!link.ok) {
        busy.current = false;
        return setError(link.error);
      }
      setState('linked');
    }
    const res = await addToAppleMusic(api, roundId, again);
    busy.current = false;
    if (res.ok) setAdded({ id: res.libraryPlaylistId, name: res.name });
    else setError(res.error);
  }

  const body = (
      <View style={{ gap: 8 }}>
        {added ? (
          <>
            <TapeButton title="Open in Apple Music" onPress={() => Linking.openURL(appleLibraryPlaylistUrl(added.id))} variant={variant} />
            {Platform.OS === 'ios' ? <Label>Find it in Library › Playlists: {added.name}</Label> : null}
            <TapeButton title="Not there? Add again" onPress={() => add(true)} variant={variant} />
          </>
        ) : (
          <TapeButton title="Add to Apple Music" onPress={() => add(false)} variant={variant} />
        )}
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </View>
  );
  return onShown ? body : <JCard><Label>Apple Music</Label>{body}</JCard>;
}
