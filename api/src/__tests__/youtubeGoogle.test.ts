import { afterEach, expect, it, vi } from 'vitest';
import { createYoutubeGoogle, YoutubeLinkUnusable } from '../routes/youtubeExport.js';

const YT = 'https://www.googleapis.com/auth/youtube';
const google = createYoutubeGoogle({ clientId: 'c', clientSecret: 's', redirectUri: 'https://api.test/cb' });

/** Google's token endpoint grants `scope`; channels.list answers with `channels`. */
function stub(scope: string, channels: { status: number; body: unknown }) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    url.includes('/token')
      ? new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', scope }))
      : new Response(JSON.stringify(channels.body), { status: channels.status }),
  ));
}
const reason = (r: string) => ({ error: { errors: [{ reason: r }] } });
const unusable = (r: string) => expect.objectContaining({ constructor: YoutubeLinkUnusable, reason: r });

afterEach(() => vi.unstubAllGlobals());

it('keeps a link with the YouTube scope and a channel', async () => {
  stub(`openid email ${YT}`, { status: 200, body: { items: [{ id: 'UC1' }] } });
  await expect(google.exchangeCode('x')).resolves.toBe('rt');
});

it('refuses a grant where the YouTube box was unticked', async () => {
  stub('openid email', { status: 200, body: { items: [{ id: 'UC1' }] } });
  await expect(google.exchangeCode('x')).rejects.toEqual(unusable('noscope'));
});

it.each([
  ['no items', { status: 200, body: { items: [] } }, 'nochannel'],
  ['youtubeSignupRequired', { status: 401, body: reason('youtubeSignupRequired') }, 'nochannel'],
  ['another 403', { status: 403, body: reason('forbidden') }, 'refused'],
])('refuses an account YouTube answers with %s', async (_, channels, expected) => {
  stub(YT, channels);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await expect(google.exchangeCode('x')).rejects.toEqual(unusable(expected));
});

it.each([
  ['quotaExceeded', { status: 403, body: reason('quotaExceeded') }],
  ['a 503', { status: 503, body: {} }],
])('lets the link through when YouTube answers with %s', async (_, channels) => {
  stub(YT, channels);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await expect(google.exchangeCode('x')).resolves.toBe('rt');
});

it.each([
  ['youtubeSignupRequired', 401, 'nochannel'],
  ['insufficientPermissions', 403, 'noscope'],
  ['forbidden', 403, 'refused'],
])('names why playlists.insert refused with %s, as the link check would', async (r, status, expected) => {
  stub(YT, { status, body: reason(r) });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await expect(google.createPlaylist({ refreshToken: 'rt' }, { title: 't', videoIds: ['v'] })).rejects.toEqual(unusable(expected));
});
