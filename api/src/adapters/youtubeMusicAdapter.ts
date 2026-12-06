import { findDeezerPreview } from './deezerPreview.js';
import { isSameRecording, parseDurationMs } from './trackIdentity.js';
import {
  ServiceUnavailableError,
  type MusicServiceAdapter,
  type PlaybackLaunchHandle,
  type SubmissionRequest,
  type SubmissionResolution,
  type TrackRef,
  type TrackResult,
} from './types.js';

const ORIGIN = 'https://music.youtube.com';
const API_BASE = `${ORIGIN}/youtubei/v1`;
// Public innertube key used by the YouTube Music web client (not a secret; embedded in every page load).
const INNERTUBE_KEY = 'AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30';
const CLIENT_CONTEXT = { client: { clientName: 'WEB_REMIX', clientVersion: '1.20240101.01.00' } };
const REQUEST_TIMEOUT_MS = 5000;

interface SongRun {
  text: string;
}
interface MusicResponsiveListItemRenderer {
  // Not a top-level `videoId`: YouTube Music moved it under playlistItemData. A renderer without
  // one is a non-track row (an album or artist shelf entry), which search drops.
  playlistItemData?: { videoId: string };
  flexColumns: Array<{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: SongRun[] } } }>;
}
interface SearchResponseShape {
  contents?: {
    tabbedSearchResultsRenderer?: {
      tabs: Array<{
        tabRenderer: {
          content: {
            sectionListRenderer: {
              contents: Array<{
                musicShelfRenderer?: {
                  contents: Array<{ musicResponsiveListItemRenderer: MusicResponsiveListItemRenderer }>;
                };
              }>;
            };
          };
        };
      }>;
    };
  };
}

export const LINK_HINT = 'Paste a YouTube Music or Bandcamp link, or search for the song.';

