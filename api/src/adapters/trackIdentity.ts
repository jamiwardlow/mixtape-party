import { normalize } from './deezerPreview.js';
import type { TrackRef } from './types.js';

/**
 * A title reduced to what identifies the recording: featured artists and remaster tags go (the catalogs
 * disagree on where they sit), every other version tag (Live, Radio Edit, 2019 Mix, …) stays (#203). A Live tag
 * keeps only "Live": catalogs disagree on the venue ("Live at MSG 1973" vs "Live"), and duration tells live takes apart.
 */
export function titleKey(title: string): string {
  return normalize(searchTitle(title).replace(/[([]\s*live\b[^)\]]*[)\]]/gi, '(Live)'));
}

/** A title without the feat./remaster tags {@link titleKey} ignores: Apple finds nothing for "X (2005 Remaster)" when its own title is "X". */
export function searchTitle(title: string): string {
  return (
    title
      // One nested bracket allowed: "(feat. UGK (Underground Kingz) & Project Pat)".
      .replace(/\s*[([]\s*(?:feat\.?|ft\.|featuring|with)\s(?:[^()[\]]|[([][^)\]]*[)\]])*[)\]]/gi, '')
      .replace(/\s+-\s*(?:feat\.?|ft\.|featuring)\s[^)\]]*/gi, '')
      .replace(/\s+(?:feat\.|ft\.|featuring)\s.*$/i, '')
      // Only a tag that is nothing but a remaster: "(Live / Remastered 2011)" keeps its Live.
      .replace(/\s*[([]\s*(?:\d{4}\s+)?remaster(?:ed)?(?:\s+(?:version|\d{4}))?\s*[)\]]/gi, '')
      .replace(/\s+-\s+(?:\d{4}\s+)?remaster(?:ed)?(?:\s+(?:version|\d{4}))?\s*$/i, '')
      .trim()
  );
}

/** Every credited artist, "The" dropped (catalogs disagree on it): "The Toadies" → {"toadies"}; "A, B & C" → {a, b, c}. */
export const artistKeys = (artist: string) =>
  artist
    .split(/,|&|\sand\s|\sw\/\s*|\s(?:feat\.?|ft\.|featuring|with)\s/i)
    .map((a) => normalize(a.trim().replace(/^the\s+/i, '')))
    .filter(Boolean);

/** A submitted duration: absent, or a positive integer of milliseconds. `false` = invalid. */
export const parseDurationMs = (value: unknown): number | undefined | false =>
  value === undefined || value === null ? undefined : Number.isInteger(value) && (value as number) > 0 ? (value as number) : false;

/** Durations agree within 2 s; unknown (undefined/null) on either side counts as agreeing. */
export const sameDuration = (a?: number | null, b?: number | null): boolean =>
  a == null || b == null || Math.abs(a - b) <= 2000;

const sharesArtist = (a: string, b: string) => {
  const keys = artistKeys(b);
  return artistKeys(a).some((k) => keys.includes(k));
};

/**
 * Whether `hit` is the same recording as `track`: title (sans feat./remaster) agrees, at least one credited artist is shared,
 * and so does the duration within 2 s. All-non-Latin names normalize to '' and never match.
 * Duration is skipped when either side lacks one (rows stored before #248, Bandcamp).
 */
export function isSameRecording(track: TrackRef, hit: TrackRef): boolean {
  const title = titleKey(track.title);
  return (
    title !== '' &&
    title === titleKey(hit.title) &&
    sharesArtist(track.artist, hit.artist) &&
    sameDuration(track.durationMs, hit.durationMs)
  );
}
