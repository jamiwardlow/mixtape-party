import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import Favorites from '../favorites';

const mockToggle = jest.fn();

const mockOpenURL = jest.fn();
jest.spyOn(Linking, 'openURL').mockImplementation((url: string) => mockOpenURL(url));
jest.mock('expo-router', () => ({
  router: { back: jest.fn() },
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]),
}));
let mockProfile: { listenOn: string } | undefined;
jest.mock('../../lib/session', () => ({ useSession: () => ({ token: 'tok-1', profile: mockProfile }) }));
const mockWrite = jest.fn();
jest.mock('../../lib/appleMusicAuth', () => ({ appleMusicSupported: true }));
jest.mock('../../lib/appleMusicPlaylist', () => ({
  writeApplePlaylist: (...a: unknown[]) => mockWrite(...a),
  appleLibraryPlaylistUrl: (id: string) => `https://music.apple.com/us/library/playlist/${id}`,
}));
jest.mock('../../lib/preview', () => ({
  // A tap on a track with no preview, and no playback link to fall back to.
  usePreview: () => {
    const [unavailableId, setUnavailableId] = require('react').useState(null);
    return { playingId: null, unavailableId, toggle: (id: string) => (mockToggle(id), setUnavailableId(id)) };
  },
}));

const fav = (n: number) => ({
  submissionId: `s${n}`,
  leagueName: `League ${n}`,
  roundTheme: `Theme ${n}`,
  service: 'youtube_music',
  title: `Song ${n}`,
  artist: `Artist ${n}`,
});

function stubApi(favorites: unknown[], favoriteStatus = 200, playlistUrl: string | null = null, exportBody?: unknown) {
  globalThis.fetch = jest.fn(async (url: string) => {
    if (String(url).endsWith('/favorites/export'))
      return exportBody
        ? new Response(JSON.stringify(exportBody), { status: 200 })
        : new Response('{}', { status: 500 });
    return String(url).endsWith('/favorite')
      ? new Response(JSON.stringify({ favorited: false }), { status: favoriteStatus })
      : new Response(JSON.stringify({ favorites, playlistUrl }), { status: 200 });
  }) as unknown as typeof fetch;
}

const exported = (leg: object) => ({
  services: [{ service: 'youtube_music', status: 'ok', playlistUrl: null, matchedCount: 0, skipped: [], ...leg }],
});

beforeEach(() => {
  jest.clearAllMocks();
  mockProfile = undefined;
});

it('lists favorites with season and round theme', async () => {
  stubApi([fav(1), fav(2)]);
  await render(<Favorites />);

  await waitFor(() => expect(screen.getByText('Song 1 — Artist 1')).toBeTruthy());
  expect(screen.getByText('League 1 · Theme 1')).toBeTruthy();
  expect(screen.getByText('Song 2 — Artist 2')).toBeTruthy();
});

it('points the player at the results screen when there are none', async () => {
  stubApi([]);
  await render(<Favorites />);

  await waitFor(() => expect(screen.getByText(/No favorites yet/)).toBeTruthy());
  expect(screen.getByText(/results screen/)).toBeTruthy();
});

it('plays a favorite, and says so when it has no preview', async () => {
  stubApi([fav(1)]);
  await render(<Favorites />);
  await waitFor(() => screen.getByText('Play'));

  await fireEvent.press(screen.getByText('Play'));
  expect(mockToggle).toHaveBeenCalledWith('s1');
  await waitFor(() => expect(screen.getByText('No preview available for this track.')).toBeTruthy());
});

it('removes a row when unfavorited', async () => {
  stubApi([fav(1), fav(2)]);
  await render(<Favorites />);
  await waitFor(() => screen.getByText('Song 1 — Artist 1'));

  await fireEvent.press(screen.getAllByText('Unfavorite')[0]);
  await waitFor(() => expect(screen.queryByText('Song 1 — Artist 1')).toBeNull());
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/submissions/s1/favorite'), expect.anything());
  expect(screen.getByText('Song 2 — Artist 2')).toBeTruthy();
});

