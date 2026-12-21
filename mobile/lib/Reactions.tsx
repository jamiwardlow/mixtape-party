import { useRef, useState } from 'react';
import { Modal, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { EmojiKeyboard } from 'rn-emoji-keyboard';
import Svg, { Path } from 'react-native-svg';
import { useApi } from './client';
import { useTheme } from './theme';
import { nameOf, type Player } from './rounds';
import { Chip, focusRing, Label, type WebState } from './ui';

export interface Reaction {
  emoji: string;
  count: number;
  mine: boolean;
  /** Everyone else who used this emoji (you are `mine`). Absent on payloads that don't carry identities. */
  reactors?: Player[];
}

const TRAY_EMOJI = ['❤️', '😂', '🔥', '👏', '🔊', '😭', '🤘', '💀', '🎧', '🙌', '🥹', '🎉'];

/**
 * Chips for the reactions that exist (tap to react or take yours back), then one dashed button that
 * opens a drawer: our curated emoji on top, then the full system emoji picker (search, categories, recents).
 * Picking closes the drawer.
 */
export function Reactions({ reactions, onToggle }: { reactions: Reaction[]; onToggle: (emoji: string) => void }) {
  const t = useTheme();
  const { width } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  // Long-press a chip to see who used that emoji (Discord-style).
  const [shown, setShown] = useState<string | null>(null);
  const who = reactions.find((r) => r.emoji === shown);
  const names = who ? [...(who.mine ? ['You'] : []), ...(who.reactors ?? []).map(nameOf)] : [];
  function pick(emoji: string) {
    onToggle(emoji);
    setOpen(false);
  }
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        {reactions.map((r) => (
          <Chip
            key={r.emoji}
            label={`${r.emoji} ${r.count}${r.mine ? ' ✓' : ''}`}
            selected={r.mine}
            onPress={() => onToggle(r.emoji)}
            onLongPress={() => setShown(r.emoji)}
            accessibilityHint="Long press to see who reacted"
          />
        ))}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add reaction"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
          style={({ focused }: WebState) => [
            {
              borderColor: t.ink,
              borderWidth: t.border,
              borderStyle: open ? 'solid' : 'dashed',
              borderRadius: 99,
              backgroundColor: open ? t.bg : t.shell,
              paddingHorizontal: 10,
              paddingVertical: 3,
            },
            focusRing(t, focused),
          ]}
        >
          <Text style={{ color: t.ink, fontFamily: t.font.body, fontSize: 15 }}>☺+</Text>
        </Pressable>
      </View>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <Pressable accessibilityLabel="Close reactions" style={{ flex: 1, backgroundColor: 'rgba(26,16,51,0.45)' }} onPress={() => setOpen(false)} />
        <View style={{ height: '65%', backgroundColor: t.shell, borderColor: t.ink, borderTopWidth: t.border, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 8 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' }}>
            {TRAY_EMOJI.map((emoji) => (
              <Pressable key={emoji} accessibilityRole="button" accessibilityLabel={`React ${emoji}`} onPress={() => pick(emoji)} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ fontSize: 22 }}>{emoji}</Text>
              </Pressable>
            ))}
          </View>
          {/* The picker fixes its column count at mount, so a resized window needs a fresh one. */}
          <EmojiKeyboard
            key={width}
            onEmojiSelected={(e) => pick(e.emoji)}
            enableSearchBar
            enableRecentlyUsed
            categoryPosition="top"
            theme={{
              container: t.shell,
              header: t.inkMuted,
              knob: t.ink,
              category: { icon: t.inkMuted, iconActive: t.accent, container: t.shellPressed, containerActive: t.shell },
              search: { background: t.shellPressed, text: t.ink, placeholder: t.inkMuted, icon: t.inkMuted },
            }}
            styles={{ container: { flex: 1, width: '100%', backgroundColor: t.shell, shadowOpacity: 0 } }}
          />
        </View>
      </Modal>
      <Modal visible={!!who} transparent animationType="fade" onRequestClose={() => setShown(null)}>
        <Pressable
          accessibilityLabel="Close"
          style={{ flex: 1, backgroundColor: 'rgba(26,16,51,0.45)', alignItems: 'center', justifyContent: 'center', padding: 24 }}
          onPress={() => setShown(null)}
        >
          <View style={{ minWidth: 220, maxWidth: 360, backgroundColor: t.shell, borderColor: t.ink, borderWidth: t.border, borderRadius: 20, padding: 16, gap: 8 }}>
            <Text style={{ fontSize: 28 }}>{who?.emoji}</Text>
            {names.length ? (
              names.map((n, i) => (
                <Text key={i} style={{ color: t.ink, fontFamily: t.font.body, fontSize: 15 }}>{n}</Text>
              ))
            ) : (
              <Label>{who?.count} {who?.count === 1 ? 'person' : 'people'}</Label>
            )}
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

export function FavoriteHeart({ favorited, onPress }: { favorited: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={favorited ? 'Favorited' : 'Not favorited'}
      onPress={onPress}
      hitSlop={8}
      style={({ focused }: WebState) => [{ alignSelf: 'flex-start' }, focusRing(t, focused)]}
    >
      <Svg width={28} height={28} viewBox="0 0 24 24">
        <Path
          d="M12 21s-8-5.3-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.7-8 11-8 11z"
          fill={favorited ? t.accent : t.shell}
          stroke={t.ink}
          strokeWidth={2}
          strokeLinejoin="round"
        />
      </Svg>
    </Pressable>
  );
}

/**
 * The heart flips at once (via `setFavorited`) and goes back if the call fails. The server flips on
 * every POST, so a tap while one is pending is ignored: it would desync the rollback.
 */
export function useFavorite(setFavorited: (submissionId: string, on: boolean) => void) {
  const api = useApi();
  const [error, setError] = useState(false);
  const pending = useRef(new Set<string>());
  async function toggle(submissionId: string, was: boolean) {
    if (pending.current.has(submissionId)) return;
    pending.current.add(submissionId);
    setError(false);
    setFavorited(submissionId, !was);
    const { ok } = await api(`/submissions/${submissionId}/favorite`, { method: 'POST' });
    if (!ok) {
      setFavorited(submissionId, was);
      setError(true);
    }
    pending.current.delete(submissionId);
  }
  return { toggle, error };
}
