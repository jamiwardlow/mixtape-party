import { ServiceUnavailableError, type MusicServiceAdapter, type TrackResult } from './types.js';

export type FallbackSearchOutcome = { results: TrackResult[]; noAudio: boolean; degraded?: true } | { unavailable: true };

/** How long to skip YouTube Music after it reports unavailable (#263). */
export const BREAKER_MS = 2 * 60_000;
// ponytail: per-instance state, not shared across Cloud Run instances; each instance learns on its own first failure.
// Concurrent searches all probe once the window passes. Move to shared state if instances keep re-learning it.
let skipYtmUntil: number | null = null;

export function resetBreaker() {
  skipYtmUntil = null;
}

/**
 * YouTube Music first; Apple Music only when YouTube Music has nothing or is down (#236). Nothing is
 * merged across services, and Apple rows are no-audio picks (Apple previews can't be played, #247).
 */
export async function searchWithFallback(
  youtubeMusic: MusicServiceAdapter,
  apple: MusicServiceAdapter,
  query: string,
  now = Date.now(),
): Promise<FallbackSearchOutcome> {
  // Throttled YouTube Music hangs until the timeout rather than failing fast, and the block covers a whole
  // window, so after one failure skip it for a while instead of making every search wait (#263).
  const probing = skipYtmUntil !== null;
  let degraded = probing && now < skipYtmUntil!;
  if (!degraded) {
    try {
      const results = await youtubeMusic.search!(query);
      // Only a search that started while the breaker was open may close it; one that began before the
      // outage and finished after it opened proves nothing.
      if (probing && skipYtmUntil !== null) {
        skipYtmUntil = null;
        console.log('youtube music breaker closed');
      }
      if (results.length > 0) return { results, noAudio: false };
    } catch (err) {
      if (!(err instanceof ServiceUnavailableError)) throw err;
      if (skipYtmUntil === null) console.error('youtube music breaker opened', err.message);
      skipYtmUntil = Math.max(skipYtmUntil ?? 0, now + BREAKER_MS);
      degraded = true;
    }
  }
  try {
    return { results: await apple.search!(query), noAudio: true, ...(degraded && { degraded: true as const }) };
  } catch (err) {
    if (err instanceof ServiceUnavailableError) return { unavailable: true };
    throw err;
  }
}
