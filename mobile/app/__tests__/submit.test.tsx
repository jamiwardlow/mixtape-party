import { StyleSheet } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import SubmitTrack from '../round/[roundId]/submit';

const mockReplace = jest.fn();
let mockParams: Record<string, string> = { roundId: 'round-1' };

jest.mock('expo-audio', () => ({ createAudioPlayer: jest.fn() }));
jest.mock('expo-router', () => ({
  router: { replace: (...args: unknown[]) => mockReplace(...args) },
  useLocalSearchParams: () => mockParams,
}));

jest.mock('../../lib/session', () => ({
  useSession: () => ({ token: 'tok-1' }),
}));

function ok(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200 });
}

const searchResults = {
  results: [{ externalId: 'vid-1', service: 'youtube_music', durationMs: 174000, title: 'Feeling Good (Live 1965)', artist: 'Nina Simone', playback: { service: 'youtube_music', deepLink: 'https://music.youtube.com/watch?v=vid-1' } }],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { roundId: 'round-1' };
  globalThis.fetch = jest.fn(async (url: string) =>
    ok(
      String(url).includes('/search')
        ? searchResults
        : String(url).includes('/overview')
          ? { round: { theme: 'Songs about rain', you: { submission: { submissionId: 's1', playback: { deepLink: 'https://music.youtube.com/watch?v=x' }, service: 'youtube_music', title: 'Feeling Good', artist: 'Nina Simone' } } } }
          : { submissionId: 'sub-1' },
    ),
  ) as unknown as typeof fetch;
});

function lastPost() {
  const posts = (fetch as jest.Mock).mock.calls.filter(([, init]) => init?.method === 'POST');
  return JSON.parse(posts[posts.length - 1][1].body);
}

describe('the box', () => {
  it('is one field with no service chips, searching nothing until you type', async () => {
    await render(<SubmitTrack />);

    expect(screen.getByPlaceholderText('Song or link')).toBeTruthy();
    expect(screen.queryByText('Search YouTube Music')).toBeNull();
    expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('/search'), expect.anything());
  });
});

