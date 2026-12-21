import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
// react-native's Linking, not expo-linking's: on web only this one opens a new tab.
import { FlatList, Linking, View } from 'react-native';
import { AddToAppleMusic } from '../../../lib/AddToAppleMusic';
import { useProfile } from '../../../lib/profile';
import { SaveToYouTube } from '../../../lib/SaveToYouTube';
import { ResourceGate, useApi, useResource } from '../../../lib/client';
import { FavoriteHeart, Reactions, type Reaction } from '../../../lib/Reactions';
import { usePreview } from '../../../lib/preview';
import { commentSaved, guessed, unguessed, useRoundExport, useTrackReactions } from '../../../lib/roundTracks';
import { nameOf, playbackHref, type Playback, type Player, type ServiceName } from '../../../lib/rounds';
import { BodyText, Chip, ErrorNote, JCard, Screen, ServiceBadge, Sprocket, TapeButton, TapeInput, TrackRow } from '../../../lib/ui';

interface Track {
  submissionId: string;
  service: ServiceName;
  title: string;
  artist: string;
  thumbnailUrl: string | null;
  playback: Playback;
  guessedAccountId: string | null;
  comment: string | null;
  /** Only your own reactions come back; the counts are for the results. */
  reactions: Reaction[];
  favorited: boolean;
  /** Your own track: a note box, no player buttons. */
  mine?: boolean;
}

const previewPath = (roundId: string) => (id: string) => `/rounds/${roundId}/submissions/${id}/preview`;

