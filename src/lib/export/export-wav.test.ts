import { describe, expect, it } from 'vitest';
import { cpsOf, songBars } from './export-wav';

describe('songBars', () => {
  it('is the longest arrangement in the song', () => {
    expect(
      songBars([
        { type: 'sound-node', data: { pattern: 'bd*4' } },
        { type: 'arrange-node', data: { bars: '0'.repeat(8) + '1'.repeat(8) } },
        { type: 'arrange-node', data: { bars: '1'.repeat(80) } },
        { type: 'arrange-node', data: { bars: '11110000' } },
      ]),
    ).toBe(80);
  });

  it('is 16 for a song that only loops', () => {
    expect(songBars([{ type: 'sound-node', data: { pattern: 'bd*4' } }])).toBe(
      16,
    );
    expect(songBars([])).toBe(16);
  });
});

describe('cpsOf', () => {
  it('turns beats per minute into cycles per second', () => {
    expect(cpsOf('160', '4')).toBeCloseTo(2 / 3);
    expect(cpsOf('120', '4')).toBe(0.5);
  });

  it('is 0 for a tempo that is not one', () => {
    expect(cpsOf('', '4')).toBe(0);
    expect(cpsOf('120', '0')).toBe(0);
  });
});
