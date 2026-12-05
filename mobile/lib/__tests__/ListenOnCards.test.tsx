import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ListenOnCards } from '../ListenOn';

let mockState = 'unlinked';
const mockLink = jest.fn();
const mockUnlink = jest.fn(async () => {});
const mockUpdate = jest.fn(async () => ({ ok: true }));
let mockListenOn: string | null = null;
let mockYt = { enabled: false, linked: false };
const mockLinkYt = jest.fn();
const mockUnlinkYt = jest.fn(async () => ({ ok: true }));
let mockParams: { youtubeLink?: string } = {};

jest.mock('../appleMusicAuth', () => ({ appleMusicSupported: true }));
jest.mock('../appleMusic', () => ({
  appleMusicState: async () => mockState,
  linkAppleMusic: (...a: unknown[]) => mockLink(...a),
  unlinkAppleMusic: () => mockUnlink(),
  warmAppleMusic: async () => {},
}));
jest.mock('../youtubeLink', () => ({
  youtubeLinkStatus: async () => mockYt,
  linkYoutube: (...a: unknown[]) => mockLinkYt(...a),
  unlinkYoutube: () => mockUnlinkYt(),
  youtubeLinkMessage: (v?: string) => (v === 'denied' ? 'YouTube said no.' : null),
}));
jest.mock('expo-router', () => ({ useLocalSearchParams: () => mockParams }));
jest.mock('../client', () => ({ useApi: () => jest.fn() }));
jest.mock('../profile', () => ({ useProfile: () => ({ profile: { listenOn: mockListenOn }, update: mockUpdate }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockState = 'unlinked';
  mockListenOn = null;
  mockYt = { enabled: false, linked: false };
  mockParams = {};
  mockLink.mockResolvedValue({ ok: true, subscribed: true });
  mockLinkYt.mockResolvedValue({ ok: true });
});

describe('ListenOnCards', () => {
  it('Link links Apple Music without a card press, and picks it only when nothing is set', async () => {
    await render(<ListenOnCards />);
    await fireEvent.press(await screen.findByLabelText('Link Apple Music'));
    expect(await screen.findByLabelText('Unlink Apple Music')).toBeTruthy();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith({ listenOn: 'apple_music' });
  });

  it('leaves an existing choice alone, and a missing subscription picks nothing', async () => {
    mockListenOn = 'youtube_music';
    await render(<ListenOnCards />);
    await fireEvent.press(await screen.findByLabelText('Link Apple Music'));
    await screen.findByLabelText('Unlink Apple Music');
    expect(mockUpdate).not.toHaveBeenCalled();

    mockListenOn = null;
    mockLink.mockResolvedValue({ ok: true, subscribed: false });
    await fireEvent.press(screen.getByLabelText('Unlink Apple Music'));
    await fireEvent.press(await screen.findByLabelText('Link Apple Music'));
    expect(await screen.findByText(/no active Apple Music subscription/)).toBeTruthy();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('offers a reconnect when the link expired, and shows why linking failed', async () => {
    mockState = 'expired';
    mockLink.mockResolvedValue({ ok: false, error: 'nope' });
    await render(<ListenOnCards />);
    expect(await screen.findByText('reconnect')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Reconnect Apple Music'));
    expect(await screen.findByText('nope')).toBeTruthy();
  });

  it('tapping a card chooses it and links Apple Music from the press', async () => {
    await render(<ListenOnCards />);
    await fireEvent.press(await screen.findByLabelText('Apple Music'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith({ listenOn: 'apple_music' }, expect.any(String)));
    expect(mockLink).toHaveBeenCalledTimes(1);
  });

  it('hides YouTube unless the API enables it', async () => {
    await render(<ListenOnCards />);
    await screen.findByLabelText('Apple Music');
    expect(screen.queryByLabelText('YouTube Music')).toBeNull();
  });

  it('YouTube card: choosing saves first, then links; a declined link says so', async () => {
    mockYt = { enabled: true, linked: false };
    mockLinkYt.mockResolvedValue({ ok: false, error: 'No access.' });
    await render(<ListenOnCards />);
    await fireEvent.press(await screen.findByLabelText('YouTube Music'));
    expect(await screen.findByText(/YouTube Music is still your choice/)).toBeTruthy();
    expect(mockUpdate.mock.invocationCallOrder[0]).toBeLessThan(mockLinkYt.mock.invocationCallOrder[0]);
  });

  it('shows the linked hints for the chosen and the other service', async () => {
    mockState = 'linked';
    mockListenOn = 'apple_music';
    mockYt = { enabled: true, linked: true };
    await render(<ListenOnCards />);
    expect(await screen.findByText('Playlists open here; add to Apple Music in one tap.')).toBeTruthy();
    expect(await screen.findByText('Ready to use.')).toBeTruthy();
  });

  it('YouTube Unlink unlinks without choosing the card', async () => {
    mockYt = { enabled: true, linked: true };
    await render(<ListenOnCards />);
    await fireEvent.press(await screen.findByLabelText('Unlink YouTube Music'));
    await waitFor(() => expect(mockUnlinkYt).toHaveBeenCalledTimes(1));
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('shows the message the YouTube web redirect left in the URL', async () => {
    mockParams = { youtubeLink: 'denied' };
    await render(<ListenOnCards />);
    expect(await screen.findByText('YouTube said no.')).toBeTruthy();
  });
});
