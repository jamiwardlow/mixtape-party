import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import GuessRound from '../round/[roundId]/guess';

const mockOpenURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);

jest.mock('expo-router', () => ({
  router: { replace: jest.fn() },
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]),
  useLocalSearchParams: () => ({ roundId: 'round-1' }),
}));

jest.mock('../../lib/session', () => ({
  useSession: () => ({ token: 'tok-1' }),
}));

// The native audio module isn't available under jest; lib/__tests__/preview.test.ts covers the player.
jest.mock('expo-audio', () => ({ createAudioPlayer: jest.fn() }));

const guessing = { tracks: [], players: [], canGuess: true };

function stubApi(playlistUrl: string | null) {
  globalThis.fetch = jest.fn(async (url: string) =>
    String(url).includes('/export')
      ? new Response(JSON.stringify({ services: [{ service: 'youtube_music', playlistUrl }] }), { status: 200 })
      : new Response(JSON.stringify(guessing), { status: 200 }),
  ) as unknown as typeof fetch;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('guess screen playlist link', () => {
  it('opens the round playlist', async () => {
    stubApi('https://music.youtube.com/playlist?list=PL1');
    await render(<GuessRound />);

    await fireEvent.press(await screen.findByText('Open playlist'));
    expect(mockOpenURL).toHaveBeenCalledWith('https://music.youtube.com/playlist?list=PL1');
  });

  it('shows no link when there is no playlist', async () => {
    stubApi(null);
    await render(<GuessRound />);

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(screen.queryByText('Open playlist')).toBeNull();
  });
});

describe('guess screen preview', () => {
  it('looks the preview up under the round, and opens the service when there is none', async () => {
    const track = {
      submissionId: 's1', service: 'youtube_music', title: 'Song', artist: 'Artist',
      playback: { deepLink: 'ytm://s1', webUrl: 'https://music.youtube.com/s1' }, guessedAccountId: null, comment: null, reactions: [], favorited: false,
    };
    globalThis.fetch = jest.fn(async (url: string) =>
      String(url).includes('/export')
        ? new Response(JSON.stringify({ services: [] }), { status: 200 })
        : String(url).includes('/preview')
          ? new Response(JSON.stringify({ url: null }), { status: 200 })
          : new Response(JSON.stringify({ tracks: [track], players: [] }), { status: 200 }),
    ) as unknown as typeof fetch;
    await render(<GuessRound />);

    await fireEvent.press(await screen.findByText('Play'));

    await waitFor(() => expect(mockOpenURL).toHaveBeenCalledWith('https://music.youtube.com/s1'));
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/rounds/round-1/submissions/s1/preview'),
      expect.anything(),
    );
  });
});

describe('guess screen editing', () => {
  it('lets a player change an existing guess without resending the comment', async () => {
    const track = {
      submissionId: 's1', service: 'youtube_music', title: 'Song', artist: 'Artist',
      playback: { deepLink: 'ytm://s1' }, guessedAccountId: 'a1', comment: 'groovy', reactions: [], favorited: false,
    };
    const players = [{ accountId: 'a1', displayName: 'Ann' }, { accountId: 'a2', displayName: 'Bo' }];
    globalThis.fetch = jest.fn(async (url: string, init?: { method?: string }) =>
      String(url).includes('/export')
        ? new Response(JSON.stringify({ services: [] }), { status: 200 })
        : init?.method === 'POST'
          ? new Response(JSON.stringify({ guessId: 'g1' }), { status: 200 })
          : new Response(JSON.stringify({ tracks: [track], players, canGuess: true }), { status: 200 }),
    ) as unknown as typeof fetch;
    await render(<GuessRound />);

    await fireEvent.press(await screen.findByText('Bo'));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Bo', selected: true })).toBeTruthy());
    const post = (fetch as jest.Mock).mock.calls.find(([url, init]) => String(url).endsWith('/guesses') && init?.method === 'POST');
    expect(JSON.parse(post[1].body)).toEqual({ guessedAccountId: 'a2' });
  });
});

describe('guess screen for a player who did not submit', () => {
  it('shows the track and says why, with no player buttons', async () => {
    const track = {
      submissionId: 's1', service: 'youtube_music', title: 'Song', artist: 'Artist',
      playback: { deepLink: 'ytm://s1' }, guessedAccountId: null, comment: null, reactions: [], favorited: false,
    };
    globalThis.fetch = jest.fn(async (url: string, init?: { method?: string }) =>
      String(url).includes('/export')
        ? new Response(JSON.stringify({ services: [] }), { status: 200 })
          : new Response(JSON.stringify({ tracks: [track], players: [{ accountId: 'a1', displayName: 'Ann' }], canGuess: false }), { status: 200 }),
    ) as unknown as typeof fetch;
    await render(<GuessRound />);

    expect(await screen.findByTestId('no-guessing')).toBeTruthy();
    expect(screen.getByText('Song')).toBeTruthy();
    expect(screen.queryByText('Ann')).toBeNull();
  });
});

