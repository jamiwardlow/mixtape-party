import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BREAKER_MS, resetBreaker, searchWithFallback } from '../fallbackSearch.js';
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

beforeEach(() => resetBreaker());
afterEach(() => vi.restoreAllMocks());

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

describe('YouTube Music breaker', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('skips YouTube Music within the window after a timeout, retries after it, and a success closes it', async () => {
    const apple = fake('apple_music', [track('apple_music')]);
    const flaky = fake('youtube_music', down('youtube_music'));
    await searchWithFallback(flaky.adapter, apple.adapter, 'a', 0);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('opened'), 'down');

    const healthy = fake('youtube_music', [track('youtube_music')]);
    const skipped = await searchWithFallback(healthy.adapter, apple.adapter, 'b', BREAKER_MS - 1);
    expect(skipped).toEqual({ results: [track('apple_music')], noAudio: true, degraded: true });
    expect(healthy.calls).toEqual([]);

    const back = await searchWithFallback(healthy.adapter, apple.adapter, 'c', BREAKER_MS);
    expect(back).toEqual({ results: [track('youtube_music')], noAudio: false });
    expect(healthy.calls).toEqual(['c']);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('closed'));

    await searchWithFallback(healthy.adapter, apple.adapter, 'd', BREAKER_MS + 1);
    expect(healthy.calls).toEqual(['c', 'd']);
  });

  it('reopens when YouTube Music fails again after the window', async () => {
    const apple = fake('apple_music', [track('apple_music')]);
    const flaky = fake('youtube_music', down('youtube_music'));
    await searchWithFallback(flaky.adapter, apple.adapter, 'a', 0);
    await searchWithFallback(flaky.adapter, apple.adapter, 'b', BREAKER_MS);
    await searchWithFallback(flaky.adapter, apple.adapter, 'c', BREAKER_MS + 1);
    expect(flaky.calls).toEqual(['a', 'b']);
  });

  it('is not closed by a search that started before it opened', async () => {
    const apple = fake('apple_music', [track('apple_music')]);
    let release!: () => void;
    const slow = {
      search: () => new Promise<TrackResult[]>((r) => (release = () => r([track('youtube_music')]))),
    } as unknown as MusicServiceAdapter;
    const stale = searchWithFallback(slow, apple.adapter, 'slow', 0);
    await searchWithFallback(fake('youtube_music', down('youtube_music')).adapter, apple.adapter, 'a', 1);
    release();
    await stale;
    const ytm = fake('youtube_music', [track('youtube_music')]);
    await searchWithFallback(ytm.adapter, apple.adapter, 'b', 2);
    expect(ytm.calls).toEqual([]);
  });

  it('does not open on non-availability errors or empty results', async () => {
    const apple = fake('apple_music', []);
    await expect(searchWithFallback(fake('youtube_music', new Error('bug')).adapter, apple.adapter, 'a', 0)).rejects.toThrow('bug');
    await searchWithFallback(fake('youtube_music', []).adapter, apple.adapter, 'b', 1);
    const ytm = fake('youtube_music', []);
    await searchWithFallback(ytm.adapter, apple.adapter, 'c', 2);
    expect(ytm.calls).toEqual(['c']);
    expect(console.error).not.toHaveBeenCalled();
  });
});
