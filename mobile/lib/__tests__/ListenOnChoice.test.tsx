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
jest.mock('../client', () => ({ useApi: () => jest.fn() }));
jest.mock('../profile', () => ({ useProfile: () => ({ profile: { listenOn: null }, update: mockUpdate }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockState = 'unlinked';
  mockLink.mockResolvedValue({ ok: true, subscribed: true });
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
});
