import { normalize } from './deezerPreview.js';
import type { TrackRef } from './types.js';

/**
 * A title reduced to what identifies the recording: featured artists and remaster tags go (the catalogs
 * disagree on where they sit), every other version tag (Live, Radio Edit, 2019 Mix, …) stays (#203).
 */
export function titleKey(title: string): string {
  return normalize(
    title
      .replace(/\s*[([]\s*(?:feat\.?|ft\.|featuring|with)\s[^)\]]*[)\]]/gi, '')
      .replace(/\s+-\s*(?:feat\.?|ft\.|featuring)\s[^)\]]*/gi, '')
      .replace(/\s+(?:feat\.|ft\.|featuring)\s.*$/i, '')
      // Only a tag that is nothing but a remaster: "(Live / Remastered 2011)" keeps its Live.
      .replace(/\s*[([]\s*(?:\d{4}\s+)?remaster(?:ed)?(?:\s+(?:version|\d{4}))?\s*[)\]]/gi, '')
      .replace(/\s+-\s+(?:\d{4}\s+)?remaster(?:ed)?(?:\s+(?:version|\d{4}))?\s*$/i, ''),
  );
}

/** First credited artist: "Daft Punk, Pharrell Williams & Nile Rodgers" → "daftpunk". */
export const primaryArtistKey = (artist: string) => normalize(artist.split(/,|&|\s(?:feat\.?|ft\.|featuring)\s/i)[0]);

/** A submitted duration: absent, or a positive integer of milliseconds. `false` = invalid. */
export const parseDurationMs = (value: unknown): number | undefined | false =>
  value === undefined || value === null ? undefined : Number.isInteger(value) && (value as number) > 0 ? (value as number) : false;

/** Durations agree within 2 s; unknown (undefined/null) on either side counts as agreeing. */
export const sameDuration = (a?: number | null, b?: number | null): boolean =>
  a == null || b == null || Math.abs(a - b) <= 2000;

/**
 * Whether `hit` is the same recording as `track`: title (sans feat./remaster) and primary artist agree,
 * and so does the duration within 2 s. All-non-Latin names normalize to '' and never match.
 * Duration is skipped when either side lacks one (rows stored before #248, Bandcamp).
 */
export function isSameRecording(track: TrackRef, hit: TrackRef): boolean {
  const title = titleKey(track.title);
  return (
    title !== '' &&
    title === titleKey(hit.title) &&
    primaryArtistKey(track.artist) === primaryArtistKey(hit.artist) &&
    sameDuration(track.durationMs, hit.durationMs)
  );
}
