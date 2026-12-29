import { describe, expect, it } from 'vitest';
import { isSameRecording, titleKey } from '../trackIdentity.js';

const t = (title: string, artist = 'Johnny Cash', durationMs?: number) => ({ title, artist, durationMs });

describe('isSameRecording', () => {
  it('ignores case, punctuation, feat. and remaster tags', () => {
    expect(isSameRecording(t('Get Lucky', 'Daft Punk'), t('GET LUCKY (feat. Pharrell Williams)', 'Daft Punk, Pharrell Williams'))).toBe(true);
    expect(isSameRecording(t('Hurt'), t('Hurt - 2011 Remaster'))).toBe(true);
    expect(titleKey('Sippin On Some Syrup (feat. UGK (Underground Kingz) & Project Pat)')).toBe(titleKey('Sippin On Some Syrup'));
  });
  it('keeps version tags distinct', () => {
    expect(isSameRecording(t('Hurt'), t('Hurt (Live)'))).toBe(false);
    expect(isSameRecording(t('Hurt'), t('Hurt (2019 Mix)'))).toBe(false);
    expect(titleKey('Hurt (Live / Remastered 2011)')).toContain('live');
  });
  it('ignores the venue in a Live tag, letting duration tell live takes apart', () => {
    const msg = t('No Quarter (Live at MSG 1973) [Remaster]', 'Led Zeppelin', 639_000);
    expect(isSameRecording(msg, t('No Quarter (Live)', 'Led Zeppelin', 638_320))).toBe(true);
    expect(isSameRecording(msg, t('No Quarter (Live)', 'Led Zeppelin', 559_680))).toBe(false); // Celebration Day
    expect(isSameRecording(msg, t('No Quarter', 'Led Zeppelin', 639_000))).toBe(false);
  });
  it('accepts duration within 2 s, rejects beyond', () => {
    expect(isSameRecording(t('Hurt', 'Johnny Cash', 217_000), t('Hurt', 'Johnny Cash', 219_000))).toBe(true);
    expect(isSameRecording(t('Hurt', 'Johnny Cash', 217_000), t('Hurt', 'Johnny Cash', 219_001))).toBe(false);
  });
  it('skips duration when either side lacks it', () => {
    expect(isSameRecording(t('Hurt', 'Johnny Cash', 217_000), t('Hurt'))).toBe(true);
  });
  it('stays separate when unsure', () => {
    expect(isSameRecording(t('Hurt', 'Nine Inch Nails'), t('Hurt'))).toBe(false);
    expect(isSameRecording(t('Old Town Road', 'Lil Nas X & Billy Ray Cyrus'), t('Old Town Road', 'Lil Nas X'))).toBe(true);
    expect(isSameRecording(t('夜に駆ける', 'YOASOBI'), t('夜に駆ける', 'YOASOBI'))).toBe(false);
  });
});

describe('isSameRecording artist credits', () => {
  const t = (title: string, artist: string) => ({ title, artist });
  it('ignores a leading "The"', () => {
    expect(isSameRecording(t('Possum Kingdom', 'The Toadies'), t('Possum Kingdom', 'Toadies'))).toBe(true);
  });
  it('matches any credited artist, not just the first', () => {
    expect(
      isSameRecording(t('Pierrot lunaire: Der Dandy', 'Jan DeGaetani'), t('Pierrot lunaire: Der Dandy', 'Arthur Weisberg, Contemporary Chamber Ensemble & Jan De Gaetani')),
    ).toBe(true);
  });
  it('splits credits on "w/"', () => {
    expect(
      isSameRecording(t('Pierrot lunaire, Op. 21: Part I, Der Dandy', 'Jan DeGaetani w/ The Contemporary Chamber Ensemble'), t('Pierrot lunaire, Op. 21: Part I, Der Dandy', 'Arthur Weisberg, Contemporary Chamber Ensemble & Jan De Gaetani')),
    ).toBe(true);
  });
  it('still rejects a different artist', () => {
    expect(isSameRecording(t('Possum Kingdom', 'The Toadies'), t('Possum Kingdom', 'Ryan Bingham'))).toBe(false);
  });
});