/** The video id in a YouTube / YouTube Music watch link (`watch?v=`, `youtu.be/`, `shorts/`), else null. */
export function parseVideoId(link: string): string | null {
  let u: URL;
  try {
    u = new URL(link.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  const id = host === 'youtu.be' ? u.pathname.split('/')[1] : host === 'youtube.com' ? (u.searchParams.get('v') ?? u.pathname.match(/^\/shorts\/([^/]+)/)?.[1]) : undefined;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** "6:47" or "1:02:03" → milliseconds; anything else (an album name, a view count) → undefined. */
function parseDuration(text: string | undefined): number | undefined {
  if (!text || !/^\d+(?::\d{2})+$/.test(text)) return undefined;
  return text.split(':').reduce((total, part) => total * 60 + Number(part), 0) * 1000;
}

/**
 * Every innertube call routes through here: it normalizes any failure (network error, bad status,
 * unparseable body) into a {@link ServiceUnavailableError}.
 */
async function innertubePost(endpoint: string, body: Record<string, unknown>): Promise<unknown> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };

  let res: Response;
  try {
    res = await fetch(`${API_BASE}/${endpoint}?key=${INNERTUBE_KEY}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ context: CLIENT_CONTEXT, ...body }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new ServiceUnavailableError('youtube_music', 'youtube music is unreachable', { cause: err });
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new ServiceUnavailableError(
      'youtube_music',
      `youtube music ${endpoint} failed: ${res.status} ${detail.slice(0, 600)}`,
    );
  }
  try {
    return await res.json();
  } catch (err) {
    throw new ServiceUnavailableError('youtube_music', 'youtube music returned an unreadable response', {
      cause: err,
    });
  }
}

/**
 * Real YouTube Music integration via its unofficial "innertube" web-client API — there is no
 * official Google API for YouTube Music search. Unauthenticated and undocumented, so
 * every request routes through {@link innertubePost}, and a response that doesn't match the shape
 * this adapter expects is raised as a {@link ServiceUnavailableError} rather than left to produce
 * garbage results or a hung request.
 */
export class YouTubeMusicAdapter implements MusicServiceAdapter {
  readonly service = 'youtube_music' as const;
  readonly exportable = true;

  async search(query: string): Promise<TrackResult[]> {
    const body = (await innertubePost('search', {
      query,
      params: 'EgWKAQIIAWoKEAMQBBAJEAoQBQ%3D%3D', // filter: songs only
    })) as SearchResponseShape;

    const sections = body.contents?.tabbedSearchResultsRenderer?.tabs[0]?.tabRenderer.content.sectionListRenderer
      .contents;
    if (!sections) {
      throw new ServiceUnavailableError('youtube_music', 'youtube music search response was not shaped as expected');
    }

    const items = sections.flatMap((section) => section.musicShelfRenderer?.contents ?? []);
    return items
      .map((item) => item.musicResponsiveListItemRenderer)
      .filter((renderer): renderer is MusicResponsiveListItemRenderer & { playlistItemData: { videoId: string } } =>
        Boolean(renderer.playlistItemData?.videoId),
      )
      .map((renderer) => {
        // "artist • album • m:ss", each segment its own run; the duration is the last one.
        const details = renderer.flexColumns[1]?.musicResponsiveListItemFlexColumnRenderer.text.runs ?? [];
        const durationMs = parseDuration(details.at(-1)?.text);
        return {
          externalId: renderer.playlistItemData.videoId,
          title: renderer.flexColumns[0]?.musicResponsiveListItemFlexColumnRenderer.text.runs[0]?.text ?? '',
          artist: details[0]?.text ?? '',
          ...(durationMs !== undefined && { durationMs }),
          service: this.service,
        };
      });
  }

  /**
   * The first search hit that is verifiably the same recording, else null. Searches by title and
   * artist, not ISRC: YTM never echoes an ISRC, and a search by one returns fuzzy, unrelated rows (#203).
   */
  async match(track: TrackRef | TrackResult): Promise<TrackResult | null> {
    const results = await this.search(`${track.title} ${track.artist}`);
    // A track already on this service (a submit verifying its own pick) is confirmed by finding its
    // id again, which also covers titles the rule can't compare, such as non-Latin ones.
    const sameId = (hit: TrackResult) => 'externalId' in track && track.service === this.service && hit.externalId === track.externalId;
    return results.find((hit) => sameId(hit) || isSameRecording(track, hit)) ?? null;
  }

  /** A video id is 11 url-safe base64 characters; anything else (e.g. the fake demo-season picks) makes browse/edit_playlist 400 the whole batch. */
  isTrackId(externalId: string): boolean {
    return /^[\w-]{11}$/.test(externalId);
  }

  /**
   * A comma-joined video id list (#215): YouTube builds an anonymous playlist from it on click, so
   * no account or cookie is involved. Rows exported before #215 hold a real playlist id under the
   * old shared account instead, and keep linking to it.
   * ponytail: YouTube may only queue the first ~50 ids; split into several links if a list outgrows it.
   */
  playlistUrl(playlistExternalId: string): string {
    return /^PL[\w-]{16,}$/.test(playlistExternalId)
      ? `${ORIGIN}/playlist?list=${playlistExternalId}`
      : `https://www.youtube.com/watch_videos?video_ids=${playlistExternalId}`;
  }

  /** The client picked a search result; it's stored as sent once a catalog match confirms it exists. */
  async resolveSubmission(request: SubmissionRequest): Promise<SubmissionResolution> {
    if (typeof request.url === 'string') return this.resolveLink(request.url);
    const { externalId, title, artist, isrc } = request;
    const durationMs = parseDurationMs(request.durationMs);
    if (
      typeof externalId !== 'string' ||
      typeof title !== 'string' ||
      typeof artist !== 'string' ||
      (isrc !== undefined && isrc !== null && typeof isrc !== 'string')
    ) {
      return { status: 400, error: 'externalId, title, and artist are required' };
    }
    if (durationMs === false) return { status: 400, error: 'durationMs must be a positive integer' };
    const track = { externalId, title, artist, isrc: isrc ?? undefined, ...(durationMs && { durationMs }), service: this.service };
    try {
      if (!(await this.match(track))) return { status: 400, error: 'track not found in catalog' };
    } catch (err) {
      if (err instanceof ServiceUnavailableError) return { status: 503, error: 'search unavailable' };
      throw err;
    }
    return { track };
  }

  /** A pasted link: read title and artist from the player's videoDetails (for a music track, `author` is the artist). */
  private async resolveLink(link: string): Promise<SubmissionResolution> {
    const id = parseVideoId(link);
    if (!id) return { status: 400, error: LINK_HINT };
    try {
      const body = (await innertubePost('player', { videoId: id })) as {
        videoDetails?: { videoId?: string; title?: string; author?: string };
      };
      const d = body.videoDetails;
      if (d?.videoId !== id || !d.title || !d.author) return { status: 400, error: 'could not find that video' };
      // ponytail: an upload that isn't an auto-generated "- Topic" channel gives the channel name, not the artist.
      return { track: { externalId: id, title: d.title, artist: d.author.replace(/ - Topic$/, ''), service: this.service } };
    } catch (err) {
      if (err instanceof ServiceUnavailableError) return { status: 503, error: 'youtube music unavailable' };
      throw err;
    }
  }

  thumbnailUrl(track: TrackResult): string {
    return `https://i.ytimg.com/vi/${track.externalId}/mqdefault.jpg`;
  }

  async getPlaybackLaunchHandle(track: TrackResult): Promise<PlaybackLaunchHandle> {
    return { service: this.service, deepLink: `${ORIGIN}/watch?v=${track.externalId}` };
  }

  getPreviewUrl(track: TrackResult): Promise<string | null> {
    return findDeezerPreview(track);
  }
}
