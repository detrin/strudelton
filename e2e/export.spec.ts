import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { openFresh, typeCode } from './helpers';

/** The samples of a 16-bit WAV, per channel, and its rate. */
function readWav(file: string) {
  const bytes = readFileSync(file);
  const channels = bytes.readUInt16LE(22);
  const rate = bytes.readUInt32LE(24);
  const frames = (bytes.length - 44) / (channels * 2);
  const left = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame++)
    left[frame] = bytes.readInt16LE(44 + frame * channels * 2) / 32768;
  return { left, rate, seconds: frames / rate };
}
const peak = (samples: Float32Array) =>
  samples.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
const rms = (samples: Float32Array) =>
  Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);

// Synths, a worklet effect, reverb and a line arranged to start later.
const SONG = `setcpm(120/4)
tone: note("c3 e3 g3 c4").sound("sawtooth").lpf(900).shape(0.3).room(0.4)
late: note("c5*8").sound("square").decay(0.05).sustain(0).mask("<0 1>")
`;

test('exports the song to a WAV file without playing it', async ({ page }) => {
  test.setTimeout(90_000);
  await openFresh(page);
  await typeCode(page, SONG);

  await page.getByRole('button', { name: 'Export to WAV' }).click();
  await page.getByLabel('Bars to export').fill('2');
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.getByRole('button', { name: 'Export WAV' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.wav$/);
  const { left, rate, seconds } = readWav(await download.path());

  // 2 bars of 2 seconds, and 3 seconds for the reverb to ring out.
  expect(seconds).toBeCloseTo(7, 1);
  const bar = (index: number) =>
    left.subarray(index * 2 * rate, (index + 1) * 2 * rate);
  expect(rms(bar(0))).toBeGreaterThan(0.01);
  // The second bar has the line that starts later: more is playing.
  expect(rms(bar(1))).toBeGreaterThan(rms(bar(0)) * 1.05);
  // The end is the reverb's tail, fading to nothing.
  expect(rms(left.subarray(6.5 * rate))).toBeLessThan(0.002);
  // Through the limiter: under full scale.
  expect(peak(left)).toBeLessThan(0.95);

  // Nothing started playing, and the frame that rendered is gone.
  await expect(page.getByRole('button', { name: 'Export WAV' })).toBeEnabled();
  await expect(page.locator('iframe')).toHaveCount(0);
});
