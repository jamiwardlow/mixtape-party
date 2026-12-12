import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import Home from '../home';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn() },
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]),
}));

const mockClearBadge = jest.fn();
jest.mock('../../lib/pushToken', () => ({ useClearAppBadge: () => mockClearBadge() }));

let mockProfile: { email: string; displayName?: string | null; listenOn?: string | null } = { email: 'ada@example.com' };
const mockRefresh = jest.fn();
jest.mock('../../lib/appleMusicAuth', () => ({ appleMusicSupported: true }));
jest.mock('../../lib/appleMusic', () => ({
  appleMusicState: async () => 'unlinked',
  linkAppleMusic: async () => ({ ok: false, error: "Apple Music access wasn't allowed." }),
  unlinkAppleMusic: jest.fn(),
  warmAppleMusic: async () => {},
}));
jest.mock('../../lib/storage', () => ({
  deviceStorage: { get: jest.fn(async () => null), set: jest.fn(async () => {}) },
}));

jest.mock('../../lib/session', () => ({
  useSession: () => ({
    profile: mockProfile,
    refreshProfile: mockRefresh,
    token: 'tok-1',
    signOut: jest.fn(),
    pendingInviteCode: null,
    setPendingInviteCode: jest.fn(),
  }),
}));

const leagues = [
  {
    id: 'league-1',
    name: 'Office League',
    round: { id: 'r2', number: 2, theme: 'Songs about rain', phase: 'guessing', guessedAll: false, needsAction: true },
  },
];

beforeEach(() => {
  jest.clearAllMocks();
  mockProfile = { email: 'ada@example.com' };
  globalThis.fetch = jest.fn(
    async () => new Response(JSON.stringify({ leagues }), { status: 200 }),
  ) as unknown as typeof fetch;
});

// The shelf delegates to the hub now: one tap, into the season page that owns the phase CTA.
it('opens the season page for a season, not the phase screen', async () => {
  await render(<Home />);

  fireEvent.press(await screen.findByText(/Office League/));

  expect(router.push).toHaveBeenCalledWith({ pathname: '/league/[leagueId]', params: { leagueId: 'league-1' } });
});

// Where the tap goes changed; what the card says did not — the shelf still reads at a glance.
it('still says which phase each season is in', async () => {
  await render(<Home />);

  expect(await screen.findByText(/Guess the submitters/)).toBeTruthy();
});

it('says Edit guesses once every guess is in', async () => {
  leagues[0].round.guessedAll = true;
  await render(<Home />);

  expect(await screen.findByText(/Edit guesses/)).toBeTruthy();
  leagues[0].round.guessedAll = false;
});

// Two buttons per card to two season screens is the shelf becoming the hub it delegates to.
it('no longer offers a second route into the same season', async () => {
  await render(<Home />);
  await screen.findByText(/Office League/);

  expect(screen.queryByText('Season schedule')).toBeNull();
});

it('opens the season wrap-up for a concluded season', async () => {
  globalThis.fetch = jest.fn(
    async () => new Response(JSON.stringify({ leagues: [{ ...leagues[0], concluded: true }] }), { status: 200 }),
  ) as unknown as typeof fetch;
  await render(<Home />);

  fireEvent.press(await screen.findByText(/Office League/));

  expect(router.push).toHaveBeenCalledWith({ pathname: '/league/[leagueId]/final', params: { leagueId: 'league-1' } });
});

