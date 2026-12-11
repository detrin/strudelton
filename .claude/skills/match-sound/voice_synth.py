"""Remake a processed voice (hard-tuned lead, harmonies, vocoder-like) as a
Strudel wavetable synth.

Per grid step (default a 32nd) it finds the notes sounding (NNLS over
harmonic templates, up to --voices at once), refines their pitch, and reads
each note's harmonic amplitudes off the recording. Every note becomes one
wavetable voice that sweeps through one frame per step (wt + wtenv), so the
pitch is the tuned note and the timbre the voice's own; the energy between
the harmonics (breath, consonants) becomes white noise in four bands, level
per step. Writes NAME.wav (the table, frames of 2048 samples) and
NAME.strudel next to --out.

Use the isolated vocal (e.g. a Demucs vocals stem), not the mix:

  python3 -I voice_synth.py vocals.wav --t0 240.3 --bpm 153.35 --bars 16 \\
      --name wt_song_voice --out /tmp/song/voice

then put the table where the app serves it (~/.strudelton/takes/NAME.wav is
/__library/takes/NAME.wav) and open the .strudel file. The gains assume
Strudel 1.3 (a wavetable at gain 1 plays its frame about 15 dB down; white
noise through bandf(FC).bandq(1.2) as measured in NOISE_DB below).
"""
import argparse
import json
from math import gcd

import numpy as np
from scipy.io import wavfile
from scipy.optimize import nnls
from scipy.signal import resample_poly

SR = 44100
# Third-octave band power (dB) of Strudel's white noise at gain 0.5 through
# bandf(FC).bandq(1.2), FC = 1500, 3000, 6000, 12000 Hz, rendered offline.
NOISE_FC = [1500, 3000, 6000, 12000]
NOISE_DB = [
    [-33.3, -30.4, -26.7, -25.4, -25.9, -28.1, -28.8, -30.5, -32.3, -33.6, -35.0, -36.7, -39.2, -42.6],
    [-40.5, -38.0, -34.1, -31.0, -27.4, -24.7, -22.1, -22.9, -24.9, -26.7, -28.4, -30.3, -32.9, -36.4],
    [-47.2, -44.9, -41.3, -38.5, -35.4, -32.6, -28.1, -24.4, -21.4, -19.5, -20.4, -22.8, -25.9, -29.7],
    [-55.3, -53.0, -49.5, -46.9, -43.9, -41.3, -37.2, -34.1, -31.2, -27.4, -23.2, -18.8, -16.8, -20.3],
]
EDGES = 700 * 2 ** (np.arange(0, 15) / 3)
WAVETABLE_GAIN = 10 ** (15 / 20)


def hz(m):
    return 440 * 2 ** ((m - 69) / 12)


