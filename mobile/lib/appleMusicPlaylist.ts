import { Platform } from 'react-native';
import { appleMusicState, appleMusicUserToken, developerToken, linkAppleMusic, markAppleMusicExpired } from './appleMusic';
import type { Api } from './client';

// The client writes the playlist into the player's own library with their Music User Token; the
// server only holds the matched track ids and remembers the result (#207).

export type AddResult =
  | { ok: true; libraryPlaylistId: string; existing: boolean; name: string }
  | { ok: false; error: string };

const GENERIC = "Couldn't add the playlist to Apple Music. Try again.";
// #73: don't assert a missing subscription, Apple doesn't say why.
const FORBIDDEN = "Apple wouldn't save the playlist. A missing Apple Music subscription is the likely cause.";

type Created = { ok: true; id: string } | { ok: false; status: number };

async function createPlaylist(userToken: string, dev: string, name: string, trackIds: string[]): Promise<Created> {
  try {
    const res = await fetch('https://api.music.apple.com/v1/me/library/playlists', {
      method: 'POST',
      headers: { Authorization: `Bearer ${dev}`, 'Music-User-Token': userToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        attributes: { name },
        relationships: { tracks: { data: trackIds.map((id) => ({ id, type: 'songs' })) } },
      }),
    });
    if (!res.ok) return { ok: false, status: res.status };
    const id = ((await res.json()) as { data?: { id: string }[] }).data?.[0]?.id;
    return id ? { ok: true, id } : { ok: false, status: 0 };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** Writes `trackIds` into the player's library as a new playlist, linking or reconnecting Apple Music as needed. */
export async function writeApplePlaylist(api: Api, name: string, trackIds: string[]): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const link = async () => {
    const linked = await linkAppleMusic(api);
    return linked.ok ? null : linked.error;
  };
  if ((await appleMusicState()) !== 'linked') {
    const error = await link();
    if (error) return { ok: false, error };
  }

  const dev = await developerToken(api);
  if (!dev.ok) return { ok: false, error: dev.error };
  let created = await createPlaylist((await appleMusicUserToken())!, dev.data.token, name, trackIds);
  if (!created.ok && created.status === 401) {
    await markAppleMusicExpired();
    const error = await link();
    if (error) return { ok: false, error };
    created = await createPlaylist((await appleMusicUserToken())!, dev.data.token, name, trackIds);
  }
  if (!created.ok) return { ok: false, error: created.status === 403 ? FORBIDDEN : GENERIC };
  return { ok: true, id: created.id };
}

/**
 * Creates the round's playlist in the player's Apple Music library. A stored one is returned
 * as-is (`existing`) unless `again`, so a second tap can't duplicate. A missing/expired link
 * reconnects inline; a 401 reconnects and retries once; a 403 is not retried.
 */
export async function addToAppleMusic(api: Api, roundId: string, again = false): Promise<AddResult> {
  const info = await api<{ trackIds: string[]; name: string; libraryPlaylistId: string | null }>(`/rounds/${roundId}/apple-playlist`, { fallback: GENERIC });
  if (!info.ok) return { ok: false, error: info.error };
  if (info.data.libraryPlaylistId && !again) return { ok: true, libraryPlaylistId: info.data.libraryPlaylistId, existing: true, name: info.data.name };
  if (info.data.trackIds.length === 0) return { ok: false, error: "None of this round's tracks were found on Apple Music." };

  const made = await writeApplePlaylist(api, info.data.name, info.data.trackIds);
  if (!made.ok) return made;
  const created = made;

  // If recording fails the playlist still exists; only the duplicate guard is lost.
  await api(`/rounds/${roundId}/apple-playlist`, { method: 'PUT', body: { libraryPlaylistId: created.id } });
  return { ok: true, libraryPlaylistId: created.id, existing: false, name: info.data.name };
}

/**
 * Where "Open in Apple Music" goes. Neither the Music app nor music.apple.com can resolve a library playlist id
 * created through the API ("Item Not Available" on iOS, "resource not found" on Mac), and the API can't give the
 * playlist a public `pl.u-` id (probed: hasCatalog stays false, PATCH isPublic is refused). iOS has no per-playlist
 * library deep link, so it opens the Music app on the library, where the new playlist is the newest entry. Elsewhere
 * Apple's beta host (not claimed by the app) opens the playlist itself in the browser.
 */
// ponytail: iOS lands on the library, not the playlist. Upgrade to a catalog link if Apple ever lets the API publish one.
export const appleLibraryPlaylistUrl = (id: string) =>
  Platform.OS === 'ios' ? 'music://music.apple.com/library' : `https://beta.music.apple.com/library/playlist/${id}`;
