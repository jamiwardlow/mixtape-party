import { appleMusicState, linkAppleMusic, markAppleMusicExpired, unlinkAppleMusic } from '../appleMusic';
import type { Api } from '../client';

const mockStore = new Map<string, string>();
jest.mock('../storage', () => ({
  deviceStorage: {
    get: async (k: string) => mockStore.get(k) ?? null,
    set: async (k: string, v: string | null) => void (v ? mockStore.set(k, v) : mockStore.delete(k)),
  },
}));

const mockAuthorize = jest.fn();
const mockCheck = jest.fn();
jest.mock('@wwdrew/expo-apple-music', () => ({
  AuthStatus: { AUTHORIZED: 'authorized' },
  Auth: { authorize: (t: string) => mockAuthorize(t), checkSubscription: (t: string) => mockCheck(t) },
}));

const api = jest.fn(async () => ({ ok: true as const, data: { token: 'dev-jwt' } })) as unknown as Api & jest.Mock;

beforeEach(async () => {
  await unlinkAppleMusic(); // also drops the cached developer token
  mockStore.clear();
  jest.clearAllMocks();
  mockAuthorize.mockResolvedValue({ status: 'authorized', musicUserToken: 'mut-1' });
  mockCheck.mockResolvedValue({ canPlayCatalogContent: true });
});

describe('apple music link (device-only, native and web)', () => {
  it('links with the server-minted developer token, keeps the user token on the device, and reports the subscription', async () => {
    expect(await appleMusicState()).toBe('unlinked');

    const res = await linkAppleMusic(api);

    expect(res).toEqual({ ok: true, subscribed: true });
    expect(mockAuthorize).toHaveBeenCalledWith('dev-jwt');
    expect(mockStore.get('apple_music_user_token')).toBe('mut-1');
    expect(await appleMusicState()).toBe('linked');
    // The only server call is for the developer token; nothing carries the user token out.
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith('/apple-music/developer-token', expect.anything());
  });

  it('links without a subscription but says so', async () => {
    mockCheck.mockResolvedValue({ canPlayCatalogContent: false });
    expect(await linkAppleMusic(api)).toEqual({ ok: true, subscribed: false });
  });

  it('stays unlinked when the player declines', async () => {
    mockAuthorize.mockResolvedValue({ status: 'denied' });
    const res = await linkAppleMusic(api);
    expect(res.ok).toBe(false);
    expect(await appleMusicState()).toBe('unlinked');
  });

  it('stays unlinked when the server has no developer token', async () => {
    api.mockResolvedValueOnce({ ok: false, status: 503, error: 'apple music is not configured' } as never);
    const res = await linkAppleMusic(api);
    expect(res).toEqual({ ok: false, error: 'apple music is not configured' });
    expect(mockAuthorize).not.toHaveBeenCalled();
  });

  it('marks a linked account expired when the token stops working, and relinking clears it', async () => {
    await linkAppleMusic(api);
    await markAppleMusicExpired();
    expect(await appleMusicState()).toBe('expired');

    await linkAppleMusic(api);
    expect(await appleMusicState()).toBe('linked');
  });

  it('unlinking forgets the token', async () => {
    await linkAppleMusic(api);
    await unlinkAppleMusic();
    expect(await appleMusicState()).toBe('unlinked');
    expect(mockStore.size).toBe(0);
  });

  it("verify() keeps a link when Apple's answer is a 5xx, but not a 401", async () => {
    await linkAppleMusic(api);
    mockCheck.mockRejectedValue(Object.assign(new Error('x'), { status: 503 }));
    expect(await appleMusicState({ verify: api })).toBe('linked');
    mockCheck.mockRejectedValue(Object.assign(new Error('x'), { status: 401 }));
    expect(await appleMusicState({ verify: api })).toBe('expired');
  });

  it('verify() flags an expired token via the subscription check', async () => {
    await linkAppleMusic(api);
    mockCheck.mockRejectedValue(new Error('permissionDenied'));
    expect(await appleMusicState({ verify: api })).toBe('expired');
  });
});
