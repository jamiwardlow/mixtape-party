import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlbumLinkError, BandcampAdapter } from '../bandcampAdapter.js';
import { ServiceUnavailableError } from '../types.js';

// Bandcamp's public oEmbed endpoint started answering HTTP 200 with
// `{"error":true,"error_message":"bad version"}` for every URL (#59), so `submit()` silently
// returned null and pasted links were rejected as invalid. There is no replacement endpoint, so
// the adapter reads the track/album page instead. These fixtures are trimmed captures of real
// pages: if Bandcamp changes the markup, this fails in the default suite rather than in production.
function readFixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

function stubFetch(body: string, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: status >= 200 && status < 300, status, text: async () => body }) as unknown as Response),
  );
}

const trackPage = readFixture('bandcampTrackPage.html');
const albumPage = readFixture('bandcampAlbumPage.html');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('BandcampAdapter.submit', () => {
  it('reads externalId, title and artist off a real track page', async () => {
    stubFetch(trackPage);

    const result = await new BandcampAdapter().submit('https://tycho.bandcamp.com/track/awake');

    expect(result).toEqual({
      externalId: 'track=148177487',
      title: 'Awake',
      artist: 'Tycho',
      service: 'bandcamp',
      artId: 3370493783,
      pageUrl: 'https://tycho.bandcamp.com/track/awake',
    });
  });

  it('rejects a whole-album page', async () => {
    stubFetch(albumPage);

    await expect(new BandcampAdapter().submit('https://tycho.bandcamp.com/album/awake')).rejects.toBeInstanceOf(AlbumLinkError);
  });

  it('answers 400 with a hint for an album link, pasted or device-resolved', async () => {
    stubFetch(albumPage);
    const adapter = new BandcampAdapter();

    expect(await adapter.resolveSubmission({ url: 'https://tycho.bandcamp.com/album/awake' } as never)).toMatchObject({ status: 400, error: expect.stringContaining('album') });
    expect(await adapter.resolveSubmission({ externalId: 'album=5', title: 'Awake', artist: 'Tycho' } as never)).toMatchObject({ status: 400, error: expect.stringContaining('album') });
  });

  it('resolves an album URL with ?t=N to that track, not the album', async () => {
    const blob = JSON.stringify({
      id: 9,
      item_type: 'album',
      artist: 'A',
      art_id: 5,
      current: { title: 'Album' },
      trackinfo: [
        { track_num: 1, track_id: 11, title: 'One' },
        { track_num: 2, track_id: 22, title: 'Two' },
      ],
    }).replace(/"/g, '&quot;');
    stubFetch(`<div data-tralbum="${blob}"></div>`);

    const result = await new BandcampAdapter().submit('https://a.bandcamp.com/album/x?t=2');

    expect(result).toMatchObject({ externalId: 'track=22', title: 'Two', artist: 'A', artId: 5 });
  });

  // The whole blob arrives HTML-escaped, so a title with an apostrophe or an ampersand only
  // survives if every entity Bandcamp emits decodes. `&amp;` must not decode twice, or the `&quot;`
  // it precedes turns into a quote that breaks the JSON parse.
  it('decodes named, decimal and hex entities in a title', async () => {
    const blob = JSON.stringify({
      id: 1,
      item_type: 'track',
      artist: 'Sam &amp; Dave',
      current: { title: 'Ain&#39;t It A Shame &amp;quot;live&amp;quot; &#x2014; Caf&#xe9;' },
    }).replace(/"/g, '&quot;');
    stubFetch(`<script data-tralbum="${blob}"></script>`);

    const result = await new BandcampAdapter().submit('https://x.bandcamp.com/track/y');

    expect(result?.artist).toBe('Sam & Dave');
    expect(result?.title).toBe('Ain\'t It A Shame &quot;live&quot; — Café');
  });

  // The exact shape #59 arrived in: HTTP 200, no usable payload. Must stay a rejected paste
  // (null), but now with a log line rather than in total silence.
  it('returns null for a 200 whose body carries no parseable track data', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubFetch('{"error":true,"error_message":"bad version"}');

    expect(await new BandcampAdapter().submit('https://tycho.bandcamp.com/track/awake')).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('returns null for a page that carries no track data, such as a 404', async () => {
    stubFetch('<html><body>no such page</body></html>', 404);

    expect(await new BandcampAdapter().submit('https://tycho.bandcamp.com/track/nope')).toBeNull();
  });

  // Scraping a public page invites bot-blocking, and the caller maps null to a 400 telling the
  // player their link is invalid. A refusal is an outage, so it has to throw instead.
  // GitHub's runner (and likely other datacenter IPs) get HTTP 200 with a "Client Challenge" bot
  // wall instead of the track page. Same outage, different disguise.
  it('throws ServiceUnavailableError on a 200 Client Challenge page rather than rejecting the link', async () => {
    stubFetch('<!DOCTYPE html><html><head><title>Client Challenge</title></head><body></body></html>');

    await expect(new BandcampAdapter().submit('https://tycho.bandcamp.com/track/awake')).rejects.toThrow(
      ServiceUnavailableError,
    );
  });

  it.each([403, 429, 503])('throws ServiceUnavailableError on HTTP %i rather than rejecting the link', async (status) => {
    stubFetch('<html>blocked</html>', status);

    await expect(new BandcampAdapter().submit('https://tycho.bandcamp.com/track/awake')).rejects.toThrow(
      ServiceUnavailableError,
    );
  });

  it('returns null for a non-Bandcamp host without fetching', async () => {
    stubFetch(trackPage);

    expect(await new BandcampAdapter().submit('https://example.com/not-a-track')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('BandcampAdapter.submit with embed code', () => {
  const playerData = (d: object) => `<div data-player-data="${JSON.stringify(d).replace(/"/g, '&quot;').replace(/'/g, '&#39;')}"></div>`;

  it('reads a track off the iframe snippet via the player page', async () => {
    stubFetch(playerData({ artist: 'Cirith Ungol', linkback: 'https://cirithungol.bandcamp.com/track/witchs-game', tracks: [{ title: "Witch's Game", art_id: 2438750692 }] }));

    const result = await new BandcampAdapter().submit(
      '<iframe src="https://bandcamp.com/EmbeddedPlayer/track=2784557145/size=large/"></iframe>',
    );

    expect(result).toEqual({
      externalId: 'track=2784557145',
      title: "Witch's Game",
      artist: 'Cirith Ungol',
      service: 'bandcamp',
      artId: 2438750692,
      pageUrl: 'https://cirithungol.bandcamp.com/track/witchs-game',
    });
    expect(fetch).toHaveBeenCalledWith('https://bandcamp.com/EmbeddedPlayer/track=2784557145', expect.anything());
  });

  it('rejects an album embed', async () => {
    stubFetch(playerData({ artist: 'Tycho', album_title: 'Awake', album_art_id: 7, tracks: [{ title: 'Awake', art_id: 1 }] }));

    await expect(new BandcampAdapter().submit('https://bandcamp.com/EmbeddedPlayer/album=5/size=large/')).rejects.toBeInstanceOf(AlbumLinkError);
  });

  it('throws ServiceUnavailableError when the player page is challenged', async () => {
    stubFetch('<title>Client Challenge</title>');
    await expect(new BandcampAdapter().submit('https://bandcamp.com/EmbeddedPlayer/track=1')).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
  });
});

describe('BandcampAdapter.getPreviewUrl', () => {
  const track = { externalId: 'track=148177487', title: 'Awake', artist: 'Tycho', service: 'bandcamp' as const };

  it('reads the mp3-128 stream off the embedded player page', async () => {
    stubFetch(readFixture('bandcampPlayerPage.html'));

    const url = await new BandcampAdapter().getPreviewUrl(track);

    expect(url).toMatch(/^https:\/\/t\d\.bcbits\.com\/stream\/.+\/mp3-128\/148177487\?.*&ts=/);
  });

  it('is null for a track with no streamable file', async () => {
    stubFetch('<div data-player-data="{&quot;tracks&quot;:[{&quot;title&quot;:&quot;x&quot;}]}"></div>');
    expect(await new BandcampAdapter().getPreviewUrl(track)).toBeNull();
  });

  it('is null when Bandcamp errors', async () => {
    stubFetch('', 503);
    expect(await new BandcampAdapter().getPreviewUrl(track)).toBeNull();
  });
});

describe('BandcampAdapter.getPlaybackLaunchHandle', () => {
  it('opens the real page when the track has one, else the bare player', async () => {
    const a = new BandcampAdapter();
    const page = 'https://x.bandcamp.com/track/y';
    expect(await a.getPlaybackLaunchHandle({ externalId: 'track=1', title: 't', artist: 'a', service: 'bandcamp', pageUrl: page })).toMatchObject({ webUrl: page });
    expect((await a.getPlaybackLaunchHandle({ externalId: 'track=1', title: 't', artist: 'a', service: 'bandcamp' })).webUrl).toContain('player.bandcamp.com');
  });
});
