import { ServiceUnavailableError, type MusicServiceAdapter, type TrackResult } from './types.js';

export type FallbackSearchOutcome = { results: TrackResult[]; noAudio: boolean; degraded?: true } | { unavailable: true };

/**
 * YouTube Music first; Apple Music only when YouTube Music has nothing or is down (#236). Nothing is
 * merged across services, and Apple rows are no-audio picks (Apple previews can't be played, #247).
 */
export async function searchWithFallback(
  youtubeMusic: MusicServiceAdapter,
  apple: MusicServiceAdapter,
  query: string,
): Promise<FallbackSearchOutcome> {
  let degraded = false;
  try {
    const results = await youtubeMusic.search!(query);
    if (results.length > 0) return { results, noAudio: false };
  } catch (err) {
    if (!(err instanceof ServiceUnavailableError)) throw err;
    degraded = true;
  }
  try {
    return { results: await apple.search!(query), noAudio: true, ...(degraded && { degraded: true as const }) };
  } catch (err) {
    if (err instanceof ServiceUnavailableError) return { unavailable: true };
    throw err;
  }
}
