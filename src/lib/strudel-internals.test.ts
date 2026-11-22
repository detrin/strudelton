import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as strudel from '@strudel/web';
import {
  DEFAULT_CEILING,
  STRUDEL_VERSION,
  limiterSettings,
} from './strudel-internals';

describe("Strudel's internals", () => {
  it('are used against the version they were checked with', () => {
    const { version } = JSON.parse(
      readFileSync('node_modules/@strudel/web/package.json', 'utf8'),
    ) as { version: string };
    // A new Strudel: check src/lib/strudel-internals.ts (and what it
    // wraps) still holds, then update STRUDEL_VERSION.
    expect(version).toBe(STRUDEL_VERSION);
  });

  it('are all still exported', () => {
    for (const name of [
      'analysers',
      'getAudioContext',
      'getSuperdoughAudioController',
      'loadWorklets',
      'resetGlobalEffects',
      'setAudioContext',
      'setSuperdoughAudioController',
      'soundMap',
      'superdough',
    ])
      expect(strudel, name).toHaveProperty(name);
  });
});

describe('the master limiter', () => {
  it("starts at -3 dBFS, trimming out the browser's make-up gain", () => {
    const { threshold, trim } = limiterSettings(DEFAULT_CEILING);
    expect(threshold).toBe(-3);
    // make-up: 0.6 * 3 dB * (1 - 1/20) = 1.71 dB
    expect(20 * Math.log10(trim)).toBeCloseTo(-1.71, 2);
  });

  it("takes a song's ceiling, kept between -24 and -0.1 dBFS", () => {
    expect(limiterSettings(-0.5).threshold).toBe(-0.5);
    expect(20 * Math.log10(limiterSettings(-0.5).trim)).toBeCloseTo(-0.285, 3);
    expect(limiterSettings(2).threshold).toBe(-0.1);
    expect(limiterSettings(-60).threshold).toBe(-24);
    expect(limiterSettings(Number.NaN).threshold).toBe(DEFAULT_CEILING);
  });
});
