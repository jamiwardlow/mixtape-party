import {
  ServiceUnavailableError,
  type MusicServiceAdapter,
  type PlaybackLaunchHandle,
  type SubmissionRequest,
  type SubmissionResolution,
  type TrackResult,
} from './types.js';

/**
 * Bandcamp's public oEmbed endpoint (`/api/oembed`) now answers HTTP 200 with
 * `{"error":true,"error_message":"bad version"}` for every URL, and there is no replacement: every
 * `/api/oembed/<n>/<fn>` spelling answers `"bad function"` and track pages carry no
 * `application/json+oembed` discovery link (#59). So we read the track/album page itself.
 *
 * Every Bandcamp track/album page embeds a `data-tralbum` attribute holding an HTML-entity-encoded
 * JSON blob with the id, item type, artist and title. It is the only source present on every page
 * shape we tried — `og:video` and `twitter:player` carry the player id but are both absent on
 * tracks with no streamable audio.
 */
const TRALBUM_PATTERN = /data-tralbum="([^"]*)"/;
const ENTITIES: Record<string, string> = { quot: '"', amp: '&', apos: "'", lt: '<', gt: '>' };

/**
 * Decodes the HTML entities Bandcamp escapes the attribute with. Single-pass, so an encoded
 * `&amp;quot;` can't decode twice into a quote that breaks the JSON. Titles carrying an apostrophe
 * or an accent are common, and Bandcamp escapes those as numeric refs in either base.
 */
function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(?:([a-zA-Z]+)|#(\d+)|#[xX]([0-9a-fA-F]+));/g,
    (match, name: string | undefined, decimal: string | undefined, hex: string | undefined) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? match;
      return String.fromCodePoint(parseInt(decimal ?? hex ?? '', decimal ? 10 : 16));
    },
  );
}

interface TralbumData {
  id?: number;
  item_type?: string;
  art_id?: number;
  artist?: string;
  current?: { title?: string };
  trackinfo?: { track_id?: number; track_num?: number; title?: string }[];
}

/** A pasted link to a whole album: not a pickable track, so the player is told rather than shown "invalid". */
export class AlbumLinkError extends Error {}
const ALBUM_MESSAGE = 'That looks like a whole album. Open the track you want and paste its link instead.';

const BANDCAMP_ID = /^(track|album)=(\d{1,20})$/;

/**
 * Resolves a pasted Bandcamp track/album URL by reading the page — Bandcamp has no
 * search/discovery API, so submission is link-paste only (no `search`/`match`/playlist ops), and
 * its tracks stay out of playlist export since there's no catalog id to match elsewhere.
 */
export class BandcampAdapter implements MusicServiceAdapter {
  readonly service = 'bandcamp' as const;
  readonly exportable = false;

  isTrackId(externalId: string): boolean {
    return BANDCAMP_ID.test(externalId);
  }

  async resolveSubmission(request: SubmissionRequest): Promise<SubmissionResolution> {
    const { url, externalId, title, artist, artId } = request;
    if (typeof url !== 'string') {
      // Bandcamp bot-walls our server, so a device that read the page itself may send what it found
      // (externalId/title/artist/artId) instead of the url. Only shape and length are checked: the
      // worst a lying client can do is put a wrong label on its own submission.
      const clientResolved =
        typeof externalId === 'string' &&
        this.isTrackId(externalId) &&
        typeof title === 'string' &&
        typeof artist === 'string' &&
        title.trim() !== '' &&
        artist.trim() !== '' &&
        title.length <= 300 &&
        artist.length <= 300 &&
        (artId === undefined || artId === null || (Number.isSafeInteger(artId) && (artId as number) >= 0));
      if (!clientResolved) return { status: 400, error: 'url is required' };
      if (externalId.startsWith('album=')) return { status: 400, error: ALBUM_MESSAGE };
      return {
        track: {
          externalId,
          title,
          artist,
          service: this.service,
          artId: (artId as number | null | undefined) ?? undefined,
          pageUrl: validPageUrl(request.pageUrl),
        },
      };
    }
    let track: TrackResult | null;
    try {
      track = await this.submit(url);
    } catch (err) {
      if (err instanceof AlbumLinkError) return { status: 400, error: ALBUM_MESSAGE };
      if (err instanceof ServiceUnavailableError) return { status: 503, error: 'bandcamp unavailable' };
      throw err;
    }
    return track ? { track } : { status: 400, error: 'could not resolve that bandcamp url' };
  }

