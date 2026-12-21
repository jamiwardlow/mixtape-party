import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AppleMusicAdapter, signDeveloperToken, type AppleMusicConfig, type AppleTransport } from '../appleMusicAdapter.js';
import { runMusicServiceAdapterContractTests } from '../contract.js';
import { ServiceUnavailableError } from '../types.js';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const config: AppleMusicConfig = {
  teamId: 'TEAM123456',
  keyId: 'KEY1234567',
  privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};

const song = (id: string, name: string, artistName: string, durationInMillis = 200_000) => ({
  id,
  attributes: { name, artistName, durationInMillis, isrc: `ISRC${id}`, url: `https://music.apple.com/us/song/${id}` },
});
const respond =
  (...songs: ReturnType<typeof song>[]): AppleTransport =>
  async () => ({ results: { songs: { data: songs } } });

runMusicServiceAdapterContractTests(
  'apple_music (fake transport)',
  () => new AppleMusicAdapter(config, respond(song('1', 'Dreams', 'Fleetwood Mac'))),
);

describe('AppleMusicAdapter', () => {
  it('signs an ES256 developer token Apple can verify', () => {
    const [h, p, s] = signDeveloperToken(config, 1000).split('.');
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KEY1234567' });
    expect(JSON.parse(Buffer.from(p, 'base64url').toString())).toMatchObject({ iss: 'TEAM123456', iat: 1000 });
    const ok = verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
    expect(ok).toBe(true);
  });

  it('is unavailable when unconfigured, and on a response with no `results`', async () => {
    await expect(new AppleMusicAdapter(null).search('x')).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(new AppleMusicAdapter(config, async () => ({})).search('x')).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(await new AppleMusicAdapter(config, async () => ({ results: {} })).search('x')).toEqual([]);
  });

  it('match retries on the title alone when the title+artist query finds nothing', async () => {
    const hit = song('83161001', 'Pierrot lunaire, Op. 21: Part I, Der Dandy', 'Arthur Weisberg, Contemporary Chamber Ensemble & Jan De Gaetani', 83_600);
    const transport: AppleTransport = async (path) => ({
      results: path.includes('Jan%20DeGaetani') ? {} : { songs: { data: [song('1', 'Other', 'Someone'), hit] } },
    });
    const ref = { title: 'Pierrot lunaire, Op. 21: Part I, Der Dandy', artist: 'Jan DeGaetani w/ The Contemporary Chamber Ensemble', service: 'youtube_music' as const };
    expect((await new AppleMusicAdapter(config, transport).match(ref))?.externalId).toBe('83161001');
  });

  it('match searches without a remaster tag Apple does not carry', async () => {
    const transport: AppleTransport = async (path) => ({
      results: /Remaster/i.test(decodeURIComponent(path)) ? {} : { songs: { data: [song('9', '10:15 Saturday Night', 'The Cure', 222_093)] } },
    });
    const ref = { title: '10:15 Saturday Night (2005 Remaster)', artist: 'The Cure', durationMs: 222_000 };
    expect((await new AppleMusicAdapter(config, transport).match(ref))?.externalId).toBe('9');
  });

  it('match accepts only the same recording', async () => {
    const adapter = new AppleMusicAdapter(config, respond(song('1', 'Dreams (Live)', 'Fleetwood Mac', 300_000), song('2', 'Dreams', 'Fleetwood Mac')));
    const ref = { title: 'Dreams', artist: 'Fleetwood Mac', durationMs: 200_500 };
    expect((await adapter.match(ref))?.externalId).toBe('2');
    expect(await new AppleMusicAdapter(config, respond(song('3', 'Other', 'Someone'))).match(ref)).toBeNull();
  });

  it('resolveSubmission: 400 for an unknown track, 503 for an outage', async () => {
    const req = { externalId: '9', title: 'Dreams', artist: 'Fleetwood Mac' };
    expect(await new AppleMusicAdapter(config, respond()).resolveSubmission(req)).toMatchObject({ status: 400 });
    expect(await new AppleMusicAdapter(null).resolveSubmission(req)).toMatchObject({ status: 503 });
  });

  it('never offers a preview, and ids are numeric', async () => {
    const adapter = new AppleMusicAdapter(null);
    expect(await adapter.getPreviewUrl()).toBeNull();
    expect(adapter.isTrackId('1440857781')).toBe(true);
    expect(adapter.isTrackId('abc')).toBe(false);
  });
});