describe('search and submit', () => {
  it('searches as you type and lists title, artist, duration and version', async () => {
    await render(<SubmitTrack />);

    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'nina simone');

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/search?q=nina%20simone'), expect.anything()));
    await waitFor(() => expect(screen.getByText('Feeling Good (Live 1965)')).toBeTruthy());
    expect(screen.getByText('Nina Simone · 2:54 · live')).toBeTruthy();
  });

  it('submits a search result under the service it came from (Apple fallback rows look the same)', async () => {
    await render(<SubmitTrack />);

    await fireEvent.changeText(screen.getByPlaceholderText(/Add a comment/), 'my fave');
    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'nina simone');
    await waitFor(() => expect(screen.getAllByText('Submit').at(-1)!).toBeTruthy());
    await fireEvent.press(screen.getAllByText('Submit').at(-1)!);

    expect(lastPost()).toEqual({
      service: 'youtube_music',
      comment: 'my fave',
      externalId: 'vid-1',
      title: 'Feeling Good (Live 1965)',
      artist: 'Nina Simone',
      durationMs: 174000,
    });
  });

  it('warns at pick time that a no-audio (Apple fallback) result has no clip', async () => {
    globalThis.fetch = jest.fn(async (url: string) =>
      ok(String(url).includes('/search')
        ? { results: [{ ...searchResults.results[0], service: 'apple_music', noAudio: true }] }
        : { round: { theme: 'x', you: {} } }),
    ) as unknown as typeof fetch;
    await render(<SubmitTrack />);

    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'nina simone');

    expect(await screen.findByText(/Not found on YouTube Music, so these results are from Apple Music/)).toBeTruthy();
    expect(screen.getByText('No audio clip')).toBeTruthy();
    expect(screen.queryByText(/isn’t responding/)).toBeNull();
    expect(screen.queryByLabelText(/Play preview of Feeling Good/)).toBeNull();
  });

  it('stays on the screen after submitting and shows the new track as current', async () => {
    await render(<SubmitTrack />);

    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'nina simone');
    await waitFor(() => expect(screen.getAllByText('Submit').at(-1)!).toBeTruthy());
    await fireEvent.press(screen.getAllByText('Submit').at(-1)!);

    await waitFor(() => expect(screen.getByTestId('current-track')).toBeTruthy());
    expect(screen.getByText('Your pick')).toBeTruthy();
    expect(screen.getByLabelText('Play preview of Feeling Good')).toBeTruthy();
    expect(screen.getByText('Edit your track')).toBeTruthy();
  });

  // A search that dies reports a 503. The player gets told, rather than staring at an empty result list.
  it('says so when the service reports search unavailable', async () => {
    (fetch as jest.Mock).mockResolvedValue(new Response(JSON.stringify({ error: 'search unavailable' }), { status: 503 }));
    await render(<SubmitTrack />);

    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'nina simone');

    await waitFor(() => expect(screen.getByText('Search unavailable right now')).toBeTruthy());
  });

  it('takes a pasted Bandcamp URL in the same box', async () => {
    await render(<SubmitTrack />);

    await fireEvent.changeText(
      screen.getByPlaceholderText('Song or link'),
      'https://band.bandcamp.com/track/song',
    );
    await fireEvent.press(screen.getByText('Submit this link'));

    expect(lastPost()).toEqual({ service: 'bandcamp', comment: '', url: 'https://band.bandcamp.com/track/song' });
  });

  it('sends a pasted YouTube Music link as a youtube_music submission', async () => {
    await render(<SubmitTrack />);

    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'https://music.youtube.com/watch?v=BNMKGYiJpvg');
    await fireEvent.press(screen.getByText('Submit this link'));

    expect(lastPost()).toEqual({ service: 'youtube_music', comment: '', url: 'https://music.youtube.com/watch?v=BNMKGYiJpvg' });
  });

  it('lands a pasted YouTube Music link on the same Your pick card as a tapped result', async () => {
    await render(<SubmitTrack />);

    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'https://music.youtube.com/watch?v=BNMKGYiJpvg');
    await fireEvent.press(screen.getByText('Submit this link'));

    await waitFor(() => expect(screen.getByTestId('current-track')).toBeTruthy());
    expect(screen.getByText('Your pick')).toBeTruthy();
  });

  it.each(['https://music.apple.com/us/song/feeling-good/123', 'http://'])('refuses %s with a hint instead of a submit button', async (link) => {
    await render(<SubmitTrack />);

    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), link);

    expect(screen.getByText(/Paste a YouTube Music or Bandcamp link/)).toBeTruthy();
    expect(screen.queryByText('Submit this link')).toBeNull();
  });

  it('tells the player to paste the embed code when Bandcamp is blocked', async () => {
    globalThis.fetch = jest.fn(async () => new Response('{"error":"bandcamp unavailable"}', { status: 503 })) as unknown as typeof fetch;
    await render(<SubmitTrack />);

    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'https://band.example.org/x');
    await fireEvent.press(screen.getByText('Submit this link'));

    await waitFor(() => expect(screen.getByText(/paste the embed code/)).toBeTruthy());
  });

  it('shows the round theme', async () => {
    await render(<SubmitTrack />);
    expect(await screen.findByText('Songs about rain')).toBeTruthy();
  });

  it('reads the Bandcamp page on the device when the server is bot-walled (503)', async () => {
    const tralbum = JSON.stringify({ id: 7, item_type: 'track', art_id: 9, artist: 'Band &amp; Co', current: { title: 'Song' } }).replace(/"/g, '&quot;');
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).startsWith('https://band.bandcamp.com')) return new Response(`<div data-tralbum="${tralbum}"></div>`);
      if (String(url).includes('/overview')) return ok({ round: { theme: 'Songs about rain', you: { submission: null } } });
      const sent = JSON.parse(String(init?.body ?? '{}'));
      return sent.url ? new Response('{"error":"bandcamp unavailable"}', { status: 503 }) : ok({ submissionId: 's' });
    }) as unknown as typeof fetch;
    await render(<SubmitTrack />);

    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'https://band.bandcamp.com/track/song');
    await fireEvent.press(screen.getByText('Submit this link'));

    await waitFor(() =>
      expect(lastPost()).toEqual({ service: 'bandcamp', comment: '', externalId: 'track=7', title: 'Song', artist: 'Band & Co', artId: 9, pageUrl: 'https://band.bandcamp.com/track/song' }),
    );
  });
});

