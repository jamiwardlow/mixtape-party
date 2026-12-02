import { describe, expect, it } from 'vitest';
import { searchWithFallback } from '../fallbackSearch.js';
import { ServiceUnavailableError, type MusicServiceAdapter, type ServiceName, type TrackResult } from '../types.js';

const track = (service: ServiceName): TrackResult => ({ externalId: `${service}-1`, title: 'Song', artist: 'Artist', durationMs: 1000, service });

/** Only `search` matters to the fallback; the rest of the adapter contract is irrelevant here. */
function fake(service: ServiceName, outcome: TrackResult[] | Error) {
  const calls: string[] = [];
  const adapter = {
    service,
    search: async (q: string) => {
      calls.push(q);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  } as unknown as MusicServiceAdapter;
  return { adapter, calls };
}

const down = (service: ServiceName) => new ServiceUnavailableError(service, 'down');

describe('searchWithFallback', () => {
  it('returns YouTube Music results and never calls Apple', async () => {
    const ytm = fake('youtube_music', [track('youtube_music')]);
    const apple = fake('apple_music', [track('apple_music')]);
    const out = await searchWithFallback(ytm.adapter, apple.adapter, 'q');
    expect(out).toEqual({ results: [track('youtube_music')], noAudio: false });
    expect(apple.calls).toEqual([]);
  });

  it('falls back to Apple, flagged no-audio, when YouTube Music is empty', async () => {
    const out = await searchWithFallback(fake('youtube_music', []).adapter, fake('apple_music', [track('apple_music')]).adapter, 'q');
    expect(out).toEqual({ results: [track('apple_music')], noAudio: true });
  });

  it('falls back to Apple when YouTube Music is down', async () => {
    const out = await searchWithFallback(fake('youtube_music', down('youtube_music')).adapter, fake('apple_music', [track('apple_music')]).adapter, 'q');
    expect(out).toEqual({ results: [track('apple_music')], noAudio: true, degraded: true });
  });

  it('reports unavailable when both are down', async () => {
    const out = await searchWithFallback(fake('youtube_music', down('youtube_music')).adapter, fake('apple_music', down('apple_music')).adapter, 'q');
    expect(out).toEqual({ unavailable: true });
  });

  it('returns empty (not unavailable) when YouTube Music is empty and Apple is empty', async () => {
    const out = await searchWithFallback(fake('youtube_music', []).adapter, fake('apple_music', []).adapter, 'q');
    expect(out).toEqual({ results: [], noAudio: true });
  });

  it('lets non-availability errors through', async () => {
    const boom = new Error('bug');
    await expect(searchWithFallback(fake('youtube_music', boom).adapter, fake('apple_music', []).adapter, 'q')).rejects.toBe(boom);
  });
});