describe('guess screen own track', () => {
  it('shows your track with a note box and no player buttons, and saves the note', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).includes('/export')) return new Response(JSON.stringify({ services: [] }), { status: 200 });
      if (String(url).endsWith('/mine/note')) return new Response(JSON.stringify({ note: 'hint' }), { status: 200 });
      return new Response(
        JSON.stringify({
          tracks: [
            {
              submissionId: 's1',
              service: 'youtube_music',
              title: 'Mine',
              artist: 'Me',
              thumbnailUrl: null,
              playback: { deepLink: 'x' },
              guessedAccountId: null, reactions: [], favorited: false,
              comment: null,
              mine: true,
            },
          ],
          players: [{ accountId: 'p1', displayName: 'Pat' }],
          canGuess: true,
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    await render(<GuessRound />);

    await fireEvent.changeText(await screen.findByPlaceholderText(/Your track/), 'hint');
    await fireEvent.press(await screen.findByText('Save comment'));

    expect(screen.queryByText('Pat')).toBeNull();
    await waitFor(() => {
      const put = calls.find((c) => c.url.endsWith('/rounds/round-1/submissions/mine/note'));
      expect(put?.init?.method).toBe('PUT');
      expect(JSON.parse(String(put?.init?.body))).toEqual({ note: 'hint' });
    });
  });
});

describe('guess screen reactions and favorites', () => {
  const track = {
    submissionId: 's1', service: 'youtube_music', title: 'Song', artist: 'Artist',
    playback: { deepLink: 'ytm://s1' }, guessedAccountId: null, comment: null, reactions: [], favorited: false,
  };
  const stub = (own = false) => {
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/export')) return new Response(JSON.stringify({ services: [] }), { status: 200 });
      if (u.endsWith('/reactions')) return new Response(JSON.stringify({ reacted: !JSON.stringify(init).includes('"off"') }), { status: 200 });
      if (u.endsWith('/favorite')) return new Response(JSON.stringify({ favorited: true }), { status: 200 });
      return new Response(JSON.stringify({ tracks: [{ ...track, mine: own }], players: [] }), { status: 200 });
    }) as unknown as typeof fetch;
  };

  it('reacts to a track and hearts it', async () => {
    stub();
    await render(<GuessRound />);

    await fireEvent.press(await screen.findByLabelText('Add reaction'));
    await fireEvent.press(screen.getByLabelText('React 🔥'));
    expect(await screen.findByText('🔥 1 ✓')).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/submissions/s1/reactions'), expect.objectContaining({ method: 'POST' }));

    await fireEvent.press(screen.getByLabelText('Not favorited'));
    expect(await screen.findByLabelText('Favorited')).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/submissions/s1/favorite'), expect.objectContaining({ method: 'POST' }));
  });

  it('offers neither on your own track', async () => {
    stub(true);
    await render(<GuessRound />);

    await screen.findByText(/Song/);
    expect(screen.queryByLabelText('Add reaction')).toBeNull();
    expect(screen.queryByLabelText('Not favorited')).toBeNull();
  });

  it('dims a player guessed on another track, and unselects by pressing them where they were guessed', async () => {
    const base = { service: 'youtube_music', artist: 'Artist', playback: { deepLink: 'ytm://s' }, comment: null, reactions: [], favorited: false };
    const tracks = [
      { ...base, submissionId: 's1', title: 'One', guessedAccountId: 'a1' },
      { ...base, submissionId: 's2', title: 'Two', guessedAccountId: null },
    ];
    const players = [{ accountId: 'a1', displayName: 'Ann' }];
    globalThis.fetch = jest.fn(async (url: string, init?: { method?: string }) =>
      String(url).includes('/export')
        ? new Response(JSON.stringify({ services: [] }), { status: 200 })
        : init?.method === 'DELETE'
          ? new Response(null, { status: 204 })
          : new Response(JSON.stringify({ tracks, players, canGuess: true }), { status: 200 }),
    ) as unknown as typeof fetch;
    await render(<GuessRound />);

    const chips = await screen.findAllByRole('button', { name: 'Ann' });
    expect(chips[0]).toHaveProp('accessibilityState', expect.objectContaining({ selected: true }));
    expect(chips[1]).toHaveProp('accessibilityState', expect.objectContaining({ disabled: true }));

    await fireEvent.press(chips[0]);

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/submissions/s1/guesses'), expect.objectContaining({ method: 'DELETE' })));
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Ann' })[1]).toHaveProp('accessibilityState', expect.objectContaining({ disabled: false })),
    );
  });
});

describe('guess screen no-audio picks', () => {
  it('shows "No clip" instead of a player for an Apple Music pick, and fetches nothing', async () => {
    const track = {
      submissionId: 's1', service: 'apple_music', title: 'Song', artist: 'Artist',
      playback: { deepLink: 'music://s1', webUrl: 'https://music.apple.com/s1' }, guessedAccountId: null, comment: null, reactions: [], favorited: false,
    };
    globalThis.fetch = jest.fn(async (url: string) =>
      String(url).includes('/export')
        ? new Response(JSON.stringify({ services: [] }), { status: 200 })
        : new Response(JSON.stringify({ tracks: [track], players: [] }), { status: 200 }),
    ) as unknown as typeof fetch;
    await render(<GuessRound />);

    expect(await screen.findByText('No clip')).toBeTruthy();
    expect(screen.getByText('Song')).toBeTruthy();
    expect(screen.queryByText('Play')).toBeNull();
    expect(screen.queryByLabelText(/preview of Song/)).toBeNull();
    expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('/preview'), expect.anything());
  });
});
