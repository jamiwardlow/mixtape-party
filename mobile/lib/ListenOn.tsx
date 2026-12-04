import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { appleMusicSupported } from './appleMusicAuth';
import { appleMusicState, linkAppleMusic, unlinkAppleMusic, warmAppleMusic, type AppleMusicState } from './appleMusic';
import { useApi } from './client';
import { useProfile } from './profile';
import type { Profile } from './session';
import { BodyText, ErrorNote, TapeButton } from './ui';

export type ListenOn = NonNullable<Profile['listenOn']>;

// Alphabetical, so neither service reads as the default (PRODUCT.md principle 3).
const SERVICES: { value: ListenOn; title: string }[] = [
  { value: 'apple_music', title: 'Apple Music' },
  { value: 'youtube_music', title: 'YouTube Music' },
];

/**
 * Picks the service a player opens playlists in. Shared by the one-time prompt on Home and the
 * Settings row; the caller supplies the framing text.
 *
 * Choosing Apple Music also links it (unless this device is already linked), straight from the press
 * so web keeps its user gesture. The preference is saved even if linking fails or is declined:
 * unlinked falls back to the original service, with the Settings row to reconnect (#206).
 * ponytail: YouTube linking (#232) is not built yet.
 */
export function ListenOnChoice({ onChosen, onLinked }: { onChosen?: () => void; onLinked?: () => void }) {
  const api = useApi();
  const { profile, update } = useProfile();
  const [error, setError] = useState<string | null>(null);
  const [linked, setLinked] = useState<AppleMusicState | null>(null);

  useEffect(() => {
    if (!appleMusicSupported) return;
    void appleMusicState({ verify: api }).then(setLinked, () => setLinked('unlinked'));
    void warmAppleMusic(api).catch(() => {});
  }, []);

  async function choose(value: ListenOn) {
    setError(null);
    let linkError: string | null = null;
    // No await before this: web's MusicKit popup needs the press's user gesture. `linked` is null until the mount check lands.
    if (value === 'apple_music' && appleMusicSupported && linked !== 'linked') {
      const link = await linkAppleMusic(api);
      if (link.ok) {
        setLinked('linked');
        onLinked?.();
      } else linkError = link.error;
    }
    const res = await update({ listenOn: value }, "Couldn't save that. Try again.");
    if (!res.ok) return setError(res.status === 0 ? "Couldn't reach the server. Try again." : res.error);
    if (linkError) return setError(`${linkError} Apple Music is still your choice; link it from My Account.`);
    onChosen?.();
  }

  return (
    <View style={{ gap: 8 }}>
      {SERVICES.map(({ value, title }) => (
        <TapeButton
          key={value}
          title={title}
          variant={profile?.listenOn === value ? 'primary' : 'secondary'}
          onPress={() => choose(value)}
        />
      ))}
      {error && <ErrorNote>{error}</ErrorNote>}
    </View>
  );
}

/**
 * Link / unlink / reconnect Apple Music on this device (iOS and web). Linking also picks
 * Apple Music as the listen-on service, but only when none is set and a subscription is active.
 */
export function AppleMusicLink() {
  const api = useApi();
  const { profile, update } = useProfile();
  const [state, setState] = useState<AppleMusicState | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void appleMusicState({ verify: api }).then(setState, () => setState('unlinked'));
    void warmAppleMusic(api).catch(() => {});
  }, []);

  async function link() {
    setError(null);
    setNote(null);
    const res = await linkAppleMusic(api);
    if (!res.ok) return setError(res.error);
    setState('linked');
    if (!res.subscribed) return setNote('Linked, but there is no active Apple Music subscription on this account.');
    if (profile && !profile.listenOn) await update({ listenOn: 'apple_music' });
  }

  async function unlink() {
    await unlinkAppleMusic();
    setNote(null);
    setState('unlinked');
  }

  if (!state) return null;
  return (
    <View style={{ gap: 8 }}>
      <BodyText>
        {state === 'linked' ? 'Apple Music is linked on this device.' : state === 'expired' ? 'Apple Music needs reconnecting.' : 'Apple Music is not linked.'}
      </BodyText>
      {state === 'linked' ? (
        <TapeButton title="Unlink Apple Music" variant="secondary" onPress={unlink} />
      ) : (
        <TapeButton title={state === 'expired' ? 'Reconnect Apple Music' : 'Link Apple Music'} onPress={link} />
      )}
      {note && <BodyText>{note}</BodyText>}
      {error && <ErrorNote>{error}</ErrorNote>}
    </View>
  );
}