describe('result rows', () => {
  // iPhone Safari pushed Submit off-screen: a flex child won't shrink below its longest word without minWidth: 0.
  it('lets a long title shrink and keeps Submit on screen', async () => {
    const long = 'Everything In Its Right Place — Radiohead (Remastered 2009) [Official Video]' + 'x'.repeat(80);
    (fetch as jest.Mock).mockImplementation(async (url: string) => String(url).includes('/overview') ? ok({ round: { you: {} } }) : ok({ results: [{ externalId: 'v', service: 'youtube_music', title: long, artist: 'Radiohead', playback: { service: 'youtube_music', deepLink: 'https://music.youtube.com/watch?v=v' } }] }));
    await render(<SubmitTrack />);

    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'radiohead');

    await waitFor(() => expect(screen.getByTestId('result-text')).toBeTruthy());
    expect(StyleSheet.flatten(screen.getByTestId('result-text').props.style)).toMatchObject({ flex: 1, minWidth: 0 });
    expect(screen.getAllByText('Submit').length).toBeGreaterThan(0);
    expect(screen.queryByText('YouTube Music')).toBeNull();
  });
});

describe('empty and degraded states', () => {
  const searchBody = (body: unknown) =>
    ((fetch as jest.Mock).mockImplementation(async (url: string) =>
      String(url).includes('/overview') ? ok({ round: { you: {} } }) : ok(body),
    ));

  it('points at pasting a link when nothing is found', async () => {
    await render(<SubmitTrack />);
    searchBody({ results: [] });
    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'dreemz xx');
    await waitFor(() => expect(screen.getByText(/Paste a link/)).toBeTruthy());
  });

  it('says Apple results are there because YouTube Music is down', async () => {
    await render(<SubmitTrack />);
    searchBody({ results: [{ ...searchResults.results[0], service: 'apple_music', noAudio: true }], degraded: true });
    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'nina');
    await waitFor(() => expect(screen.getByText(/YouTube Music isn’t responding right now/)).toBeTruthy());
    expect(screen.queryByText(/Not found on YouTube Music/)).toBeNull();
  });
});

describe('Your pick', () => {
  it('Change brings the search back and a new submit posts again', async () => {
    mockParams = { roundId: 'round-1', edit: '1' };
    await render(<SubmitTrack />);
    await waitFor(() => expect(screen.getByText('Your pick')).toBeTruthy());
    expect(screen.queryByPlaceholderText('Song or link')).toBeNull();

    await fireEvent.press(screen.getByText('Change'));
    await fireEvent.changeText(screen.getByPlaceholderText('Song or link'), 'nina');
    await waitFor(() => expect(screen.getAllByText('Submit').at(-1)!).toBeTruthy());
    await fireEvent.press(screen.getAllByText('Submit').at(-1)!);

    expect(lastPost()).toMatchObject({ service: 'youtube_music', externalId: 'vid-1' });
  });
});

describe('Your pick, backing out', () => {
  it('Keep my pick returns to the card without submitting', async () => {
    mockParams = { roundId: 'round-1', edit: '1' };
    await render(<SubmitTrack />);
    await waitFor(() => expect(screen.getByText('Your pick')).toBeTruthy());

    await fireEvent.press(screen.getByText('Change'));
    await fireEvent.press(screen.getByText('Keep my pick'));

    expect(screen.getByText('Your pick')).toBeTruthy();
    expect(screen.queryByPlaceholderText('Song or link')).toBeNull();
  });
});

describe('editing', () => {
  it('shows the current track and saves just the comment', async () => {
    mockParams = { roundId: 'round-1', edit: '1' };
    const mine = { submissionId: 's2', playback: { deepLink: 'https://old.bandcamp.com/track/old' }, service: 'bandcamp', title: 'Old Song', artist: 'Old Band', comment: 'first take' };
    globalThis.fetch = jest.fn(async (_url: string, init?: { method?: string }) =>
      ok(init?.method === 'PATCH' ? {} : { round: { you: { submission: mine } } }),
    ) as unknown as typeof fetch;
    await render(<SubmitTrack />);

    await waitFor(() => expect(screen.getByText('Old Song')).toBeTruthy());
    const box = screen.getByPlaceholderText(/Add a comment/);
    expect(box.props.value).toBe('first take');
    await fireEvent.changeText(box, 'second take');
    await fireEvent.press(screen.getByText('Save'));

    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());
    const [url, init] = (fetch as jest.Mock).mock.calls.at(-1);
    expect(url).toContain('/rounds/round-1/submissions/mine');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ comment: 'second take' });
  });
});
