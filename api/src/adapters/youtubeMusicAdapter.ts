import { findDeezerPreview, normalize } from './deezerPreview.js';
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

/**
 * A title reduced to what identifies the recording: featured artists and remaster tags go (the catalogs
 * disagree on where they sit), every other version tag (Live, Radio Edit, 2019 Mix, …) stays (#203).
 */
function titleKey(title: string): string {
  return normalize(
    title
      .replace(/\s*[([]\s*(?:feat\.?|ft\.|featuring|with)\s[^)\]]*[)\]]/gi, '')
      .replace(/\s+-\s*(?:feat\.?|ft\.|featuring)\s[^)\]]*/gi, '')
      .replace(/\s+(?:feat\.|ft\.|featuring)\s.*$/i, '')
      // Only a tag that is nothing but a remaster: "(Live / Remastered 2011)" keeps its Live.
      .replace(/\s*[([]\s*(?:\d{4}\s+)?remaster(?:ed)?(?:\s+(?:version|\d{4}))?\s*[)\]]/gi, '')
      .replace(/\s+-\s+(?:\d{4}\s+)?remaster(?:ed)?(?:\s+(?:version|\d{4}))?\s*$/i, ''),
  );
}

/** First credited artist: "Daft Punk, Pharrell Williams & Nile Rodgers" → "daftpunk". */
const primaryArtistKey = (artist: string) => normalize(artist.split(/,|&|\s(?:feat\.?|ft\.|featuring)\s/i)[0]);

/**
 * Whether `hit` is the same recording as `track`: title (sans feat./remaster) and primary artist agree,
 * and so does the duration within 2 s. All-non-Latin names normalize to '' and never match.
 * ponytail: duration is skipped when either side lacks one (stored submissions don't carry it yet).
 */
function isSameRecording(track: TrackRef, hit: TrackResult): boolean {
  const title = titleKey(track.title);
  return (
    title !== '' &&
    title === titleKey(hit.title) &&
    primaryArtistKey(track.artist) === primaryArtistKey(hit.artist) &&
    (track.durationMs === undefined ||
      hit.durationMs === undefined ||
      Math.abs(track.durationMs - hit.durationMs) <= 2000)
  );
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

  /** A video id is 11 url-safe base64 characters; anything else (e.g. the fake demo-league picks) makes browse/edit_playlist 400 the whole batch. */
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
  async resolveSubmission({ externalId, title, artist, isrc }: SubmissionRequest): Promise<SubmissionResolution> {
    if (
      typeof externalId !== 'string' ||
      typeof title !== 'string' ||
      typeof artist !== 'string' ||
      (isrc !== undefined && isrc !== null && typeof isrc !== 'string')
    ) {
      return { status: 400, error: 'externalId, title, and artist are required' };
    }
    const track = { externalId, title, artist, isrc: isrc ?? undefined, service: this.service };
    try {
      if (!(await this.match(track))) return { status: 400, error: 'track not found in catalog' };
    } catch (err) {
      if (err instanceof ServiceUnavailableError) return { status: 503, error: 'search unavailable' };
      throw err;
    }
    return { track };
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
