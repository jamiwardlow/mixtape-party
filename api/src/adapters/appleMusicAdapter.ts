import { createPrivateKey, sign } from 'node:crypto';
import { isSameRecording, parseDurationMs, searchTitle } from './trackIdentity.js';
import {
  ServiceUnavailableError,
  type MusicServiceAdapter,
  type PlaybackLaunchHandle,
  type SubmissionRequest,
  type SubmissionResolution,
  type TrackRef,
  type TrackResult,
} from './types.js';

const API_BASE = 'https://api.music.apple.com/v1';
const REQUEST_TIMEOUT_MS = 5000;
// ponytail: one fixed storefront; match/search results differ per country. Add a per-season storefront if that bites.
const STOREFRONT = 'us';
const TOKEN_TTL_S = 60 * 60; // Apple allows up to 6 months; an hour keeps a leaked token short-lived.
const TOKEN_REFRESH_MARGIN_S = 60;

export interface AppleMusicConfig {
  teamId: string;
  keyId: string;
  /** The MusicKit .p8 contents, real newlines. */
  privateKey: string;
}

/** GETs `path` under the catalog API with the developer token. Injectable so tests need no Apple. */
export type AppleTransport = (path: string, developerToken: string) => Promise<unknown>;

const fetchTransport: AppleTransport = async (path, developerToken) => {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${developerToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new ServiceUnavailableError('apple_music', 'apple music is unreachable', { cause: err });
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new ServiceUnavailableError('apple_music', `apple music ${path} failed: ${res.status} ${detail.slice(0, 600)}`);
  }
  try {
    return await res.json();
  } catch (err) {
    throw new ServiceUnavailableError('apple_music', 'apple music returned an unreadable response', { cause: err });
  }
};

interface SongsResponseShape {
  results?: {
    songs?: {
      data?: Array<{
        id?: string;
        attributes?: { name?: string; artistName?: string; isrc?: string; durationInMillis?: number; url?: string };
      }>;
    };
  };
}

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');

/** The MusicKit developer token: an ES256 JWT signed with the .p8 key. */
export function signDeveloperToken(config: AppleMusicConfig, nowS = Math.floor(Date.now() / 1000)): string {
  const input = `${b64({ alg: 'ES256', kid: config.keyId })}.${b64({ iss: config.teamId, iat: nowS, exp: nowS + TOKEN_TTL_S })}`;
  // ieee-p1363 = the raw r||s signature JWS requires, not Node's default DER.
  const signature = sign('sha256', Buffer.from(input), { key: createPrivateKey(config.privateKey), dsaEncoding: 'ieee-p1363' });
  return `${input}.${signature.toString('base64url')}`;
}

/**
 * Apple Music catalog, server credentials only: no Music User Token. A fallback search source and an
 * export target, never playback: Apple previews may not be used on the guess screen (#247), so
 * {@link getPreviewUrl} is null for good. Unconfigured (no key) every call raises
 * {@link ServiceUnavailableError}, like any other outage.
 */
export class AppleMusicAdapter implements MusicServiceAdapter {
  readonly service = 'apple_music' as const;
  // ponytail: no playlist can be built without a user token, so nothing exports to Apple yet.
  readonly exportable = false;

  private token?: { value: string; expiresAtS: number };

  constructor(
    private readonly config: AppleMusicConfig | null,
    private readonly transport: AppleTransport = fetchTransport,
  ) {}

  /** The signed MusicKit developer token; the app needs it for the device's own Music User Token request (#242). */
  developerToken(): string {
    if (!this.config) throw new ServiceUnavailableError('apple_music', 'apple music is not configured');
    const nowS = Math.floor(Date.now() / 1000);
    if (!this.token || this.token.expiresAtS - TOKEN_REFRESH_MARGIN_S <= nowS) {
      this.token = { value: signDeveloperToken(this.config, nowS), expiresAtS: nowS + TOKEN_TTL_S };
    }
    return this.token.value;
  }

  async search(query: string): Promise<TrackResult[]> {
    const path = `/catalog/${STOREFRONT}/search?types=songs&limit=10&term=${encodeURIComponent(query)}`;
    const body = (await this.transport(path, this.developerToken())) as SongsResponseShape;
    // No `songs` key is a normal empty result for a query nothing matches; a missing `results` is drift.
    if (!body?.results) {
      throw new ServiceUnavailableError('apple_music', 'apple music search response was not shaped as expected');
    }
    return (body.results.songs?.data ?? []).flatMap((song) => {
      const a = song.attributes;
      if (!song.id || !a?.name || !a.artistName) return [];
      return [
        {
          externalId: song.id,
          title: a.name,
          artist: a.artistName,
          ...(a.isrc && { isrc: a.isrc }),
          ...(a.durationInMillis !== undefined && { durationMs: a.durationInMillis }),
          ...(a.url && { pageUrl: a.url }),
          service: this.service,
        },
      ];
    });
  }

  /**
   * The first search hit that is verifiably the same recording, else null. Text search: YTM and Bandcamp carry no ISRC.
   * Apple returns nothing for a long "title artist" query ("… Jan DeGaetani w/ The Contemporary Chamber Ensemble"), so retry on the title alone.
   * Both search without remaster/feat. tags: "10:15 Saturday Night (2005 Remaster)" finds nothing, Apple's title has no tag.
   */
  async match(track: TrackRef | TrackResult): Promise<TrackResult | null> {
    const sameId = (hit: TrackResult) => 'externalId' in track && track.service === this.service && hit.externalId === track.externalId;
    const title = searchTitle(track.title);
    for (const query of [`${title} ${track.artist}`, title]) {
      const found = (await this.search(query)).find((hit) => sameId(hit) || isSameRecording(track, hit));
      if (found) return found;
    }
    return null;
  }

  /** Catalog song ids are numeric strings. */
  isTrackId(externalId: string): boolean {
    return /^\d{1,20}$/.test(externalId);
  }

  async resolveSubmission({ externalId, title, artist, isrc, durationMs: rawDuration }: SubmissionRequest): Promise<SubmissionResolution> {
    if (
      typeof externalId !== 'string' ||
      typeof title !== 'string' ||
      typeof artist !== 'string' ||
      (isrc !== undefined && isrc !== null && typeof isrc !== 'string')
    ) {
      return { status: 400, error: 'externalId, title, and artist are required' };
    }
    const durationMs = parseDurationMs(rawDuration);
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

  /** ponytail: Apple's artwork url comes only in the catalog response and nothing stores it, so no thumbnail until a column does. */
  thumbnailUrl(): string | null {
    return null;
  }

  async getPlaybackLaunchHandle(track: TrackResult): Promise<PlaybackLaunchHandle> {
    const webUrl = track.pageUrl ?? `https://music.apple.com/${STOREFRONT}/song/${track.externalId}`;
    return { service: this.service, deepLink: webUrl, webUrl };
  }

  /** Never: previews may not be played on the guess screen (#247). */
  async getPreviewUrl(): Promise<string | null> {
    return null;
  }
}
