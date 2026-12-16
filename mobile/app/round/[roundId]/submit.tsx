import { router, useLocalSearchParams } from 'expo-router';
import { Fragment, useCallback, useEffect, useState } from 'react';
import { ScrollView, Platform, Text, View } from 'react-native';
import { submissionPreviewPath, usePreview } from '../../../lib/preview';
import { resolveBandcampUrl } from '../../../lib/bandcamp';
import { useApi } from '../../../lib/client';
import { useSession } from '../../../lib/session';
import { useTheme } from '../../../lib/theme';
import { playbackHref, type MySubmission, type Playback, type RoundOverview } from '../../../lib/rounds';
import { BodyText, ErrorNote, JCard, Label, ReelSpinner, Screen, ServiceBadge, Sprocket, TapeButton, TapeInput, TrackRow } from '../../../lib/ui';

interface TrackResult {
  externalId: string;
  service: string;
  title: string;
  artist: string;
  isrc?: string;
  durationMs?: number;
  thumbnailUrl?: string | null;
  playback: Playback;
  /** Apple Music fallback: no clip for the guess screen. */
  noAudio?: boolean;
}

// "Dreams (Live 1977)" -> "live": the one word that tells two same-titled versions apart.
const VERSION = /[(\[]\s*(live|remaster(?:ed)?|acoustic|remix|demo|instrumental|radio edit|extended|deluxe)\b/i;
function detail(r: TrackResult) {
  const mins = r.durationMs ? `${Math.floor(r.durationMs / 60000)}:${String(Math.floor(r.durationMs / 1000) % 60).padStart(2, '0')}` : null;
  const version = r.title.match(VERSION)?.[1].toLowerCase();
  return [r.artist, mins, version].filter(Boolean).join(' · ');
}

const isLink = (q: string) => /^https?:\/\//i.test(q.trim());
const LINK_HINT = 'Paste a YouTube Music or Bandcamp link, or search for the song.';

/** Which service a pasted link goes to; null when we can't take it. ponytail: host rules mirror parseVideoId in the api; share them if they drift. Anything else may be an artist's own Bandcamp domain, so the server decides. */
export function linkService(q: string): 'youtube_music' | 'bandcamp' | null {
  let host: string;
  try {
    host = new URL(q.trim()).hostname.replace(/^(www|m)\./, '');
  } catch {
    return null;
  }
  if (/(^|\.)apple\.com$/.test(host)) return null;
  return host === 'youtu.be' || /(^|\.)youtube\.com$/.test(host) ? 'youtube_music' : 'bandcamp';
}

export default function SubmitTrack() {
  const { roundId, edit } = useLocalSearchParams<{ roundId: string; edit?: string }>();
  const { token } = useSession();
  const api = useApi();
  const t = useTheme();
  // "Change" on the Your pick card brings the search back.
  const [changing, setChanging] = useState(false);
  const [query, setQuery] = useState('');
  const [degraded, setDegraded] = useState(false);
  const [comment, setComment] = useState('');
  const [results, setResults] = useState<TrackResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [current, setCurrent] = useState<MySubmission | null>(null);
  const [commentSaved, setCommentSaved] = useState(false);
  const [theme, setTheme] = useState<string | null>(null);

  // Editing: show the track already in, and start the comment box from what is saved.
  async function loadCurrent(withTrack = true) {
    const res = await api<RoundOverview>(`/rounds/${roundId}/overview`);
    if (!res.ok) return;
    const { round } = res.data;
    setTheme(round.theme ?? null);
    const mine = round.you.submission;
    if (!withTrack || !mine) return;
    setCurrent(mine);
    setComment(mine.comment ?? '');
  }
  useEffect(() => {
    if (token) loadCurrent(!!edit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit, token, roundId]);
  // Your own track previews before guessing opens; with no preview it opens in its service.
  const { playingId, toggle } = usePreview(submissionPreviewPath, current && [current]);
  // Already has a track in this round (the entry screens say so), or has just sent one.
  const link = linkService(query);
  const title = edit || submitted ? 'Edit your track' : 'Submit your track';

  // Search results have no submission id yet: previews are keyed by externalId and resolved from the result itself.
  const resultPreviewPath = useCallback(
    (externalId: string) => {
      const r = results.find((x) => x.externalId === externalId);
      const q = new URLSearchParams({ externalId, title: r?.title ?? '', artist: r?.artist ?? '', ...(r?.isrc ? { isrc: r.isrc } : {}) });
      return `/search/preview?${q}`;
    },
    [results],
  );
  const resultPreview = usePreview(
    resultPreviewPath,
    results.map((r) => ({ submissionId: r.externalId, playback: r.playback })),
  );

  // One box: type and it searches; paste a link and it offers that link instead.
  useEffect(() => {
    const q = query.trim();
    if (!q || isLink(q)) {
      setResults([]);
      setSearched(false);
      setDegraded(false);
      return;
    }
    let stale = false;
    const timer = setTimeout(async () => {
      setSearching(true);
      setError(null);
      const res = await api<{ results: TrackResult[]; degraded?: boolean }>(`/search?q=${encodeURIComponent(q)}`);
      if (stale) return;
      setSearching(false);
      setSearched(true);
      setResults(res.ok ? res.data.results : []);
      setDegraded(res.ok && !!res.data.degraded);
      if (!res.ok) setError('Search unavailable right now');
    }, 350);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  async function saveComment() {
    setSubmitting(true);
    setError(null);
    setCommentSaved(false);
    const res = await api(`/rounds/${roundId}/submissions/mine`, { method: 'PATCH', body: { comment }, fallback: 'Could not save your comment' });
    setSubmitting(false);
    if (res.ok) setCommentSaved(true);
    else setError(res.error);
  }

  async function submitTrack(service: string, body: Record<string, unknown>) {
    setSubmitting(true);
    setError(null);
    try {
      const post = (extra: Record<string, unknown>) =>
        api(`/rounds/${roundId}/submissions`, { method: 'POST', body: { service, comment, ...extra }, fallback: 'Could not submit that track' });
      let res = await post(body);
      // Bandcamp blocks our server's fetch; a native device isn't blocked (web can't: CORS), so read
      // the page here and send what it says.
      if (!res.ok && res.status === 503 && service === 'bandcamp' && Platform.OS !== 'web' && typeof body.url === 'string') {
        const resolved = await resolveBandcampUrl(body.url);
        if (resolved) res = await post({ ...resolved });
      }
      if (!res.ok && res.status === 503 && service === 'bandcamp') {
        setError('Bandcamp blocked that link. On the track page tap Share → Embed, then paste the embed code here instead.');
        return;
      }
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setSubmitted(true);
      setChanging(false);
      setResults([]);
      setQuery('');
      setCommentSaved(false);
      await loadCurrent();
    } finally {
      setSubmitting(false);
    }
  }

  const commentField = (
    <>
        <TapeInput
          placeholder="Add a comment (optional) — hidden until results"
          value={comment}
          onChangeText={(text) => {
            setComment(text);
            setCommentSaved(false);
          }}
          maxLength={500}
          multiline
        />
        {current && (
          <TapeButton title={commentSaved ? 'Saved' : 'Save'} onPress={saveComment} disabled={submitting} variant="secondary" />
        )}
    </>
  );

  return (
    <Screen label={title} back={{ label: 'Back', onPress: () => (router.canGoBack() ? router.back() : router.replace({ pathname: '/round/[roundId]', params: { roundId } })) }}>
      <ScrollView style={{ margin: -6 }} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12, padding: 6 }} showsVerticalScrollIndicator={false}>
      {theme && (
        <JCard>
          <Label>Theme</Label>
          <BodyText testID="round-theme">{theme}</BodyText>
        </JCard>
      )}
      {current && !changing && (
        <>
          <Text accessibilityRole="header" style={{ color: t.ink, fontFamily: t.font.display, fontSize: 24 }}>Your pick</Text>
          <JCard>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <ServiceBadge service={current.service} />
              <TapeButton title="Change" onPress={() => setChanging(true)} variant="secondary" />
            </View>
            <TrackRow
              testID="current-track"
              stacked
              thumbnailUrl={current.thumbnailUrl}
              title={current.title}
              artist={current.artist}
              href={playbackHref(current.playback)}
              playing={playingId === current.submissionId}
              onPlay={() => toggle(current.submissionId)}
            />
          </JCard>
          {commentField}
        </>
      )}
      {(!current || changing) && (
        <>
      {changing && <TapeButton title="Keep my pick" onPress={() => setChanging(false)} variant="secondary" />}
      <TapeInput placeholder="Song or link" value={query} onChangeText={setQuery} />
      {commentField}
      {searching && <ReelSpinner />}
      {isLink(query) &&
        (link ? (
          <TapeButton title={submitting ? 'Submitting…' : 'Submit this link'} onPress={() => submitTrack(link, { url: query.trim() })} disabled={submitting} />
        ) : (
          <ErrorNote>{LINK_HINT}</ErrorNote>
        ))}
      {results[0]?.noAudio && (
        <BodyText style={{ opacity: 0.8, fontSize: 13 }}>
          {degraded
            ? 'YouTube Music isn’t responding right now, so these results are from Apple Music and have no audio clip. Try again in a minute for playable results.'
            : 'Not found on YouTube Music, so these results are from Apple Music. Players will see the title and artist but can’t hear a clip.'}
        </BodyText>
      )}
      {results.map((item, i) => (
        <Fragment key={item.externalId}>
          {i > 0 && <Sprocket />}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}>
            <TrackRow
              testID="result-text"
              thumbnailUrl={item.thumbnailUrl}
              title={item.title}
              artist={detail(item)}
              href={playbackHref(item.playback)}
              playing={resultPreview.playingId === item.externalId}
              onPlay={item.noAudio ? undefined : () => resultPreview.toggle(item.externalId)}
              stacked
              style={{ minWidth: 0 }}
            />
            <View style={{ flexShrink: 0 }}>
              <TapeButton
                title={submitting ? '…' : 'Submit'}
                disabled={submitting}
                onPress={() => submitTrack(item.service, { externalId: item.externalId, title: item.title, artist: item.artist, isrc: item.isrc, durationMs: item.durationMs })}
              />
            </View>
          </View>
          {item.noAudio ? <BodyText style={{ opacity: 0.6, fontSize: 12 }}>No audio clip</BodyText> : null}
        </Fragment>
      ))}
      {searched && !searching && results.length === 0 && !error && (
        <BodyText>Nothing found. Paste a link from Bandcamp or YouTube Music instead.</BodyText>
      )}
        </>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      </ScrollView>
    </Screen>
  );
}
