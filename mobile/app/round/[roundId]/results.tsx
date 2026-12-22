// react-native's Linking, not expo-linking's: on web only this one opens a new tab.
import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { AddToAppleMusic } from '../../../lib/AddToAppleMusic';
import { useProfile } from '../../../lib/profile';
import { SaveToYouTube } from '../../../lib/SaveToYouTube';
import { Avatar } from '../../../lib/Avatar';
import { ResourceGate, useApi, useResource } from '../../../lib/client';
import { CommentThread, type Comment, type ThreadActions } from '../../../lib/CommentThread';
import { PlayerLink } from '../../../lib/PlayerLink';
import { submissionPreviewPath, usePreview } from '../../../lib/preview';
import { FavoriteHeart, Reactions, type Reaction } from '../../../lib/Reactions';
import { useRoundExport, useTrackReactions, type ServiceExport } from '../../../lib/roundTracks';
import { nameOf, playbackHref, type Playback, type Player, type Score, type ServiceName } from '../../../lib/rounds';
import { StandingRows } from '../../../lib/Standings';
import { SERVICE_META, useTheme } from '../../../lib/theme';
import {
  BodyText,
  ErrorNote,
  focusRing,
  HandText,
  JCard,
  Label,
  Screen,
  ServiceBadge,
  TrackRow,
  Sprocket,
  TapeButton,
  TapeInput,
  type WebState,
} from '../../../lib/ui';

// Not round-scoped: results are open to every member, so this skips the guessing-phase gate.

interface Track {
  submissionId: string;
  service: ServiceName;
  title: string;
  artist: string;
  thumbnailUrl: string | null;
  playback: Playback;
  comment: string | null;
  note: string | null;
  submitter: Player;
  guesses: Guess[]; // right ones first
  reactions: Reaction[];
  comments: Comment[];
  favorited: boolean;
  yourGuess: { comment: string | null } | null;
}

interface Guess {
  guesser: Player;
  guessed: Player;
  correct: boolean;
}

/**
 * One guesser, every chip solid-outlined. Right: mint sticker with ✓. Wrong: white, with a chevron
 * instead of ✓, pressable to reveal who they named. Shape and glyph carry it, not colour.
 */
