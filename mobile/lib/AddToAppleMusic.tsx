import { useEffect, useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { appleMusicState } from './appleMusic';
import { addToAppleMusic, appleLibraryPlaylistUrl } from './appleMusicPlaylist';
import { appleMusicSupported } from './appleMusicAuth';
import { useApi } from './client';
import { ErrorNote, JCard, Label, TapeButton } from './ui';

/** "Add to Apple Music" for any player who has linked (#207); the playlist is written from this device. */
export function AddToAppleMusic({ roundId }: { roundId: string }) {
  const api = useApi();
  const [linked, setLinked] = useState(false);
  const [playlistId, setPlaylistId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false); // a second tap mid-write must not start a second create

  useEffect(() => {
    if (appleMusicSupported) void appleMusicState().then((s) => setLinked(s !== 'unlinked'));
  }, []);
  if (!linked) return null;

  async function add(again: boolean) {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    const res = await addToAppleMusic(api, roundId, 'Mixtape Party', again);
    busy.current = false;
    if (res.ok) setPlaylistId(res.libraryPlaylistId);
    else setError(res.error);
  }

  return (
    <JCard>
      <Label>Apple Music</Label>
      <View style={{ gap: 8 }}>
        {playlistId ? (
          <>
            <TapeButton title="Open in Apple Music" onPress={() => Linking.openURL(appleLibraryPlaylistUrl(playlistId))} variant="secondary" />
            <TapeButton title="Not there? Add again" onPress={() => add(true)} variant="secondary" />
          </>
        ) : (
          <TapeButton title="Add to Apple Music" onPress={() => add(false)} variant="secondary" />
        )}
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </View>
    </JCard>
  );
}
