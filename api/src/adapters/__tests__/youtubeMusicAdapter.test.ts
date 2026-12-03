import { afterEach, describe, expect, it, vi } from 'vitest';
import { YouTubeMusicAdapter, parseVideoId } from '../youtubeMusicAdapter.js';
import { storedTrack } from '../registry.js';
import searchResponse from './fixtures/ytmSearchResponse.json' with { type: 'json' };

// The contract test next door hits the real innertube API, so it runs only under
// `npm run test:integration`. That gap let a response-shape change ship: videoId
// moved under playlistItemData, every result was filtered out, and search silently returned [].
// This parses a captured real response so the default suite catches the next such drift.
function stubFetch(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => body }) as unknown as Response),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('YouTubeMusicAdapter.search', () => {
  it('reads externalId, title and artist out of a real search response', async () => {
    stubFetch(searchResponse);

    const results = await new YouTubeMusicAdapter().search('nina simone feeling good');

    expect(results).toEqual([
      { externalId: 'BNMKGYiJpvg', title: 'Feeling Good', artist: 'Nina Simone', service: 'youtube_music' },
      { externalId: '0IlSP9vVpMQ', title: "Don't Let Me Be Misunderstood", artist: 'Nina Simone', service: 'youtube_music' },
    ]);
  });

  it('drops shelf rows that carry no videoId, such as artist and album entries', async () => {
    stubFetch(searchResponse);

    const results = await new YouTubeMusicAdapter().search('nina simone');

    // The fixture holds three rows; the third is an artist row with no playlistItemData.
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.externalId)).toBe(true);
  });
});

// A search response holding song rows shaped like the real ones: flexColumns[1] is
// "artist • album • m:ss", each segment its own run.
function songsResponse(rows: Array<{ id: string; title: string; artist: string; duration: string }>) {
  const contents = rows.map((r) => ({
    musicResponsiveListItemRenderer: {
      playlistItemData: { videoId: r.id },
      flexColumns: [
        { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: r.title }] } } },
        {
          musicResponsiveListItemFlexColumnRenderer: {
            text: { runs: [{ text: r.artist }, { text: ' • ' }, { text: 'Some Album' }, { text: ' • ' }, { text: r.duration }] },
          },
        },
      ],
    },
  }));
  return {
    contents: {
      tabbedSearchResultsRenderer: {
        tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [{ musicShelfRenderer: { contents } }] } } } }],
      },
    },
  };
}

describe('YouTubeMusicAdapter.search duration', () => {
  it('reads the m:ss duration off the end of the artist column', async () => {
    stubFetch(songsResponse([{ id: 'aaaaaaaaaaa', title: 'Earth Song', artist: 'Michael Jackson', duration: '6:47' }]));

    const [result] = await new YouTubeMusicAdapter().search('earth song');

    expect(result.durationMs).toBe(407_000);
  });
});

describe('YouTubeMusicAdapter.match', () => {
  it('skips a wrong first hit and takes the row that agrees on title, artist and duration', async () => {
    stubFetch(
      songsResponse([
        { id: 'wrongwrong1', title: 'Hurt', artist: 'Diane Raini', duration: '3:44' },
        { id: 'rightright1', title: 'Hurt', artist: 'Johnny Cash', duration: '3:37' },
      ]),
    );

    const hit = await new YouTubeMusicAdapter().match({ title: 'Hurt', artist: 'Johnny Cash', durationMs: 217_400 });

    expect(hit?.externalId).toBe('rightright1');
  });

  it('returns null when the only hit is another version of the song', async () => {
    stubFetch(
      songsResponse([
        { id: 'livelivelv1', title: 'Hurt (Live)', artist: 'Johnny Cash', duration: '3:37' },
        { id: 'remixremix1', title: 'Hurt (2019 Mix)', artist: 'Johnny Cash', duration: '3:37' },
      ]),
    );

    expect(await new YouTubeMusicAdapter().match({ title: 'Hurt', artist: 'Johnny Cash', durationMs: 217_000 })).toBeNull();
  });

  it('keeps the version tag when the track itself is a version', async () => {
    stubFetch(
      songsResponse([
        { id: 'albumcut001', title: 'Get Lucky', artist: 'Daft Punk', duration: '6:10' },
        { id: 'radioedit01', title: 'Get Lucky (Radio Edit - feat. Pharrell Williams and Nile Rodgers)', artist: 'Daft Punk', duration: '4:09' },
      ]),
    );

    const hit = await new YouTubeMusicAdapter().match({
      title: 'Get Lucky (Radio Edit)',
      artist: 'Daft Punk, Pharrell Williams & Nile Rodgers',
      durationMs: 248_500,
    });

    expect(hit?.externalId).toBe('radioedit01');
  });

  it('rejects a same-titled row whose duration is more than 2 s off', async () => {
    stubFetch(songsResponse([{ id: 'otherotherx', title: 'Earth Song', artist: 'Michael Jackson', duration: '6:52' }]));

    expect(
      await new YouTubeMusicAdapter().match({ title: 'Earth Song', artist: 'Michael Jackson', durationMs: 405_934 }),
    ).toBeNull();
  });

  it('rejects a same-titled hit more than 2 s off once the stored row carries its duration', async () => {
    stubFetch(songsResponse([{ id: 'otherotherx', title: 'Earth Song', artist: 'Michael Jackson', duration: '6:52' }]));
    const row = { service: 'apple_music' as const, external_id: '1', title: 'Earth Song', artist: 'Michael Jackson' };

    expect(await new YouTubeMusicAdapter().match(storedTrack({ ...row, duration_ms: 305_934 }))).toBeNull();
    expect(await new YouTubeMusicAdapter().match(storedTrack({ ...row, duration_ms: 412_000 }))).not.toBeNull();
    // A row stored before #248 has no duration and still matches on title and artist.
    expect(await new YouTubeMusicAdapter().match(storedTrack({ ...row, duration_ms: null }))).not.toBeNull();
  });

  it('accepts a clean match, ignoring feat. and remaster tags and case', async () => {
    stubFetch(
      songsResponse([
        { id: 'herecomes01', title: 'Here Comes The Sun (Remastered 2009)', artist: 'The Beatles', duration: '3:06' },
      ]),
    );

    const hit = await new YouTubeMusicAdapter().match({
      title: 'Here Comes the Sun',
      artist: 'The Beatles',
      durationMs: 185_733,
    });

    expect(hit?.externalId).toBe('herecomes01');
  });

  it('matches on title and artist alone when the track has no known duration', async () => {
    stubFetch(songsResponse([{ id: 'feelgood001', title: 'Feeling Good', artist: 'Nina Simone', duration: '2:52' }]));

    const hit = await new YouTubeMusicAdapter().match({ title: 'Feeling Good', artist: 'Nina Simone' });

    expect(hit?.externalId).toBe('feelgood001');
  });

  it('keeps a Live tag that shares its brackets with a remaster tag', async () => {
    stubFetch(songsResponse([{ id: 'liveremast1', title: 'Hurt (Live / Remastered 2011)', artist: 'Johnny Cash', duration: '3:37' }]));

    expect(await new YouTubeMusicAdapter().match({ title: 'Hurt', artist: 'Johnny Cash' })).toBeNull();
  });

  it('does not split an artist name on a bare "X"', async () => {
    stubFetch(songsResponse([{ id: 'oldtownrd01', title: 'Old Town Road', artist: 'Lil Nas X', duration: '2:37' }]));

    const hit = await new YouTubeMusicAdapter().match({ title: 'Old Town Road', artist: 'Lil Nas X & Billy Ray Cyrus' });

    expect(hit?.externalId).toBe('oldtownrd01');
  });

  it('never matches titles that normalise to nothing', async () => {
    stubFetch(songsResponse([{ id: 'nonlatin001', title: '夜に駆ける', artist: 'YOASOBI', duration: '4:21' }]));

    expect(await new YouTubeMusicAdapter().match({ title: '群青', artist: 'YOASOBI' })).toBeNull();
  });
});

