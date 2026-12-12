# voice_chain.py VOICE OUTDIR --root PC --chord 0,7,12 --bass "8,7,0" [--bpm 153.35 --start S --dur D]
# The reasonsnotto voice chain, for any recorded voice (no audio from the track):
#   lead:   the voice hard-tuned to the minor scale of ROOT (formants kept)
#   chord:  the voice copied onto fixed chord notes (ROOT octave 3 + CHORD semitones), formants kept
#   growl:  the voice copied onto the bass line (one note per 2 bars, ROOT octave 1 + BASS), formants
#           NOT kept, so its harmonics are the sung note's (the dark growl)
#   --double C: each copy twice, C cents up and down, left and right; --spread 0-1 how far apart
# Each piece where sung note and target are constant is shifted by one ratio (rubberband), crossfaded.
# Writes OUTDIR/{lead,c0,c1,...,growl}.wav and notes.json (bass per bar, sung notes).
import argparse, json, os, subprocess, tempfile, numpy as np, scipy.io.wavfile as w
from scipy.signal import resample_poly
ap = argparse.ArgumentParser(); ap.add_argument('voice'); ap.add_argument('out')
ap.add_argument('--root', type=int, required=True); ap.add_argument('--chord', default='0,7,12'); ap.add_argument('--bass', default='8,7,0')
ap.add_argument('--bpm', type=float, default=153.35); ap.add_argument('--eq', default=None); ap.add_argument('--double', type=float, default=0); ap.add_argument('--spread', type=float, default=1); ap.add_argument('--start', type=float, default=0); ap.add_argument('--dur', type=float, default=1e9)
A = ap.parse_args(); os.makedirs(A.out, exist_ok=True)
sr0, x = w.read(A.voice); x = x.astype(float); x = (x.mean(1) if x.ndim > 1 else x) / 32768
if sr0 != 44100: x = resample_poly(x, 441, sr0 // 100)
sr = 44100; x = x[int(A.start * sr):int((A.start + A.dur) * sr)]
if A.eq:
    from scipy.signal import stft, istft
    E = json.load(open(A.eq)); fz, _, Z = stft(x, sr, nperseg=4096); g = 10 ** (np.interp(np.log(np.maximum(fz, 20)), np.log(E['hz']), E['db']) / 20)
    _, xe = istft(Z * g[:, None], sr, nperseg=4096); xe = xe[:len(x)]; x_eq = xe / (np.abs(xe).max() + 1e-9) * np.abs(x).max()
else: x_eq = None
# pitch: YIN on 46 ms frames
N, H = 2048, 256; nf = (len(x) - N) // H; f0 = np.zeros(nf); lv = np.zeros(nf)
for i in range(nf):
    fr = x[i * H:i * H + N]; lv[i] = 10 * np.log10((fr ** 2).mean() + 1e-12)
    d = np.array([((fr[:N // 2] - fr[t:t + N // 2]) ** 2).sum() for t in range(1, 640)]); cm = d * np.arange(1, 640) / np.maximum(np.cumsum(d), 1e-12)
    lo = int(sr / 700) - 1; t = lo + np.argmax(cm[lo:] < 0.15) if (cm[lo:] < 0.15).any() else -1
    if t > lo:
        while t + 1 < len(cm) and cm[t + 1] < cm[t]: t += 1
        f0[i] = sr / (t + 1)
voiced = (f0 > 0) & (lv > lv.max() - 35)
midi = np.where(voiced, 69 + 12 * np.log2(np.maximum(f0, 1) / 440), 0)
# octave errors: a frame an octave off its neighbours' median is folded back
med = np.array([np.median(midi[max(0, i - 15):i + 15][midi[max(0, i - 15):i + 15] > 0]) if voiced[i] else 0 for i in range(nf)])
midi = np.where(voiced & (np.abs(midi - med) > 9), midi - 12 * np.round((midi - med) / 12), midi)
SCALE = [(A.root + s) % 12 for s in (0, 2, 3, 5, 7, 8, 10)]
snap = lambda m: min((n for n in range(int(m) - 2, int(m) + 3) if n % 12 in SCALE), key=lambda n: abs(n - m))
note = np.array([snap(m) if m else 0 for m in midi])
for i in range(2, nf - 2):  # 5-frame majority
    win = note[i - 2:i + 3]; v, c = np.unique(win, return_counts=True); note[i] = v[np.argmax(c)]
bar = 240 / A.bpm; bass = [int(b) for b in A.bass.split(',')]; chord = [int(c) for c in A.chord.split(',')]
bass_at = lambda t: 24 + A.root + bass[int(t // (2 * bar)) % len(bass)]
SRC = x if x_eq is None else x_eq
def render(target, formant, name):
    # target(t, sung) -> MIDI note; pieces of constant (sung, target); rubberband per piece, crossfaded
    tt = (np.arange(nf) * H + N / 2) / sr; tgt = np.array([target(t, n) if n else 0 for t, n in zip(tt, note)])
    sh = np.where(note > 0, tgt - midi, 0)  # exact shift (also corrects tuning: hard-tune)
    key = np.where(note > 0, np.round((tgt - note) * 1) + 0 * tgt, 99) + np.where(note > 0, note, 0) * 1000
    out = np.zeros((len(x) + sr, 2)); fade = int(0.012 * sr); i = 0
    while i < nf:
        j = i
        while j < nf and key[j] == key[i]: j += 1
        if note[i]:
            s = np.median(sh[i:j]); a, b = max(0, i * H - fade), min(len(x), j * H + N // 2 + fade)
            with tempfile.TemporaryDirectory() as d:
                w.write(d + '/i.wav', sr, (np.clip(SRC[a:b], -1, 1) * 32767).astype(np.int16))
                ys = []
                for dc in ((A.double / 100, -A.double / 100) if A.double and name != 'lead' else (0,)):
                    subprocess.run(['rubberband', '-q', '-3', '-p', '%.4f' % (s + dc)] + (['-F'] if formant else []) + [d + '/i.wav', d + '/o.wav'], check=True, capture_output=True)
                    _, y = w.read(d + '/o.wav'); ys.append(y.astype(float)[:b - a] / 32768)
                n_ = min(len(v) for v in ys); y = np.stack([v[:n_] for v in ys], 1) if len(ys) > 1 else np.stack([ys[0], ys[0]], 1)
                if len(ys) > 1: k_ = (1 + A.spread) / 2; y = np.stack([k_ * y[:, 0] + (1 - k_) * y[:, 1], (1 - k_) * y[:, 0] + k_ * y[:, 1]], 1)
            env = np.ones(len(y)); k = min(fade, len(y) // 2); env[:k] = np.linspace(0, 1, k); env[len(y) - k:] = np.linspace(1, 0, k)
            out[a:a + len(y)] += y * env[:, None]
        i = j
    out = out[:len(x)]; w.write(f'{A.out}/{name}.wav', sr, (np.clip(out, -1, 1) * 32767).astype(np.int16))
render(lambda t, n: n, True, 'lead')
for k, c in enumerate(chord): render(lambda t, n, c=c: 48 + A.root + c, True, f'c{k}')
render(lambda t, n: bass_at(t), False, 'growl')
json.dump({'bass': [24 + A.root + b for b in bass], 'chord': [48 + A.root + c for c in chord], 'bar': bar, 'dur': len(x) / sr,
           'voiced': float(voiced.mean()), 'steps': [int(voiced[(np.arange(nf) * H + N / 2) / sr // (bar / 32) == k].mean() > 0.5) if ((np.arange(nf) * H + N / 2) / sr // (bar / 32) == k).any() else 0 for k in range(int(len(x) / sr / (bar / 32)))], 'notes': sorted(set(int(n) for n in note if n))}, open(f'{A.out}/notes.json', 'w'))
print('voiced %.0f%%, sung notes %s' % (100 * voiced.mean(), sorted(set(int(n) for n in note if n))))