  /** Needs the art_id stored at submit time, so tracks submitted before that column existed have none. */
  thumbnailUrl(track: TrackResult): string | null {
    return track.artId ? `https://f4.bcbits.com/img/a${track.artId}_9.jpg` : null;
  }

  /** This server is bot-walled, so when it can't resolve a preview the client may read the embed itself. */
  previewFallback(track: TrackResult): Record<string, string> {
    return { bandcampEmbedId: track.externalId };
  }

  async submit(url: string): Promise<TrackResult | null> {
    // The track page is bot-walled for datacenter IPs, so also take the Share → Embed iframe code
    // (or its player URL): the id in it is enough to read the player page, a different host.
    const embed = url.match(EMBED_PATTERN);
    if (embed) return this.submitEmbed(embed[1], embed[2]);

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (!/(^|\.)bandcamp\.com$/.test(parsed.hostname)) return null;

    let res: Response;
    try {
      res = await fetch(parsed.toString(), { signal: AbortSignal.timeout(5000) });
    } catch (err) {
      throw new ServiceUnavailableError('bandcamp', 'bandcamp is unreachable', { cause: err });
    }
    // Reading a public page (rather than an API) invites bot-blocking and rate-limiting, so
    // separate "this paste isn't a track" from "Bandcamp is refusing us": only a 404/410 means the
    // URL is genuinely not a track page. Anything else is an outage the caller must surface as
    // 503, not as a 400 telling the player their perfectly good link is invalid.
    if (!res.ok && res.status !== 404 && res.status !== 410) {
      console.error('bandcamp fetch refused', parsed.toString(), res.status, res.headers?.get('content-type'));
      throw new ServiceUnavailableError('bandcamp', `bandcamp returned HTTP ${res.status}`);
    }
    if (!res.ok) return null;

    const html = await res.text();
    // Datacenter IPs (CI runners, possibly Cloud Run) are served a 200 "Client Challenge" bot wall in
    // place of the page, which looks like a bad link unless we name it.
    if (html.includes('<title>Client Challenge</title>')) {
      console.error('bandcamp bot challenge', parsed.toString(), res.status, res.url, html.length);
      throw new ServiceUnavailableError('bandcamp', 'bandcamp served a bot challenge');
    }
    const encoded = html.match(TRALBUM_PATTERN)?.[1];
    const data = encoded ? safeParse(decodeHtmlEntities(encoded)) : null;

    const title = data?.current?.title;
    const { id, item_type: itemType, artist } = data ?? {};
    if (typeof id !== 'number' || !artist || !title || (itemType !== 'track' && itemType !== 'album')) {
      // A 200 whose markup we can't parse is the shape #59 arrived in: no error, no log line, just
      // a link rejected as invalid. The daily contract job catches it within a day; this makes an
      // intra-day break diagnosable instead of silent.
      console.error(
        'bandcamp page parse failed',
        parsed.toString(),
        res.url,
        res.headers?.get('content-type'),
        html.length,
        html.slice(0, 300).replace(/\s+/g, ' '),
      );
      return null;
    }

    const artId = typeof data?.art_id === 'number' ? data.art_id : undefined;

    // An album URL with `?t=N` points at one track; the album id alone would play track 1. N is the
    // track number, so pick that entry and use its track id.
    const wanted = itemType === 'album' ? Number(parsed.searchParams.get('t')) : NaN;
    const picked = data?.trackinfo?.find((t) => t.track_num === wanted);
    if (picked && typeof picked.track_id === 'number' && picked.title) {
      return { externalId: `track=${picked.track_id}`, title: picked.title, artist, service: this.service, artId, pageUrl: parsed.toString() };
    }

    if (itemType === 'album') throw new AlbumLinkError();
    return { externalId: `track=${id}`, title, artist, service: this.service, artId, pageUrl: parsed.toString() };
  }