function GuessChip({ guess, open, onPress }: { guess: Guess; open: boolean; onPress: () => void }) {
  const t = useTheme();
  const { guesser, correct } = guess;
  const color = correct ? t.accentInk : t.ink;
  const style = {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 3,
    paddingLeft: 3,
    paddingRight: 10,
    borderRadius: 99,
    borderWidth: 2,
    borderColor: t.ink,
    // A name too long for a narrow screen truncates inside the chip instead of running off the card.
    maxWidth: '100%',
    backgroundColor: correct ? t.mint : open ? t.shellPressed : t.shell,
  } as const;
  const face = (
    <>
      <Avatar size={20} label="" url={guesser.avatarUrl} initial={guesser.displayName?.[0] ?? '?'} />
      <BodyText numberOfLines={1} style={{ fontSize: 14, color, flexShrink: 1 }}>
        {nameOf(guesser)}
      </BodyText>
      {correct ? (
        <BodyText style={{ fontSize: 14, color }}>✓</BodyText>
      ) : (
        <BodyText style={{ fontSize: 10, color: t.inkMuted }}>{open ? '▲' : '▼'}</BodyText>
      )}
    </>
  );
  if (!correct) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${nameOf(guesser)} guessed wrong`}
        accessibilityState={{ expanded: open }}
        onPress={onPress}
        style={({ focused }: WebState) => [style, focusRing(t, focused)]}
      >
        {face}
      </Pressable>
    );
  }
  // Hard 2px ink shadow, drawn as a view (like ui's Sticker) so Android gets it too.
  return (
    <View style={{ marginRight: 2, marginBottom: 2, maxWidth: '100%' }}>
      <View pointerEvents="none" style={{ position: 'absolute', top: 2, left: 2, right: -2, bottom: -2, borderRadius: 99, backgroundColor: t.ink }} />
      <View accessible accessibilityLabel={`${nameOf(guesser)} guessed right`} style={style}>
        {face}
      </View>
    </View>
  );
}

/** A track's guess chips; at most one wrong chip open, its pick shown in a line under the row. */
function Guesses({ guesses }: { guesses: Guess[] }) {
  const t = useTheme();
  const [openId, setOpenId] = useState<string | null>(null);
  const shown = guesses.find((g) => !g.correct && g.guesser.accountId === openId);
  const bold = { fontSize: 13, fontFamily: t.font.bold, color: t.ink };
  return (
    <View style={{ gap: 6 }}>
      <Label>{guesses.some((g) => !g.correct) ? 'Guesses · tap a chip to see who they said' : 'Guesses'}</Label>
      {guesses.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {guesses.map((g) => (
            <GuessChip
              key={g.guesser.accountId}
              guess={g}
              open={g === shown}
              onPress={() => setOpenId(g === shown ? null : g.guesser.accountId)}
            />
          ))}
        </View>
      ) : (
        <Label>Nobody</Label>
      )}
      {shown ? (
        <BodyText style={{ fontSize: 13, color: t.inkMuted }}>
          <BodyText style={bold}>{nameOf(shown.guesser)}</BodyText> said{' '}
          <BodyText style={bold}>{nameOf(shown.guessed)}</BodyText>
        </BodyText>
      ) : null}
    </View>
  );
}

interface Results {
  tracks: Track[];
  scores: Score[];
  winners: Player[];
}

/**
 * A line explaining a leg that produced no playlist, or null where there is nothing worth saying.
 *
 * The YouTube Music link needs no account (#215), so there is nothing for a user to fix and the
 * copy does not pretend otherwise.
 */
function exportProblem({ service, status }: ServiceExport): string | null {
  const name = SERVICE_META[service]?.label ?? service;
  const retry = `Couldn’t build the ${name} playlist this time. Reopening the results tries again.`;
  switch (status) {
    case 'no_matches':
      return `None of this round’s tracks were on ${name}.`;
    case 'failed':
      return retry;
    // 'ok' has its link above.
    default:
      return null;
  }
}

/** Your own comment on a track you guessed, editable here for as long as the results are up. */
function MyComment({
  saved,
  onSave,
  mine,
  actions,
}: {
  saved: string | null;
  onSave: (comment: string) => Promise<void>;
  mine?: Comment;
  actions: ThreadActions;
}) {
  const [draft, setDraft] = useState(saved ?? '');
  return (
    <View style={{ gap: 6 }}>
      <Label>Your comment</Label>
      <TapeInput placeholder="Your comment on this track" value={draft} onChangeText={setDraft} maxLength={500} multiline />
      {draft.trim() !== (saved ?? '') ? (
        <TapeButton title="Save comment" variant="secondary" onPress={() => onSave(draft)} />
      ) : null}
      {mine ? <Reactions reactions={mine.reactions} onToggle={(e) => actions.react(`/guesses/${mine.guessId}/reactions`, e)} /> : null}
    </View>
  );
}

const hasFocus = (t: Track, focus?: string) =>
  !!focus && (t.submissionId === focus || t.comments.some((c) => c.guessId === focus || c.replies.some((r) => r.replyId === focus)));

/** One track: badge, title row with heart, quotes, reactions, who, then comments folded behind a count. */
function TrackCard({
  item,
  actions,
  favorite,
  playingId,
  onPlay,
  onReact,
  onSaveComment,
}: {
  item: Track;
  playingId: string | null;
  onPlay: (submissionId: string) => void;
  actions: ThreadActions;
  favorite: ReturnType<typeof useTrackReactions>['favorite'];
  onReact: (emoji: string) => void;
  onSaveComment: (comment: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(hasFocus(item, actions.focus));
  // Your own comment lives in MyComment; it only joins the folded list once someone has replied.
  const mine = item.comments.find((c) => c.mine);
  const threads = item.comments.filter((c) => !c.mine || c.replies.length > 0);
  const n = threads.length;
  return (
    <JCard>
      <ServiceBadge service={item.service} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <TrackRow
          thumbnailUrl={item.thumbnailUrl}
          title={item.title}
          artist={item.artist}
          href={playbackHref(item.playback)}
          playing={playingId === item.submissionId}
          onPlay={() => onPlay(item.submissionId)}
        />
      </View>
      {item.comment && <BodyText>“{item.comment}”</BodyText>}
      {item.note && <BodyText>“{item.note}”</BodyText>}
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Reactions reactions={item.reactions} onToggle={onReact} />
        </View>
        <FavoriteHeart favorited={item.favorited} onPress={() => favorite.toggle(item.submissionId, item.favorited)} />
      </View>
      <Sprocket />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Label>Submitted by</Label>
        <Avatar size={20} label="" url={item.submitter.avatarUrl} initial={item.submitter.displayName?.[0] ?? '?'} />
        <HandText>{nameOf(item.submitter)}</HandText>
      </View>
      <Guesses guesses={item.guesses} />
      {/* Your own comment is an input, not reading, so it stays above the fold. */}
      {item.yourGuess ? (
        <MyComment key={item.yourGuess.comment ?? ''} saved={item.yourGuess.comment} onSave={onSaveComment} mine={mine} actions={actions} />
      ) : null}
      {n > 0 ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
          <HandText style={{ fontSize: 14 }}>
            {open ? '▾' : '▸'} {n} comment{n > 1 ? 's' : ''}
          </HandText>
        </Pressable>
      ) : null}
      {open ? threads.map((c) => <CommentThread key={c.guessId} comment={c} actions={actions} />) : null}
    </JCard>
  );
}

const PODIUM_HEIGHT = [140, 116, 96];

/** Top 3 as blocks (1st centred and tallest); ties share a height. Everyone past 3rd gets a row below. */
function Podium({ results }: { results: Results }) {
  const t = useTheme();
  const podiumColor = [t.mint, t.tangerine, t.accent];
  const { scores, winners } = results;
  const rank = (s: Score) => Math.min(scores.filter((o) => o.score > s.score).length, 2); // ties share
  // 2nd left, 1st centre, 3rd right; with fewer players the gaps just close up.
  const order = [scores[1], scores[0], scores[2]].filter((s): s is Score => !!s);
  const names = winners.map(nameOf).join(', ');
  return (
    <JCard>
      {names ? <HandText>{names} {winners.length > 1 ? 'take' : 'takes'} the round 🏆</HandText> : null}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
        {order.map((s) => (
          <View key={s.accountId} style={{ flex: 1 }}>
            <PlayerLink accountId={s.accountId}>
              <View
                style={{
                  height: PODIUM_HEIGHT[rank(s)],
                  justifyContent: 'flex-end',
                  alignItems: 'center',
                  gap: 4,
                  padding: 6,
                  borderWidth: 3,
                  borderColor: t.ink,
                  borderBottomWidth: 0,
                  borderTopLeftRadius: 14,
                  borderTopRightRadius: 14,
                  backgroundColor: podiumColor[rank(s)],
                }}
              >
                <Avatar size={28} label="" url={s.avatarUrl} initial={s.displayName?.[0] ?? '?'} />
                <BodyText numberOfLines={1} style={{ fontSize: 13, color: t.accentInk }}>{nameOf(s)}</BodyText>
                <BodyText style={{ fontSize: 13, color: t.accentInk }}>{s.score} pts</BodyText>
              </View>
            </PlayerLink>
          </View>
        ))}
      </View>
      <StandingRows standings={scores.slice(3)} firstRank={4} />
    </JCard>
  );
}

export default function RoundResults() {
  const { roundId, focus } = useLocalSearchParams<{ roundId: string; focus?: string }>();
  const scroller = useRef<ScrollView>(null);
  const api = useApi();
  const { data: results, error, reload, setData: setResults } = useResource<Results>(
    `/rounds/${roundId}/results`,
    'Results are not available for this round',
  );
  // Each comment action posts, then re-reads the results so counts and threads match the server.
  async function act(path: string, method: string, body?: object) {
    await api(path, { method, body });
    await reload();
  }

  const setTracks = (update: (prev: Track[]) => Track[]) => setResults((r) => ({ ...r, tracks: update(r.tracks) }));
  const { react, favorite } = useTrackReactions(setTracks);
  const { playingId, toggle } = usePreview(submissionPreviewPath, results?.tracks);
  const saveComment = (submissionId: string, comment: string) =>
    act(`/rounds/${roundId}/submissions/${submissionId}/guesses/comment`, 'PUT', { comment });
  const actions: ThreadActions = {
    reply: (guessId, body, parentReplyId) => act(`/guesses/${guessId}/replies`, 'POST', { body, parentReplyId }),
    editReply: (replyId, body) => act(`/replies/${replyId}`, 'PUT', { body }),
    deleteReply: (replyId) => act(`/replies/${replyId}`, 'DELETE'),
    react: (path, emoji) => act(path, 'POST', { emoji }),
    focus,
  };

  // Scroll to the track holding the linked comment/reply once, when it first lays out -- not after each reaction.
  // ponytail: playlists landing later can shift it a little; scroll once is good enough.
  const scrolled = useRef(false);
  const onTrackLayout = (item: Track) => (e: LayoutChangeEvent) => {
    if (scrolled.current || !hasFocus(item, focus)) return;
    scrolled.current = true;
    scroller.current?.scrollTo({ y: e.nativeEvent.layout.y, animated: false });
  };

  const exports = useRoundExport(roundId, results !== null);

  // A service the player can save to gets its save button instead of the generic link.
  const [apple, setApple] = useState(false);
  const [youtube, setYoutube] = useState(false);
  // Apple Music chosen in "Open my playlist in": and linked: show only its button, no other service's link or save.
  const listenOn = useProfile().profile?.listenOn;
  const appleOnly = listenOn === 'apple_music' && apple;
  // YouTube Music chosen: only its button; unlinked, the generic YouTube Music playlist link stands in.
  const youtubeOnly = listenOn === 'youtube_music';
  const saves: Record<string, boolean> = { apple_music: apple, youtube_music: youtube };
  const playlists = exports.flatMap((e) => (e.playlistUrl && !saves[e.service] && (!appleOnly || e.service === 'apple_music') && (!youtubeOnly || e.service === 'youtube_music') ? [{ ...e, playlistUrl: e.playlistUrl }] : []));
  const problems = exports.flatMap((e) => {
    const note = exportProblem(e);
    return note ? [{ service: e.service, note }] : [];
  });

  return (
    <ResourceGate label="Results" error={error} ready={results !== null}>
      <Screen label="Results" back={{ label: 'Back to home', onPress: () => router.replace('/home') }}>
        <ScrollView
          ref={scroller}
          style={{ margin: -6 }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: 12, padding: 6 }}
        >
        {results ? <Podium results={results} /> : null}
        {playlists.length > 0 ? (
          <JCard>
            <Label>Playlists</Label>
            {playlists.map((playlist) => (
              <View
                key={playlist.service}
                style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <ServiceBadge service={playlist.service} />
                <TapeButton
                  title="Open playlist"
                  onPress={() => Linking.openURL(playlist.playlistUrl)}
                  variant="secondary"
                />
              </View>
            ))}
          </JCard>
        ) : null}
        {youtubeOnly ? null : <AddToAppleMusic roundId={roundId} onShown={setApple} />}
        {appleOnly ? null : <SaveToYouTube roundId={roundId} onShown={setYoutube} linkedOnly={youtubeOnly} />}
        {problems.length > 0 ? (
          <JCard>
            {problems.map((problem) => (
              <Label key={problem.service}>{problem.note}</Label>
            ))}
          </JCard>
        ) : null}
        {favorite.error ? <ErrorNote>Couldn’t update your favorite. Try again.</ErrorNote> : null}
        {results?.tracks.map((item) => (
          <View key={item.submissionId} onLayout={onTrackLayout(item)}>
            <TrackCard
              item={item}
              actions={actions}
              favorite={favorite}
              playingId={playingId}
              onPlay={toggle}
              onReact={(emoji) => react(item.submissionId, emoji)}
              onSaveComment={(comment) => saveComment(item.submissionId, comment)}
            />
          </View>
        ))}
        </ScrollView>
      </Screen>
    </ResourceGate>
  );
}
