import { appleMusicSubscribed, authorizeAppleMusic, resetAppleMusicAuth } from '../appleMusicAuth.web';

const configure = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  (globalThis as { MusicKit?: unknown }).MusicKit = { configure };
});

describe('MusicKit JS auth (web)', () => {
  it('configures with the developer token and returns the Music User Token', async () => {
    configure.mockResolvedValue({ authorize: async () => 'mut-web' });
    expect(await authorizeAppleMusic('dev-jwt')).toBe('mut-web');
    expect(configure).toHaveBeenCalledWith(expect.objectContaining({ developerToken: 'dev-jwt' }));
  });

  it('returns null when the player closes the popup without allowing', async () => {
    configure.mockResolvedValue({ authorize: async () => undefined });
    expect(await authorizeAppleMusic('dev-jwt-2')).toBeNull();
  });

  it('drops MusicKit\'s cached token on reset so a relink asks again', async () => {
    const unauthorize = jest.fn().mockResolvedValue(undefined);
    configure.mockResolvedValue({ authorize: async () => 'x', isAuthorized: true, unauthorize });
    await authorizeAppleMusic('dev-jwt-3');
    await resetAppleMusicAuth();
    expect(unauthorize).toHaveBeenCalled();
  });

  it('reads the subscription from the account endpoint and throws on a dead token', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ meta: { subscription: { active: true } } }) });
    globalThis.fetch = fetchMock as never;
    expect(await appleMusicSubscribed('mut', 'dev')).toBe(true);
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer dev', 'Music-User-Token': 'mut' });

    fetchMock.mockResolvedValueOnce({ ok: false, status: 403 });
    await expect(appleMusicSubscribed('mut', 'dev')).rejects.toThrow();
  });
});