it('keeps the row when unfavoriting fails', async () => {
  stubApi([fav(3)], 500);
  await render(<Favorites />);
  await waitFor(() => screen.getByText('Song 3 — Artist 3'));
  await fireEvent.press(screen.getByText('Unfavorite'));
  await waitFor(() => expect(screen.getByText(/Couldn't update your favorite/)).toBeTruthy());
  expect(screen.getByText('Song 3 — Artist 3')).toBeTruthy();
});

it('exports, then shows a link to the playlist and the removal caveat', async () => {
  stubApi([fav(1)], 200, null, exported({ playlistUrl: 'https://music.youtube.com/playlist?list=PL1' }));
  await render(<Favorites />);
  await waitFor(() => screen.getByText('Export to YouTube Music'));
  expect(screen.queryByText('Open playlist')).toBeNull();

  await fireEvent.press(screen.getByText('Export to YouTube Music'));
  await waitFor(() => screen.getByText('Open playlist'));
  await fireEvent.press(screen.getByText('Open playlist'));
  expect(mockOpenURL).toHaveBeenCalledWith('https://music.youtube.com/playlist?list=PL1');
  expect(screen.getByText(/does not remove it from/)).toBeTruthy();
  expect(screen.getByText('Export again')).toBeTruthy();
});

it('offers the existing playlist before any export', async () => {
  stubApi([fav(1)], 200, 'https://music.youtube.com/playlist?list=PL0');
  await render(<Favorites />);
  await waitFor(() => screen.getByText('Open playlist'));
  expect(screen.getByText('Export again')).toBeTruthy();
});

it('says so when the export fails', async () => {
  stubApi([fav(1)], 200, null, exported({ status: 'failed' }));
  await render(<Favorites />);
  await waitFor(() => screen.getByText('Export to YouTube Music'));
  await fireEvent.press(screen.getByText('Export to YouTube Music'));
  await waitFor(() => expect(screen.getByText(/Couldn’t build the YouTube Music playlist/)).toBeTruthy());
});

it('says so when nothing matched', async () => {
  stubApi([fav(1)], 200, null, exported({ status: 'no_matches' }));
  await render(<Favorites />);
  await waitFor(() => screen.getByText('Export to YouTube Music'));
  await fireEvent.press(screen.getByText('Export to YouTube Music'));
  await waitFor(() => expect(screen.getByText(/None of your favorites were on YouTube Music/)).toBeTruthy());
});

it('lists skipped tracks with their playback links', async () => {
  stubApi(
    [fav(1)],
    200,
    null,
    exported({
      playlistUrl: 'https://music.youtube.com/playlist?list=PL1',
      skipped: [
        { submissionId: 's9', title: 'Lost', artist: 'Band', playback: { service: 'bandcamp', deepLink: 'https://b.example/lost' } },
      ],
    }),
  );
  await render(<Favorites />);
  await waitFor(() => screen.getByText('Export to YouTube Music'));
  await fireEvent.press(screen.getByText('Export to YouTube Music'));
  await waitFor(() => screen.getByText('Lost — Band'));
  await fireEvent.press(screen.getByText('Open track'));
  expect(mockOpenURL).toHaveBeenCalledWith('https://b.example/lost');
});

it('shows an error when the export request dies', async () => {
  stubApi([fav(1)]);
  await render(<Favorites />);
  await waitFor(() => screen.getByText('Export to YouTube Music'));
  await fireEvent.press(screen.getByText('Export to YouTube Music'));
  await waitFor(() => expect(screen.getByText(/Couldn't export your favorites/)).toBeTruthy());
});

it('exports to Apple Music when that is the chosen service', async () => {
  mockProfile = { listenOn: 'apple_music' };
  mockWrite.mockResolvedValue({ ok: true, id: 'p.abc' });
  stubApi([fav(1)], 200, null, {
    services: [
      { service: 'youtube_music', status: 'ok', playlistUrl: 'https://music.youtube.com/x', playlistExternalId: 'v1', skipped: [] },
      { service: 'apple_music', status: 'ok', playlistUrl: null, playlistExternalId: '11,22', skipped: [] },
    ],
  });
  await render(<Favorites />);
  await waitFor(() => screen.getByText('Export to Apple Music'));
  expect(screen.queryByText('Export to YouTube Music')).toBeNull();

  await fireEvent.press(screen.getByText('Export to Apple Music'));
  await waitFor(() => screen.getByText('Open playlist'));
  expect(mockWrite).toHaveBeenCalledWith(expect.anything(), 'Mixtape Party favorites', ['11', '22']);
  await fireEvent.press(screen.getByText('Open playlist'));
  expect(mockOpenURL).toHaveBeenCalledWith('https://music.apple.com/us/library/playlist/p.abc');
  const put = (globalThis.fetch as jest.Mock).mock.calls.find(([u]) => String(u).endsWith('/favorites/apple-playlist'));
  expect(put[1]).toMatchObject({ method: 'PUT', body: JSON.stringify({ libraryPlaylistId: 'p.abc' }) });
});

it('offers the stored Apple library playlist after a reload (#254)', async () => {
  mockProfile = { listenOn: 'apple_music' };
  globalThis.fetch = jest.fn(
    async () => new Response(JSON.stringify({ favorites: [fav(1)], playlistUrl: null, appleLibraryPlaylistId: 'p.old' }), { status: 200 }),
  ) as unknown as typeof fetch;
  await render(<Favorites />);
  await waitFor(() => screen.getByText('Open playlist'));
  expect(screen.getByText('Not there? Export again')).toBeTruthy();
  await fireEvent.press(screen.getByText('Open playlist'));
  expect(mockOpenURL).toHaveBeenCalledWith('https://music.apple.com/us/library/playlist/p.old');
});
