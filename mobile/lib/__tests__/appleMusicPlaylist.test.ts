import { addToAppleMusic } from '../appleMusicPlaylist';
import { unlinkAppleMusic } from '../appleMusic';
import type { Api } from '../client';

const mockStore = new Map<string, string>();
jest.mock('../storage', () => ({
  deviceStorage: {
    get: async (k: string) => mockStore.get(k) ?? null,
    set: async (k: string, v: string | null) => void (v ? mockStore.set(k, v) : mockStore.delete(k)),
  },
}));
const mockAuthorize = jest.fn();
jest.mock('@wwdrew/expo-apple-music', () => ({
  AuthStatus: { AUTHORIZED: 'authorized' },
  Auth: { authorize: (t: string) => mockAuthorize(t), checkSubscription: async () => ({ canPlayCatalogContent: true }) },
}));

let info: { trackIds: string[]; name: string; libraryPlaylistId: string | null };
const api = jest.fn(async (path: string, opts?: { method?: string }) => {
  if (path.includes('developer-token')) return { ok: true, data: { token: 'dev' } };
  if (opts?.method === 'PUT') return { ok: true, data: undefined };
  return { ok: true, data: info };
}) as unknown as Api & jest.Mock;
const apple = jest.fn();
const puts = () => api.mock.calls.filter(([, o]) => o?.method === 'PUT');

beforeEach(async () => {
  await unlinkAppleMusic();
  mockStore.clear();
  mockStore.set('apple_music_user_token', 'mut-old');
  jest.clearAllMocks();
  info = { trackIds: ['1', '2'], name: 'Songs about rain', libraryPlaylistId: null };
  mockAuthorize.mockResolvedValue({ status: 'authorized', musicUserToken: 'mut-new' });
  globalThis.fetch = apple as unknown as typeof fetch;
  apple.mockResolvedValue({ ok: true, status: 201, json: async () => ({ data: [{ id: 'p.new' }] }) });
});

const status = (s: number) => ({ ok: false, status: s, json: async () => ({}) });

describe('addToAppleMusic', () => {
  it('writes the playlist with the device token and records it', async () => {
    expect(await addToAppleMusic(api, 'r1')).toEqual({ ok: true, libraryPlaylistId: 'p.new', existing: false, name: 'Songs about rain' });
    const [url, init] = apple.mock.calls[0];
    expect(url).toBe('https://api.music.apple.com/v1/me/library/playlists');
    expect(init.headers['Music-User-Token']).toBe('mut-old');
    expect(JSON.parse(init.body).attributes.name).toBe('Songs about rain');
    expect(JSON.parse(init.body).relationships.tracks.data).toEqual([{ id: '1', type: 'songs' }, { id: '2', type: 'songs' }]);
    expect(puts()).toEqual([['/rounds/r1/apple-playlist', { method: 'PUT', body: { libraryPlaylistId: 'p.new' } }]]);
  });

  it('does not create a second playlist unless asked to add again', async () => {
    info.libraryPlaylistId = 'p.mine';
    expect(await addToAppleMusic(api, 'r1')).toEqual({ ok: true, libraryPlaylistId: 'p.mine', existing: true, name: 'Songs about rain' });
    expect(apple).not.toHaveBeenCalled();
    expect((await addToAppleMusic(api, 'r1', true)).ok).toBe(true);
    expect(apple).toHaveBeenCalledTimes(1);
  });

  it('reconnects inline on a 401 and retries once', async () => {
    apple.mockResolvedValueOnce(status(401));
    expect((await addToAppleMusic(api, 'r1')).ok).toBe(true);
    expect(apple).toHaveBeenCalledTimes(2);
    expect(apple.mock.calls[1][1].headers['Music-User-Token']).toBe('mut-new');
  });

  it('gives up after a second 401', async () => {
    apple.mockResolvedValue(status(401));
    expect((await addToAppleMusic(api, 'r1')).ok).toBe(false);
    expect(apple).toHaveBeenCalledTimes(2);
  });

  it('does not retry a 403 and does not claim a missing subscription outright', async () => {
    apple.mockResolvedValue(status(403));
    const res = await addToAppleMusic(api, 'r1');
    expect(apple).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ ok: false, error: expect.stringContaining('likely') });
    expect(puts()).toHaveLength(0);
  });

  it('links first when the player has never linked', async () => {
    mockStore.clear();
    expect((await addToAppleMusic(api, 'r1')).ok).toBe(true);
    expect(mockAuthorize).toHaveBeenCalledTimes(1);
    expect(apple.mock.calls[0][1].headers['Music-User-Token']).toBe('mut-new');
  });
});