  private async submitEmbed(kind: string, id: string): Promise<TrackResult | null> {
    let res: Response;
    try {
      res = await fetch(`https://bandcamp.com/EmbeddedPlayer/${kind}=${id}`, { signal: AbortSignal.timeout(5000) });
    } catch (err) {
      throw new ServiceUnavailableError('bandcamp', 'bandcamp is unreachable', { cause: err });
    }
    if (!res.ok && res.status !== 404 && res.status !== 410) {
      console.error('bandcamp embed fetch refused', kind, id, res.status);
      throw new ServiceUnavailableError('bandcamp', `bandcamp returned HTTP ${res.status}`);
    }
    if (!res.ok) return null;
    const html = await res.text();
    if (html.includes('<title>Client Challenge</title>')) {
      console.error('bandcamp embed bot challenge', kind, id, res.status, html.length);
      throw new ServiceUnavailableError('bandcamp', 'bandcamp served a bot challenge');
    }
    const encoded = html.match(PLAYER_DATA_PATTERN)?.[1];
    const data = encoded ? (safeParse(decodeHtmlEntities(encoded)) as EmbedData | null) : null;
    const isAlbum = kind === 'album';
    if (isAlbum) throw new AlbumLinkError();
    const title = isAlbum ? data?.album_title : data?.tracks?.[0]?.title;
    const artId = isAlbum ? data?.album_art_id : data?.tracks?.[0]?.art_id;
    if (!data?.artist || !title) return null;
    return {
      externalId: `${kind}=${id}`,
      title,
      artist: data.artist,
      service: this.service,
      artId: typeof artId === 'number' ? artId : undefined,
      pageUrl: validPageUrl(data.linkback),
    };
  }

  async getPlaybackLaunchHandle(track: TrackResult): Promise<PlaybackLaunchHandle> {
    const [, kind, id] = track.externalId.match(BANDCAMP_ID) ?? [];
    if (!kind || !id) throw new Error(`invalid bandcamp externalId: ${track.externalId}`);
    if (track.pageUrl) return { service: this.service, deepLink: track.pageUrl, webUrl: track.pageUrl };
    const webUrl = `https://player.bandcamp.com/EmbeddedPlayer/${kind}=${id}/size=large/bgcol=333333/linkcol=0f91ff/tracklist=false/artwork=small/transparent=true/`;
    return { service: this.service, deepLink: webUrl, webUrl };
  }

  async getPreviewUrl(track: TrackResult): Promise<string | null> {
    const [, kind, id] = track.externalId.match(BANDCAMP_ID) ?? [];
    if (!kind || !id) return null;
    try {
      const res = await fetch(`https://bandcamp.com/EmbeddedPlayer/${kind}=${id}`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      const html = await res.text();
      if (html.includes('<title>Client Challenge</title>')) console.error('bandcamp preview bot challenge', kind, id);
      const encoded = html.match(PLAYER_DATA_PATTERN)?.[1];
      const data = encoded ? (safeParse(decodeHtmlEntities(encoded)) as PlayerData | null) : null;
      return data?.tracks?.[0]?.file?.['mp3-128'] ?? null;
    } catch {
      return null;
    }
  }
}

/**
 * A page URL other players will be sent to, so only an https bandcamp.com address is kept.
 * ponytail: artists on a custom domain fall back to the bare player; allow-list more if it matters.
 */
export function validPageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 500) return undefined;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && /(^|\.)bandcamp\.com$/.test(u.hostname) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

const EMBED_PATTERN = /bandcamp\.com\/EmbeddedPlayer\/(track|album)=(\d{1,20})/;

interface EmbedData {
  linkback?: string;
  artist?: string;
  album_title?: string;
  album_art_id?: number | null;
  tracks?: { title?: string; art_id?: number | null }[];
}

interface PlayerData {
  tracks?: { file?: Record<string, string> | null }[];
}

/**
 * The embedded player page (the same one the playback handle points at) carries a
 * `data-player-data` blob with each track's signed `mp3-128` stream, and is addressable by the id we
 * store -- the track page isn't, since we never keep the pasted URL. For an album this is the first
 * track. Tracks with no `file` aren't streamable, so they get null.
 */
const PLAYER_DATA_PATTERN = /data-player-data="([^"]*)"/;

function safeParse(json: string): TralbumData | null {
  try {
    return JSON.parse(json) as TralbumData;
  } catch {
    return null;
  }
}