def load(path):
    sr, raw = wavfile.read(path)
    x = raw.astype(float)
    if raw.dtype.kind == 'i':
        x /= np.iinfo(raw.dtype).max
    if x.ndim > 1:
        x = x.mean(1)
    if sr != SR:
        g = gcd(SR, sr)
        x = resample_poly(x, SR // g, sr // g)
    return x


def analyse(x, a):
    step = 240 / a.bpm / a.div
    nf = 8192
    f = np.fft.rfftfreq(nf, 1 / SR)
    sel = f < 3000
    F = f[sel]
    notes_range = list(range(a.lo, a.hi))
    D = []
    for m in notes_range:
        t = np.zeros_like(F)
        for k in range(1, 40):
            if k * hz(m) > 3000:
                break
            t += np.exp(-0.5 * ((F - k * hz(m)) / (6 + 0.004 * k * hz(m))) ** 2)
        D.append(t / np.linalg.norm(t))
    D = np.array(D).T

    def window(t_center, n):
        i = int(t_center * SR) - n // 2
        seg = x[max(i, 0) : max(i, 0) + n]
        return np.pad(seg, (0, n - len(seg)))

    def acts(t_center):
        X = np.abs(np.fft.rfft(window(t_center, 4096) * np.hanning(4096), nf))[sel] ** 0.6
        return nnls(D, X)[0]

    W = np.hanning(2048)
    nz = 1 << 15
    fz = np.fft.rfftfreq(nz, 1 / SR)

    def peak(S, fr, tol):
        lo, hi = np.searchsorted(fz, [fr - tol, fr + tol])
        if hi <= lo:
            return 0.0, fr
        j = lo + int(np.argmax(S[lo:hi]))
        return S[j], fz[j]

    steps = []
    for s in range(a.bars * a.div):
        tc = a.t0 + (s + 0.5) * step
        seg = window(tc, int(step * SR))
        if 20 * np.log10(np.sqrt(np.mean(seg**2)) + 1e-9) < a.floor:
            steps.append([])
            continue
        c = sum(acts(tc + d * step / 3) for d in (-1, 0, 1))
        o = np.argsort(-c)
        notes = [notes_range[j] for j in o[: a.voices + 2] if c[j] >= c[o[0]] * a.rel][: a.voices]
        S = np.abs(np.fft.rfft(window(tc, 2048) * W, nz)) * 2 / W.sum()
        # a note whose sub-octave fundamental is there is that lower note
        moved = []
        for m in notes:
            low = m - 12
            if low >= a.lo and low not in notes and low not in moved:
                own = max(peak(S, k * hz(m), 0.02 * k * hz(m))[0] for k in range(1, 5))
                if peak(S, hz(low), 0.02 * hz(low))[0] >= own * 0.1 or peak(S, 3 * hz(low), 0.06 * hz(low))[0] >= own * 0.2:
                    m = low
            if m not in moved:
                moved.append(m)
        notes = moved
        f0s = {}
        for m in notes:
            num = den = 0.0
            for k in range(1, 9):
                amp, fpk = peak(S, k * hz(m), 0.025 * k * hz(m))
                num += amp * fpk / k
                den += amp
            f0s[m] = num / den if den else hz(m)
            if abs(1200 * np.log2(f0s[m] / hz(m))) > 45:
                f0s[m] = hz(m)
        # a partial shared by two notes goes to the stronger note
        claim, taken = {}, []
        for m in notes:
            f0, hs = f0s[m], []
            for k in range(1, int(a.fmax / f0) + 1):
                if any(abs(k * f0 - fr) < 15 for fr in taken):
                    continue
                taken.append(k * f0)
                hs.append((k, peak(S, k * f0, min(0.3 * f0, 12 + 0.006 * k * f0))[0]))
            claim[m] = hs
        energy = {m: sum(v * v for _, v in claim[m]) for m in notes}
        top = max(energy.values(), default=0)
        steps.append([(m, f0s[m], claim[m]) for m in notes if energy[m] >= top * 0.05])
    return step, steps


def notes_and_frames(steps, voices):
    lanes, open_, segs = [None] * voices, {}, []
    for s, st in enumerate(steps):
        present = {m for m, _, _ in st}
        for v in range(voices):
            if lanes[v] is not None and lanes[v] not in present:
                segs.append(open_.pop(v))
                lanes[v] = None
        for m, f0, harm in st:
            if m in lanes:
                open_[lanes.index(m)][3].append((f0, harm))
            else:
                v = lanes.index(None)
                lanes[v] = m
                open_[v] = (v, m, s, [(f0, harm)])
    segs += open_.values()
    ph = np.arange(2048) / 2048
    frames, events = [], []
    for v, _, s0, hs in sorted(segs, key=lambda g: (g[0], g[2])):
        f0 = float(np.median([f for f, _ in hs]))
        frs = []
        for _, harm in hs:
            fr = np.zeros(2048)
            for k, amp in harm:
                fr += amp * np.sin(2 * np.pi * k * ph)
            frs.append(fr)
        top = max(np.abs(fr).max() for fr in frs)
        if top < 1e-6:
            continue
        events.append((v, s0, len(hs), round(69 + 12 * np.log2(f0 / 440), 2), len(frames), top))
        frames += [fr / top for fr in frs]
    return frames, events


def breath(x, a, step, steps):
    C = 10 ** (np.array(NOISE_DB).T / 10)
    out = [[] for _ in NOISE_FC]
    W = np.hanning(2048)
    nz = 1 << 14
    f = np.fft.rfftfreq(nz, 1 / SR)
    for s, st in enumerate(steps):
        i = int((a.t0 + (s + 0.5) * step) * SR) - 1024
        seg = np.pad(x[max(i, 0) : max(i, 0) + 2048], (0, 2048 - len(x[max(i, 0) : max(i, 0) + 2048])))
        X = (np.abs(np.fft.rfft(seg * W, nz)) * 2 / W.sum()) ** 2
        keep = np.ones_like(f, bool)
        for m, f0, _ in st:
            for k in range(1, int(20000 / f0) + 1):
                keep &= np.abs(f - k * f0) > 40
        R = []
        for lo, hi in zip(EDGES, EDGES[1:]):
            band = (f >= lo) & (f < hi)
            R.append(X[band & keep].mean() * band.sum() if (band & keep).any() else 0)
        for j, wj in enumerate(nnls(C, np.array(R))[0]):
            out[j].append(round(float(0.5 * np.sqrt(wj) * a.breath), 4))
    return out


def code(a, step, nframes, events, noise):
    n = a.bars * a.div
    url = a.url or f'/__library/takes/{a.name}.wav'
    lines = [f"samples({{ {a.name}: '{url}' }})", f'setcpm({a.bpm:g}/4)', '',
             f'// notes: [start, length] in steps of 1/{a.div} bar, MIDI note, first frame, frames to sweep, level']
    for v in range(a.voices):
        ev = [e for e in events if e[0] == v]
        body = ','.join(f'[{s0},{ln},{m:g},{i0 / (nframes - 1):.6g},{(ln - 1) / (nframes - 1):.6g},{g:.4g}]' for _, s0, ln, m, i0, g in ev)
        lines.append(f'const V{v + 1} = [{body}]')
    for fc, g in zip(NOISE_FC, noise):
        lines.append(f'const N{fc} = [' + ','.join(f'{v:.3g}' if v >= 0.002 else '0' for v in g) + ']')
    lines += ['', f'const STEP = {step:.6f} // seconds per step',
              "// each note sweeps through its frames: the voice's harmonics, step by step",
              'const voice = (V) => {', '  const parts = []; let t = 0',
              '  for (const [s, len, m, wt, env, g] of V) {', '    if (s > t) parts.push([s - t, silence])',
              '    parts.push([len, note(m).wt(wt).wtenv(env).wtattack(Math.max(len - 1, 0.001) * STEP).wtdecay(0).wtsustain(1).gain(g)])',
              '    t = s + len', '  }', f'  if (t < {n}) parts.push([{n} - t, silence])', f'  return timeCat(...parts).slow({a.bars})', '}',
              '// breath and consonants: white noise in four bands, level per step',
              f'const breath = (G) => fastcat(...G.map((g) => g ? sound("white").gain(g) : silence)).slow({a.bars})', '']
    for v in range(a.voices):
        if any(e[0] == v for e in events):
            lines.append(f'voice{v + 1}: voice(V{v + 1}).sound("{a.name}").attack(0.004).release(0.02).postgain({WAVETABLE_GAIN:.2f})')
    for j, fc in enumerate(NOISE_FC):
        lines.append(f'breath{j + 1}: breath(N{fc}).bandf({fc}).bandq(1.2).attack(0.005).release(0.01)')
    return '\n'.join(lines) + '\n'


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('file', help='the isolated voice (WAV)')
    p.add_argument('--t0', type=float, required=True, help='time of bar 1 (s)')
    p.add_argument('--bpm', type=float, required=True)
    p.add_argument('--bars', type=int, default=16)
    p.add_argument('--div', type=int, default=32, help='steps per bar')
    p.add_argument('--voices', type=int, default=3, help='notes at once, at most')
    p.add_argument('--rel', type=float, default=0.25, help='a second note needs this share of the strongest one')
    p.add_argument('--lo', type=int, default=50, help='lowest MIDI note')
    p.add_argument('--hi', type=int, default=84, help='highest MIDI note')
    p.add_argument('--floor', type=float, default=-40, help='steps quieter than this (dBFS) are rests')
    p.add_argument('--fmax', type=float, default=16000, help='highest harmonic (Hz)')
    p.add_argument('--breath', type=float, default=0.6, help='noise level re measured (0.6 scored best)')
    p.add_argument('--name', required=True, help='sound name, wt_*')
    p.add_argument('--url', help='where the app loads the table (default /__library/takes/NAME.wav)')
    p.add_argument('--out', required=True, help='path prefix for NAME.wav and NAME.strudel')
    a = p.parse_args()
    if not a.name.startswith('wt_'):
        p.error('--name must start with wt_ (Strudel plays wt_* sounds as wavetables)')
    x = load(a.file)
    step, steps = analyse(x, a)
    frames, events = notes_and_frames(steps, a.voices)
    if len(frames) < 2:
        raise SystemExit('No notes found: check --t0, --floor and that the file is the voice.')
    tab = np.concatenate(frames) * 0.98
    wavfile.write(f'{a.out}.wav', SR, (tab * 32767).astype(np.int16))
    noise = breath(x, a, step, steps)
    with open(f'{a.out}.strudel', 'w') as fh:
        fh.write(code(a, step, len(frames), events, noise))
    print(f'{len(frames)} frames, {len(events)} notes, {a.bars * a.div} steps of {step * 1000:.1f} ms')
    print(f'wrote {a.out}.wav and {a.out}.strudel')
    print(json.dumps({'notes per voice': [sum(1 for e in events if e[0] == v) for v in range(a.voices)]}))


if __name__ == '__main__':
    main()
