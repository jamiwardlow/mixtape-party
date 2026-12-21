import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import Player from '../player/[id]';

const mockPush = jest.fn();
let mockMe = 'me-id';
let mockParams: Record<string, string> = { id: 'p1' };
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: (...a: unknown[]) => mockPush(...a) },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]),
}));
jest.mock('../../lib/session', () => ({ useSession: () => ({ token: 'tok', profile: { id: mockMe } }) }));

const body = {
  accountId: 'p1',
  displayName: 'Sam',
  avatarUrl: null,
  pronouns: 'they/them',
  aboutMe: 'Hello there',
  leagues: [{ name: 'Mix Club', concluded: false, seasonLength: 5, joinedAt: '2026-01-01T00:00:00Z' }],
  favorites: [{ submissionId: 's1', leagueName: 'Mix Club', roundTheme: 'Rain', service: 'youtube_music', title: 'Song', artist: 'Artist' }],
  besties: { guessedMe: [{ accountId: 'b1', displayName: 'Bo', count: 2 }], iGuessed: [] },
};

const stub = (status: number, json: unknown = body) => {
  globalThis.fetch = jest.fn(async () => new Response(JSON.stringify(json), { status })) as unknown as typeof fetch;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockMe = 'me-id';
  mockParams = { id: 'p1' };
});

it('renders every section read-only for another player', async () => {
  stub(200);
  await render(<Player />);
  await waitFor(() => expect(screen.getByText('Sam')).toBeTruthy());
  expect(screen.getByText('they/them')).toBeTruthy();
  expect(screen.getByText('Hello there')).toBeTruthy();
  expect(screen.getByText('Song — Artist')).toBeTruthy();
  expect(screen.getByText(/Mix Club · 5 rounds/)).toBeTruthy();
  expect(screen.getByText('Bo')).toBeTruthy();
  expect(screen.queryByText('Unfavorite')).toBeNull();
  expect(screen.queryByText('Play')).toBeNull();
  expect(screen.queryByText('Edit on My Account')).toBeNull();
});

it('shows empty states', async () => {
  stub(200, { ...body, aboutMe: null, pronouns: null, leagues: [], favorites: [] });
  await render(<Player />);
  await waitFor(() => expect(screen.getByText('No favorites yet.')).toBeTruthy());
  expect(screen.getByText('Nothing here yet.')).toBeTruthy();
  expect(screen.getByText('No active seasons.')).toBeTruthy();
  expect(screen.getByText('No past seasons yet.')).toBeTruthy();
});

it('links your own profile to My Account', async () => {
  mockMe = 'p1';
  stub(200);
  await render(<Player />);
  fireEvent.press(await screen.findByText('Edit on My Account'));
  expect(mockPush).toHaveBeenCalledWith('/account');
});

it('opens a bestie\'s profile', async () => {
  stub(200);
  await render(<Player />);
  fireEvent.press(await screen.findByText('Bo'));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/player/[id]', params: { id: 'b1' } });
});

it('says so when the player is not found', async () => {
  stub(404, { error: 'player not found' });
  await render(<Player />);
  await waitFor(() => expect(screen.getByText("Couldn't find that player.")).toBeTruthy());
});

it('offers Report and Block on another player, not on your own profile', async () => {
  stub(200);
  await render(<Player />);
  await waitFor(() => expect(screen.getByText('Report')).toBeTruthy());
  expect(screen.getByText('Block')).toBeTruthy();
  mockMe = 'p1';
  await render(<Player />);
  await waitFor(() => expect(screen.getByText('Edit on My Account')).toBeTruthy());
});

// #272: the host chooses between a plain removal (they may rejoin) and one that also blocks the invite link.
it.each([
  ['Remove from season', '/leagues/l1/members/p1'],
  ['Remove and block', '/leagues/l1/members/p1?block=true'],
])('%s asks first, then removes the player', async (button, path) => {
  mockParams = { id: 'p1', removeFrom: 'l1' };
  stub(200);
  jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => buttons?.[1].onPress?.());
  await render(<Player />);
  fireEvent.press(await screen.findByText(button));
  expect(Alert.alert).toHaveBeenCalled();
  await waitFor(() =>
    expect((fetch as jest.Mock).mock.calls.some(([url, init]) => String(url).endsWith(path) && init?.method === 'DELETE')).toBe(true),
  );
});

it('offers no remove buttons outside a season the viewer hosts', async () => {
  stub(200);
  await render(<Player />);
  await screen.findByText('Report');
  expect(screen.queryByText('Remove from season')).toBeNull();
  expect(screen.queryByText('Remove and block')).toBeNull();
});