export default function GuessRound() {
  const { roundId } = useLocalSearchParams<{ roundId: string }>();
  const api = useApi();
  const { data, error, setData } = useResource<{ tracks: Track[]; players: Player[]; canGuess: boolean }>(
    `/rounds/${roundId}/guessing`,
    'Guessing is not available for this round',
  );
  const tracks = data?.tracks ?? null;
  // No track of yours this round: listen, comment, react and favorite, but no guessing.
  const canGuess = data?.canGuess ?? false;
  const players = canGuess ? data?.players ?? [] : [];
  const setTracks = (update: (prev: Track[]) => Track[]) => setData((d) => ({ ...d, tracks: update(d.tracks) }));
  // A failure or a Bandcamp-only round leaves no link.
  const [apple, setApple] = useState(false);
  const [youtube, setYoutube] = useState(false);
  // Apple Music chosen in "Open my playlist in": and linked: show only its button, no other service's link or save.
  const listenOn = useProfile().profile?.listenOn;
  const appleOnly = listenOn === 'apple_music' && apple;
  // YouTube Music chosen: only its button; unlinked, the generic YouTube Music playlist link stands in.
  const youtubeOnly = listenOn === 'youtube_music';
  const playlistUrl = useRoundExport(roundId, data !== null).find((s) => s.playlistUrl && (!appleOnly || s.service === 'apple_music') && (!youtubeOnly || s.service === 'youtube_music'))?.playlistUrl ?? null;
  // Per-track comment drafts, sent with the guess and editable (saved separately) after it. A
  // refetch seeds new tracks only: what's typed in a box survives it.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  useEffect(() => {
    if (tracks) setDrafts((d) => ({ ...Object.fromEntries(tracks.map((t) => [t.submissionId, t.comment ?? ''])), ...d }));
  }, [tracks]);

  async function guess(submissionId: string, guessedAccountId: string) {
    // Changing a guess leaves the saved comment alone (Save comment owns it); a first guess carries the draft.
    const changing = tracks?.find((t) => t.submissionId === submissionId)?.guessedAccountId != null;
    const res = await api(`/rounds/${roundId}/submissions/${submissionId}/guesses`, {
      method: 'POST',
      body: changing ? { guessedAccountId } : { guessedAccountId, comment: drafts[submissionId] },
    });
    if (res.ok) setTracks((prev) => guessed(prev, submissionId, guessedAccountId, drafts[submissionId]));
  }

  async function unguess(submissionId: string) {
    const res = await api(`/rounds/${roundId}/submissions/${submissionId}/guesses`, { method: 'DELETE' });
    // The draft stays in the box to re-send with the next guess.
    if (res.ok) setTracks((prev) => unguessed(prev, submissionId));
  }

  async function saveComment(submissionId: string) {
    const mine = tracks?.find((t) => t.submissionId === submissionId)?.mine;
    const res = await api<{ note?: string | null; comment?: string | null }>(
      mine ? `/rounds/${roundId}/submissions/mine/note` : `/rounds/${roundId}/submissions/${submissionId}/guesses/comment`,
      { method: 'PUT', body: mine ? { note: drafts[submissionId] } : { comment: drafts[submissionId] } },
    );
    if (res.ok) setTracks((prev) => commentSaved(prev, submissionId, (mine ? res.data.note : res.data.comment) ?? null));
  }

  // Same reactions and favorites as the results screen: a track you react to or heart here shows there too.
  const { react, favorite } = useTrackReactions(setTracks);
  const { playingId, toggle } = usePreview(useMemo(() => previewPath(roundId), [roundId]), tracks);

  // Guesses already saved on tap; Save flushes any comment still sitting in a box, then leaves.
  async function saveAndLeave() {
    const dirty = (tracks ?? []).filter((t) => (drafts[t.submissionId] ?? '').trim() !== (t.comment ?? ''));
    await Promise.all(dirty.map((t) => saveComment(t.submissionId)));
    router.replace('/home');
  }

  // Each player can be guessed on one track only.
  const guessedIds = new Set((tracks ?? []).map((t) => t.guessedAccountId).filter(Boolean));

  return (
    <ResourceGate label="Guess the submitters" error={error} ready={tracks !== null}>
      <Screen label="Guess the submitters" back={{ label: 'Back to home', onPress: () => router.replace('/home') }}>
        {canGuess ? null : (
          <BodyText testID="no-guessing">You didn’t submit a track this round, so you can’t guess. You can still listen, comment and react.</BodyText>
        )}
        {favorite.error ? <ErrorNote>Couldn’t update your favorite. Try again.</ErrorNote> : null}
        {playlistUrl && !apple && !youtube ? <TapeButton title="Open playlist" onPress={() => Linking.openURL(playlistUrl)} /> : null}
        <FlatList keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled"
          ListHeaderComponent={<View style={{ gap: 8, paddingBottom: 16 }}>{youtubeOnly ? null : <AddToAppleMusic roundId={roundId} onShown={setApple} />}{appleOnly ? null : <SaveToYouTube roundId={roundId} onShown={setYoutube} linkedOnly={youtubeOnly} />}</View>}
          data={tracks ?? []}
          keyExtractor={(item) => item.submissionId}
          ItemSeparatorComponent={Sprocket}
          ListFooterComponent={
            <View style={{ gap: 8, paddingTop: 16 }}>
              <TapeButton title="Save" onPress={saveAndLeave} />
              <TapeButton title="Cancel" onPress={() => router.replace('/home')} variant="secondary" />
            </View>
          }
          renderItem={({ item }) => (
            <JCard>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <ServiceBadge service={item.service} />
                {item.service === 'apple_music' ? (
                  // Apple previews may not be played here (#247): no player, and nothing is fetched.
                  <BodyText style={{ opacity: 0.6 }}>No clip</BodyText>
                ) : (
                  <TapeButton
                    title={playingId === item.submissionId ? 'Stop' : 'Play'}
                    onPress={() => toggle(item.submissionId)}
                    variant="secondary"
                  />
                )}
              </View>
              <TrackRow
                thumbnailUrl={item.thumbnailUrl}
                title={item.title}
                artist={item.artist}
                href={playbackHref(item.playback)}
                playing={playingId === item.submissionId}
                onPlay={item.service === 'apple_music' ? undefined : () => toggle(item.submissionId)}
                stacked
              />
              {item.mine ? null : (
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Reactions reactions={item.reactions} onToggle={(emoji) => react(item.submissionId, emoji)} />
                  </View>
                  <FavoriteHeart favorited={item.favorited} onPress={() => favorite.toggle(item.submissionId, item.favorited)} />
                </View>
              )}
              <TapeInput
                placeholder={item.mine ? 'Your track — add a note (optional), shown with the results' : 'Add a comment (optional) — shown with the results'}
                value={drafts[item.submissionId] ?? ''}
                onChangeText={(text) => setDrafts((prev) => ({ ...prev, [item.submissionId]: text }))}
                maxLength={500}
                multiline
              />
              {(drafts[item.submissionId] ?? '').trim() !== (item.comment ?? '') ? (
                <TapeButton title="Save comment" onPress={() => saveComment(item.submissionId)} variant="secondary" />
              ) : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {(item.mine ? [] : players).map((player) => {
                  const here = player.accountId === item.guessedAccountId;
                  return (
                    <Chip
                      key={player.accountId}
                      avatar={nameOf(player)}
                      label={nameOf(player)}
                      selected={here}
                      taken={!here && guessedIds.has(player.accountId)}
                      onPress={() => (here ? unguess(item.submissionId) : guess(item.submissionId, player.accountId))}
                    />
                  );
                })}
              </View>
            </JCard>
          )}
        />
      </Screen>
    </ResourceGate>
  );
}
