import { describe, expect, it } from 'vitest';
import { open, seal } from '../secretBox.js';

describe('secretBox', () => {
  it('round-trips, and refuses a wrong secret or tampering', () => {
    const sealed = seal('refresh-token', 's1');
    expect(sealed).not.toContain('refresh-token');
    expect(open(sealed, 's1')).toBe('refresh-token');
    expect(open(sealed, 's2')).toBeNull();
    expect(open(sealed.slice(0, -2) + (sealed.endsWith('AA') ? 'BB' : 'AA'), 's1')).toBeNull();
  });
});
