import { useState } from 'react';
import { View } from 'react-native';
import { useProfile } from './profile';
import type { Profile } from './session';
import { ErrorNote, TapeButton } from './ui';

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
 * ponytail: choosing only saves the preference. Account linking (#242/#243 Apple, #232 YouTube)
 * hooks in at `choose`, once those flows exist.
 */
export function ListenOnChoice({ onChosen }: { onChosen?: () => void }) {
  const { profile, update } = useProfile();
  const [error, setError] = useState<string | null>(null);

  async function choose(value: ListenOn) {
    setError(null);
    const res = await update({ listenOn: value }, "Couldn't save that. Try again.");
    if (!res.ok) return setError(res.status === 0 ? "Couldn't reach the server. Try again." : res.error);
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