describe('sections', () => {
  const mixed = [
    { ...leagues[0], concluded: false },
    { id: 'league-2', name: 'Old Crew', concluded: true, round: null },
  ];
  const serve = (ls: unknown[]) => {
    globalThis.fetch = jest.fn(
      async () => new Response(JSON.stringify({ leagues: ls }), { status: 200 }),
    ) as unknown as typeof fetch;
  };

  it('splits seasons, expands In progress and collapses Finished by default', async () => {
    serve(mixed);
    await render(<Home />);
    expect(await screen.findByText(/Office League/)).toBeTruthy();
    expect(screen.queryByText(/Old Crew/)).toBeNull();
    expect(screen.getByText(/In progress/)).toBeTruthy();
    expect(screen.getByText(/Finished/)).toBeTruthy();
  });

  it('clears any leftover app badge', async () => {
    serve(mixed);
    await render(<Home />);
    await screen.findByText(/Office League/);
    expect(mockClearBadge).toHaveBeenCalled();
  });

  it('toggles a section from its header', async () => {
    serve(mixed);
    await render(<Home />);
    await screen.findByText(/Office League/);
    const header = screen.getByText(/Finished/);
    await fireEvent.press(header);
    expect(screen.getByText(/Old Crew/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Finished/, expanded: true })).toBeTruthy();
    await fireEvent.press(header);
    expect(screen.queryByText(/Old Crew/)).toBeNull();
  });

  it('expands Finished and hides In progress when nothing is in progress', async () => {
    serve([mixed[1]]);
    await render(<Home />);
    expect(await screen.findByText(/Old Crew/)).toBeTruthy();
    expect(screen.queryByText(/In progress/)).toBeNull();
  });

  it('keeps the empty state when there are no seasons', async () => {
    serve([]);
    await render(<Home />);
    expect(await screen.findByText('No seasons yet.')).toBeTruthy();
    expect(screen.queryByText(/Finished/)).toBeNull();
  });
});

describe('name prompt', () => {
  it('asks a nameless account for a name and saves it', async () => {
    mockProfile = { email: 'ada@example.com', displayName: null };
    await render(<Home />);
    await fireEvent.changeText(await screen.findByPlaceholderText('Display name'), '  Ada ');

    await fireEvent.press(screen.getByText('Save name'));

    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/accounts/me'),
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ displayName: 'Ada' }) }),
    );
    expect(mockRefresh).toHaveBeenCalled();
  });

  it('can be skipped, and never shows to a named account', async () => {
    mockProfile = { email: 'ada@example.com', displayName: null };
    await render(<Home />);
    await fireEvent.press(await screen.findByText('Skip'));
    expect(screen.queryByPlaceholderText('Display name')).toBeNull();
  });

  it('stays out of the way once a name is set', async () => {
    mockProfile = { email: 'ada@example.com', displayName: 'Ada' };
    await render(<Home />);
    expect(screen.queryByPlaceholderText('Display name')).toBeNull();
  });
});

// #240: existing and new players with no preference get the prompt once; "Not now" is remembered.
describe('listen-on prompt', () => {
  it('shows for a player with no preference, offers both services, and Not now is remembered', async () => {
    const { deviceStorage } = require('../../lib/storage');
    mockProfile = { email: 'ada@example.com', displayName: 'Ada', listenOn: null };
    await render(<Home />);

    expect(await screen.findByLabelText('Apple Music')).toBeTruthy();
    expect(screen.getByLabelText('YouTube Music')).toBeTruthy();
    await fireEvent.press(screen.getByText('Not now'));

    expect(screen.queryByLabelText('Apple Music')).toBeNull();
    expect(deviceStorage.set).toHaveBeenCalledWith('listen_on_prompt_dismissed', '1');
  });

  it('stays hidden once a service is chosen', async () => {
    mockProfile = { email: 'ada@example.com', displayName: 'Ada', listenOn: 'apple_music' };
    await render(<Home />);

    await screen.findByText(/Office League/);
    expect(screen.queryByText('Not now')).toBeNull();
  });
});

// The real profile refresh drops listenOn's null the moment the choice is saved; a failed link's
// message must still be readable after that.
it('keeps the listen-on prompt up to show a failed link after the choice is saved', async () => {
  mockProfile = { email: 'ada@example.com', displayName: 'Ada', listenOn: null };
  mockRefresh.mockImplementation(async () => {
    mockProfile = { ...mockProfile, listenOn: 'apple_music' };
  });
  await render(<Home />);
  await fireEvent.press(await screen.findByLabelText('Apple Music'));

  expect(await screen.findByText(/Apple Music is still your choice/)).toBeTruthy();
});

// My Account and Sign out moved: the header avatar reaches the first, the account page owns the second.
it('offers Create and Join, but no My Account button or Sign out', async () => {
  await render(<Home />);

  await fireEvent.press(await screen.findByText('Create a season'));
  expect(router.push).toHaveBeenCalledWith('/create-league');
  await fireEvent.press(screen.getByText('Join with a code'));
  expect(router.push).toHaveBeenCalledWith('/join');
  expect(screen.queryByText('My Account')).toBeNull();
  expect(screen.queryByText('Sign out')).toBeNull();
});
