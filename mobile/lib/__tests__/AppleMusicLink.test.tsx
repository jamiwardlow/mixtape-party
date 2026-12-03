import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppleMusicLink } from '../ListenOn';

let mockState = 'unlinked';
const mockLink = jest.fn();
const mockUpdate = jest.fn(async () => ({ ok: true }));
let mockListenOn: string | null = null;

jest.mock('../appleMusic', () => ({
  appleMusicState: async () => mockState,
  linkAppleMusic: (...a: unknown[]) => mockLink(...a),
  unlinkAppleMusic: jest.fn(async () => {}),
  warmAppleMusic: async () => {},
}));
jest.mock('../client', () => ({ useApi: () => jest.fn() }));
jest.mock('../profile', () => ({ useProfile: () => ({ profile: { listenOn: mockListenOn }, update: mockUpdate }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockState = 'unlinked';
  mockListenOn = null;
  mockLink.mockResolvedValue({ ok: true, subscribed: true });
});

describe('AppleMusicLink', () => {
  it('linking with a subscription picks Apple Music when nothing is set', async () => {
    await render(<AppleMusicLink />);
    await fireEvent.press(await screen.findByText('Link Apple Music'));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith({ listenOn: 'apple_music' }));
    expect(await screen.findByText('Unlink Apple Music')).toBeTruthy();
  });

  it("leaves an existing choice alone, and a missing subscription doesn't pick anything", async () => {
    mockListenOn = 'youtube_music';
    await render(<AppleMusicLink />);
    await fireEvent.press(await screen.findByText('Link Apple Music'));
    await screen.findByText('Unlink Apple Music');
    expect(mockUpdate).not.toHaveBeenCalled();

    mockListenOn = null;
    mockLink.mockResolvedValue({ ok: true, subscribed: false });
    await fireEvent.press(screen.getByText('Unlink Apple Music'));
    await fireEvent.press(await screen.findByText('Link Apple Music'));
    expect(await screen.findByText(/no active Apple Music subscription/)).toBeTruthy();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('offers a reconnect when the link expired', async () => {
    mockState = 'expired';
    await render(<AppleMusicLink />);
    expect(await screen.findByText('Reconnect Apple Music')).toBeTruthy();
  });

  it('shows why linking failed', async () => {
    mockLink.mockResolvedValue({ ok: false, error: 'nope' });
    await render(<AppleMusicLink />);
    await fireEvent.press(await screen.findByText('Link Apple Music'));
    expect(await screen.findByText('nope')).toBeTruthy();
  });
});
