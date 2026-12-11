import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ListenOnChoice } from '../ListenOn';

let mockState = 'unlinked';
const mockLink = jest.fn();
const mockUpdate = jest.fn(async () => ({ ok: true }));

jest.mock('../appleMusicAuth', () => ({ appleMusicSupported: true }));
jest.mock('../appleMusic', () => ({
  appleMusicState: async () => mockState,
  linkAppleMusic: (...a: unknown[]) => mockLink(...a),
  unlinkAppleMusic: jest.fn(),
  warmAppleMusic: async () => {},
}));
let mockYt = { enabled: false, linked: false };
let mockYtGate: Promise<void> = Promise.resolve();
const mockLinkYt = jest.fn();
jest.mock('../youtubeLink', () => ({
  youtubeLinkStatus: () => mockYtGate.then(() => mockYt),
  linkYoutube: (...a: unknown[]) => mockLinkYt(...a),
  unlinkYoutube: jest.fn(),
  youtubeLinkMessage: () => null,
}));
jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({}) }));
jest.mock('../client', () => ({ useApi: () => jest.fn() }));
jest.mock('../profile', () => ({ useProfile: () => ({ profile: { listenOn: null }, update: mockUpdate }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockState = 'unlinked';
  mockLink.mockResolvedValue({ ok: true, subscribed: true });
  mockYt = { enabled: false, linked: false };
  mockYtGate = Promise.resolve();
  mockLinkYt.mockResolvedValue({ ok: true });
});

describe('ListenOnChoice', () => {
  it('choosing Apple Music links it and saves the choice', async () => {
    await render(<ListenOnChoice />);
    await fireEvent.press(screen.getByText('Apple Music'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith({ listenOn: 'apple_music' }, expect.any(String)));
    expect(mockLink).toHaveBeenCalledTimes(1);
  });

  it("doesn't re-link a device that is already linked, nor for YouTube Music", async () => {
    mockState = 'linked';
    await render(<ListenOnChoice />);
    await waitFor(() => expect(mockLink).not.toHaveBeenCalled());
    await fireEvent.press(await screen.findByText('Apple Music'));
    await fireEvent.press(screen.getByText('YouTube Music'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
    expect(mockLink).not.toHaveBeenCalled();
  });

  it('keeps the choice but says so when linking is declined', async () => {
    mockLink.mockResolvedValue({ ok: false, error: "Apple Music access wasn't allowed." });
    await render(<ListenOnChoice />);
    await fireEvent.press(screen.getByText('Apple Music'));
    expect(await screen.findByText(/still your choice/)).toBeTruthy();
    expect(mockUpdate).toHaveBeenCalledWith({ listenOn: 'apple_music' }, expect.any(String));
  });

  it('choosing YouTube Music saves the choice, then links an allowed, unlinked player', async () => {
    mockYt = { enabled: true, linked: false };
    await render(<ListenOnChoice />);
    await fireEvent.press(await screen.findByText('YouTube Music'));
    await waitFor(() => expect(mockLinkYt).toHaveBeenCalledTimes(1));
    expect(mockUpdate).toHaveBeenCalledWith({ listenOn: 'youtube_music' }, expect.any(String));
    expect(mockUpdate.mock.invocationCallOrder[0]).toBeLessThan(mockLinkYt.mock.invocationCallOrder[0]);
  });

  it("doesn't link YouTube for a player who can't, or who already has", async () => {
    await render(<ListenOnChoice />);
    await fireEvent.press(await screen.findByText('YouTube Music'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockLinkYt).not.toHaveBeenCalled();
  });

  it('keeps the choice but says so when the YouTube link is declined', async () => {
    mockYt = { enabled: true, linked: false };
    mockLinkYt.mockResolvedValue({ ok: false, error: 'No access.' });
    await render(<ListenOnChoice />);
    await fireEvent.press(await screen.findByText('YouTube Music'));
    expect(await screen.findByText(/YouTube Music is still your choice/)).toBeTruthy();
  });

  it('holds the YouTube button until its link status has loaded', async () => {
    let open!: () => void;
    mockYtGate = new Promise<void>((r) => (open = r));
    mockYt = { enabled: true, linked: false };
    await render(<ListenOnChoice />);
    await fireEvent.press(screen.getByText('YouTube Music'));
    expect(mockUpdate).not.toHaveBeenCalled();
    open();
    await waitFor(() => expect(screen.getByLabelText('YouTube Music').props.accessibilityState.disabled).toBe(false));
    await fireEvent.press(screen.getByText('YouTube Music'));
    await waitFor(() => expect(mockLinkYt).toHaveBeenCalledTimes(1));
  });
});