describe('YouTubeMusicAdapter.resolveSubmission', () => {
  it('accepts a picked search result whose title normalises to nothing, by its video id', async () => {
    stubFetch(songsResponse([{ id: 'nonlatin001', title: '夜に駆ける', artist: 'YOASOBI', duration: '4:21' }]));

    const res = await new YouTubeMusicAdapter().resolveSubmission({ externalId: 'nonlatin001', title: '夜に駆ける', artist: 'YOASOBI' });

    expect(res).toHaveProperty('track.externalId', 'nonlatin001');
  });
});

describe('YouTubeMusicAdapter.isTrackId', () => {
  it('accepts an 11-character video id and rejects anything else', () => {
    const adapter = new YouTubeMusicAdapter();
    expect(adapter.isTrackId('F2UedY2oavg')).toBe(true);
    expect(adapter.isTrackId('2SMfkFH3w-_')).toBe(true);
    expect(adapter.isTrackId('demo-demofri-1-maya')).toBe(false);
    expect(adapter.isTrackId('')).toBe(false);
  });
});

describe('parseVideoId', () => {
  it.each([
    ['https://music.youtube.com/watch?v=BNMKGYiJpvg&list=RDAMVM', 'BNMKGYiJpvg'],
    ['https://www.youtube.com/watch?v=BNMKGYiJpvg', 'BNMKGYiJpvg'],
    ['https://youtu.be/BNMKGYiJpvg?si=x', 'BNMKGYiJpvg'],
    ['https://youtube.com/shorts/BNMKGYiJpvg', 'BNMKGYiJpvg'],
    ['https://music.apple.com/us/song/feeling-good/123', null],
    ['https://music.youtube.com/playlist?list=PLabc', null],
    ['https://evil.example/watch?v=BNMKGYiJpvg', null],
    ['not a link', null],
  ])('%s -> %s', (link, id) => expect(parseVideoId(link)).toBe(id));
});

describe('YouTubeMusicAdapter.resolveSubmission with a link', () => {
  it('resolves a pasted watch link to a track', async () => {
    stubFetch({ videoDetails: { videoId: 'BNMKGYiJpvg', title: 'Feeling Good', author: 'Nina Simone - Topic' } });
    const res = await new YouTubeMusicAdapter().resolveSubmission({ url: 'https://music.youtube.com/watch?v=BNMKGYiJpvg' });
    expect(res).toEqual({ track: { externalId: 'BNMKGYiJpvg', title: 'Feeling Good', artist: 'Nina Simone', service: 'youtube_music' } });
  });

  it('answers a link it cannot read with the hint, without calling YouTube', async () => {
    stubFetch({});
    const res = await new YouTubeMusicAdapter().resolveSubmission({ url: 'https://music.apple.com/us/song/x/1' });
    expect(res).toEqual({ status: 400, error: expect.stringContaining('YouTube Music or Bandcamp') });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('says so when the video does not exist', async () => {
    stubFetch({ playabilityStatus: { status: 'ERROR' } });
    const res = await new YouTubeMusicAdapter().resolveSubmission({ url: 'https://youtu.be/BNMKGYiJpvg' });
    expect(res).toMatchObject({ status: 400 });
  });
});
