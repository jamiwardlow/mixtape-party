import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { appleMusicSupported } from './appleMusicAuth';
import { appleMusicState, linkAppleMusic, unlinkAppleMusic, warmAppleMusic, type AppleMusicState } from './appleMusic';
import { useApi } from './client';
import { useProfile } from './profile';
import type { Profile } from './session';
import { SERVICE_META, useTheme } from './theme';
import { BodyText, ErrorNote, Label, ServiceBadge, TapeButton } from './ui';
import { linkYoutube, unlinkYoutube, youtubeLinkMessage, youtubeLinkStatus, type YoutubeLinkStatus } from './youtubeLink';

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
 *
 * Choosing YouTube Music links a Google account for "Save to my YouTube" (#232) when the player is
 * allowed to and hasn't yet. The preference is saved first: on web the Google redirect leaves the page.
 */
function useListenOn({ onChosen, refreshKey, initialError }: { onChosen?: () => void; refreshKey?: unknown; initialError?: string | null } = {}) {
  const api = useApi();
  const { profile, update } = useProfile();
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [note, setNote] = useState<string | null>(null);
  const [apple, setApple] = useState<AppleMusicState | null>(null);
  const [youtube, setYoutube] = useState<YoutubeLinkStatus | null>(null);

  useEffect(() => {
    void youtubeLinkStatus(api).then(setYoutube, () => setYoutube({ enabled: false, linked: false }));
  }, [refreshKey]); // not `api`: it may change identity every render
  useEffect(() => {
    if (!appleMusicSupported) return;
    void appleMusicState({ verify: api }).then(setApple, () => setApple('unlinked'));
    void warmAppleMusic(api).catch(() => {});
  }, []);

  async function choose(value: ListenOn) {
    setError(null);
    setNote(null);
    let linkError: string | null = null;
    // No await before this: web's MusicKit popup needs the press's user gesture. `apple` is null until the mount check lands.
    if (value === 'apple_music' && appleMusicSupported && apple !== 'linked') {
      const link = await linkAppleMusic(api);
      if (link.ok) setApple('linked');
      else linkError = link.error;
    }
    const res = await update({ listenOn: value }, "Couldn't save that. Try again.");
    if (!res.ok) return setError(res.status === 0 ? "Couldn't reach the server. Try again." : res.error);
    if (value === 'youtube_music' && youtube?.enabled && !youtube.linked) {
      const link = await linkYoutube(api);
      if (link.ok) setYoutube({ enabled: true, linked: true });
      else return setError(`${link.error} YouTube Music is still your choice; link it from My Account.`);
    }
    if (linkError) return setError(`${linkError} Apple Music is still your choice; link it from My Account.`);
    onChosen?.();
  }

  /** Link (or reconnect) without choosing. Apple Music becomes the choice only when none is set and a subscription is active. */
  async function linkApple() {
    setError(null);
    setNote(null);
    const res = await linkAppleMusic(api);
    if (!res.ok) return setError(res.error);
    setApple('linked');
    if (!res.subscribed) return setNote('Linked, but there is no active Apple Music subscription on this account.');
    if (profile && !profile.listenOn) await update({ listenOn: 'apple_music' });
  }
  async function unlinkApple() {
    await unlinkAppleMusic();
    setNote(null);
    setApple('unlinked');
  }
  async function linkYt(link: boolean) {
    setError(null);
    const res = await (link ? linkYoutube(api) : unlinkYoutube(api));
    if (res.ok) setYoutube({ enabled: true, linked: link });
    else setError(res.error);
  }

  return { profile, error, note, apple, youtube, choose, linkApple, unlinkApple, linkYt };
}

/** Two buttons: used by the one-time prompt on Home. YouTube waits for its link status, or a quick tap would save the choice without linking. */
export function ListenOnChoice({ onChosen }: { onChosen?: () => void }) {
  const { profile, error, youtube, choose } = useListenOn({ onChosen });
  return (
    <View style={{ gap: 8 }}>
      {SERVICES.map(({ value, title }) => (
        <TapeButton key={value} title={title} variant={profile?.listenOn === value ? 'primary' : 'secondary'} onPress={() => choose(value)} disabled={value === 'youtube_music' && !youtube} />
      ))}
      {error && <ErrorNote>{error}</ErrorNote>}
    </View>
  );
}

const HINT: Record<ListenOn, string> = {
  apple_music: 'Playlists open here; add to Apple Music in one tap.',
  youtube_music: 'Playlists open here; save them to your account.',
};

function SmallAction({ title, label, onPress, link }: { title: string; label: string; onPress: () => void; link?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={8}
      style={link ? undefined : { borderColor: t.ink, borderWidth: t.border, borderRadius: 999, backgroundColor: t.accent, paddingVertical: 4, paddingHorizontal: 12 }}
    >
      <Text style={{ color: link ? t.inkMuted : t.accentInk, fontFamily: t.font.bold, fontSize: 12, textDecorationLine: link ? 'underline' : 'none' }}>{title}</Text>
    </Pressable>
  );
}

function ServiceCard({ value, state, selected, onSelect, onLink, onUnlink }: {
  value: ListenOn;
  state: 'linked' | 'expired' | 'unlinked';
  selected: boolean;
  onSelect: () => void;
  onLink: () => void;
  onUnlink: () => void;
}) {
  const t = useTheme();
  const name = SERVICE_META[value].label;
  const pill = { linked: ['linked', t.mint], expired: ['reconnect', t.tangerine], unlinked: ['not linked', t.shell] }[state];
  const hint = state === 'linked' ? (selected ? HINT[value] : 'Ready to use.') : 'Link it to save playlists in one tap.';
  return (
    <View style={{ marginRight: t.shadow, marginBottom: t.shadow }}>
      {selected && (
        <View pointerEvents="none" style={{ position: 'absolute', top: t.shadow, left: t.shadow, right: -t.shadow, bottom: -t.shadow, borderRadius: 16, backgroundColor: t.shadowColor }} />
      )}
      <View style={{ borderColor: t.ink, borderWidth: t.border, borderRadius: 16, padding: 10, gap: 8, backgroundColor: selected ? t.shellPressed : t.shell }}>
        <Pressable
          accessibilityRole="radio"
          accessibilityLabel={name}
          accessibilityState={{ checked: selected }}
          onPress={onSelect}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
        >
          <ServiceBadge service={value} />
          <View style={{ flex: 1, alignItems: 'flex-start' }}>
            <View style={{ borderColor: t.ink, borderWidth: 2, borderRadius: 999, paddingHorizontal: 8, backgroundColor: pill[1] }}>
              <Text style={{ color: state === 'unlinked' ? t.ink : t.accentInk, fontFamily: t.font.bold, fontSize: 11 }}>{pill[0]}</Text>
            </View>
          </View>
          <View style={{ width: 22, height: 22, borderRadius: 11, borderColor: t.ink, borderWidth: t.border, backgroundColor: selected ? t.accent : t.shell }} />
        </Pressable>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <Pressable accessible={false} onPress={onSelect} style={{ flex: 1 }}>
            <Label>{hint}</Label>
          </Pressable>
          {state === 'linked' ? (
            <SmallAction link title="Unlink" label={`Unlink ${name}`} onPress={onUnlink} />
          ) : (
            <SmallAction title={state === 'expired' ? 'Reconnect' : 'Link'} label={`${state === 'expired' ? 'Reconnect' : 'Link'} ${name}`} onPress={onLink} />
          )}
        </View>
      </View>
    </View>
  );
}

/**
 * My Account's picker: one card per service holding the choice, the link status and the link action.
 * YouTube is hidden unless the API allows it for this player; Apple Music where MusicKit can't run.
 * Reads the `youtubeLink` result the web redirect leaves on the page.
 */
export function ListenOnCards() {
  const { youtubeLink } = useLocalSearchParams<{ youtubeLink?: string }>();
  const { profile, error, note, apple, youtube, choose, linkApple, unlinkApple, linkYt } = useListenOn({
    refreshKey: youtubeLink,
    initialError: youtubeLinkMessage(youtubeLink),
  });
  return (
    <View style={{ gap: 8 }}>
      <Label>Tap the one you want playlists to open in.</Label>
      {appleMusicSupported && apple && (
        <ServiceCard value="apple_music" state={apple} selected={profile?.listenOn === 'apple_music'} onSelect={() => choose('apple_music')} onLink={linkApple} onUnlink={unlinkApple} />
      )}
      {youtube?.enabled && (
        <ServiceCard
          value="youtube_music"
          state={youtube.linked ? 'linked' : 'unlinked'}
          selected={profile?.listenOn === 'youtube_music'}
          onSelect={() => choose('youtube_music')}
          onLink={() => linkYt(true)}
          onUnlink={() => linkYt(false)}
        />
      )}
      {note && <BodyText>{note}</BodyText>}
      {error && <ErrorNote>{error}</ErrorNote>}
    </View>
  );
}
