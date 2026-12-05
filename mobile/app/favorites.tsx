// react-native's Linking, not expo-linking's: on web only this one opens a new tab.
import { router } from 'expo-router';
import { useState } from 'react';
import { Linking, View } from 'react-native';
import { appleMusicSupported } from '../lib/appleMusicAuth';
import { appleLibraryPlaylistUrl, writeApplePlaylist } from '../lib/appleMusicPlaylist';
import { useApi, useResource } from '../lib/client';
import { FavoritesList, type Favorite } from '../lib/FavoritesList';
import { submissionPreviewPath, usePreview } from '../lib/preview';
import { useProfile } from '../lib/profile';
import { playbackHref } from '../lib/rounds';
import { BodyText, ErrorNote, JCard, Label, ReelSpinner, Screen, TapeButton } from '../lib/ui';

interface Skipped {
  submissionId: string;
  title: string;
  artist: string;
  playback: { deepLink: string; webUrl?: string };
}

interface ExportLeg {
  status: 'ok' | 'no_matches' | 'failed';
  playlistUrl: string | null;
  playlistExternalId?: string | null;
  skipped: Skipped[];
}

export default function Favorites() {
  const api = useApi();
  // "Open my playlist in": Apple Music only where it can be written (needs MusicKit); anything else keeps YouTube Music.
  const apple = useProfile().profile?.listenOn === 'apple_music' && appleMusicSupported;
  const service = apple ? 'apple_music' : 'youtube_music';
  const serviceName = apple ? 'Apple Music' : 'YouTube Music';
  const [applePlaylistId, setApplePlaylistId] = useState<string | null>(null);
  const { data, status, setData } = useResource<{ favorites: Favorite[]; playlistUrl: string | null; appleLibraryPlaylistId?: string | null }>('/favorites', '');
  const favorites = data?.favorites ?? null;
  const [actionError, setError] = useState<string | null>(null);
  const error =
    actionError ?? (status === null ? null : status === 0 ? "Couldn't reach the server. Try again." : "Couldn't load your favorites.");
  const [exportedUrl, setExportedUrl] = useState<string | null>(null);
  const appleId = applePlaylistId ?? data?.appleLibraryPlaylistId ?? null;
  const playlistUrl = apple ? (appleId ? appleLibraryPlaylistUrl(appleId) : null) : (exportedUrl ?? data?.playlistUrl ?? null);
  const [exportLeg, setExportLeg] = useState<ExportLeg | null>(null);
  const [exporting, setExporting] = useState(false);
  // /favorites carries no playback link, so a track with no preview just says so.
  const { playingId, unavailableId: noPreview, toggle } = usePreview(submissionPreviewPath, null);

  async function unfavorite(submissionId: string) {
    setError(null);
    const { ok } = await api(`/submissions/${submissionId}/favorite`, { method: 'POST' });
    if (ok) setData((d) => ({ ...d, favorites: d.favorites.filter((f) => f.submissionId !== submissionId) }));
    else setError("Couldn't update your favorite. Try again.");
  }

  async function exportFavorites() {
    setError(null);
    setExporting(true);
    const res = await api<{ services?: Array<ExportLeg & { service: string }> }>('/favorites/export', { method: 'POST' });
    const leg = res.ok ? res.data.services?.find((l) => l.service === service) : undefined;
    if (!leg) {
      setExporting(false);
      return setError("Couldn't export your favorites. Try again.");
    }
    setExportLeg(leg);
    if (apple) {
      if (leg.status === 'ok' && leg.playlistExternalId) {
        const made = await writeApplePlaylist(api, 'Mixtape Party favorites', leg.playlistExternalId.split(','));
        if (made.ok) {
          setApplePlaylistId(made.id);
          // If recording fails the playlist still exists; only the after-reload link is lost.
          await api('/favorites/apple-playlist', { method: 'PUT', body: { libraryPlaylistId: made.id } });
        } else setError(made.error);
      }
    } else if (leg.playlistUrl) setExportedUrl(leg.playlistUrl);
    setExporting(false);
  }

  const exportNote =
    exportLeg?.status === 'no_matches'
      ? `None of your favorites were on ${serviceName}.`
      : exportLeg?.status === 'failed'
        ? `Couldn’t build the ${serviceName} playlist this time. Try exporting again.`
        : null;

  return (
    <Screen label="Favorites">
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {favorites && favorites.length > 0 ? (
        <JCard>
          <Label>{serviceName}</Label>
          <TapeButton
            title={playlistUrl ? (apple ? 'Not there? Export again' : 'Export again') : `Export to ${serviceName}`}
            onPress={exportFavorites}
            disabled={exporting}
            variant="secondary"
          />
          {playlistUrl ? (
            <>
              <TapeButton title="Open playlist" onPress={() => Linking.openURL(playlistUrl)} variant="secondary" />
              <Label>Removing a favorite does not remove it from an exported playlist.</Label>
            </>
          ) : null}
          {exportNote ? <Label>{exportNote}</Label> : null}
          {exportLeg?.skipped.map((s) => (
            <View key={s.submissionId} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <BodyText>
                {s.title} — {s.artist}
              </BodyText>
              <TapeButton title="Open track" onPress={() => Linking.openURL(playbackHref(s.playback))} variant="secondary" />
            </View>
          ))}
        </JCard>
      ) : null}
      {favorites === null ? (
        error ? null : <ReelSpinner />
      ) : (
        <FavoritesList
          editable
          favorites={favorites}
          empty="No favorites yet. Tap the heart on a track on a round's results screen to save it here."
          playingId={playingId}
          noPreview={noPreview}
          onPlay={toggle}
          onUnfavorite={unfavorite}
        />
      )}
      <TapeButton title="Back" onPress={() => router.back()} variant="secondary" />
    </Screen>
  );
}
