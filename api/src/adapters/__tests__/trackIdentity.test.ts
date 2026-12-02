import { describe, expect, it } from 'vitest';
import { isSameRecording, titleKey } from '../trackIdentity.js';

const t = (title: string, artist = 'Johnny Cash', durationMs?: number) => ({ title, artist, durationMs });

describe('isSameRecording', () => {
  it('ignores case, punctuation, feat. and remaster tags', () => {
    expect(isSameRecording(t('Get Lucky', 'Daft Punk'), t('GET LUCKY (feat. Pharrell Williams)', 'Daft Punk, Pharrell Williams'))).toBe(true);
    expect(isSameRecording(t('Hurt'), t('Hurt - 2011 Remaster'))).toBe(true);
  });
  it('keeps version tags distinct', () => {
    expect(isSameRecording(t('Hurt'), t('Hurt (Live)'))).toBe(false);
    expect(isSameRecording(t('Hurt'), t('Hurt (2019 Mix)'))).toBe(false);
    expect(titleKey('Hurt (Live / Remastered 2011)')).toContain('live');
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
