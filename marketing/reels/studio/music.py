"""Original score: comedy pizzicato (shop) -> lo-fi groove (fish room) -> final chord.
Usage: music.py OUT.wav DUR T_SWAP"""
import sys
import numpy as np, soundfile as sf

OUT, DUR, TSW = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])
SR = 24000
N = int(DUR * SR)
rng = np.random.default_rng(42)

def midi(m): return 440.0 * 2 ** ((m - 69) / 12)

def put(buf, x, at, vol=1.0):
    s = int(at * SR)
    if s >= len(buf): return
    x = x[:len(buf) - s]; buf[s:s + len(x)] += vol * x

def pluck(f, d=0.35):  # Karplus-Strong plucked string (pizzicato)
    n = int(d * SR); p = max(2, int(SR / f))
    buf = rng.uniform(-1, 1, p); out = np.zeros(n)
    for i in range(n):
        out[i] = buf[i % p]
        buf[i % p] = 0.5 * (buf[i % p] + buf[(i + 1) % p]) * 0.994
    return out * np.exp(-np.arange(n) / SR * 6)

def tuba(f, d=0.25):
    t = np.arange(int(d * SR)) / SR
    x = np.sin(2 * np.pi * f * t) + 0.35 * np.sin(4 * np.pi * f * t) + 0.15 * np.sin(6 * np.pi * f * t)
    env = np.minimum(1, t / 0.015) * np.exp(-t * 7)
    return x * env

def block(f=1800):
    t = np.arange(int(0.05 * SR)) / SR
    return np.sin(2 * np.pi * f * t) * np.exp(-t * 120)

def epiano(f, d=1.6):  # simple FM electric piano
    t = np.arange(int(d * SR)) / SR
    idx = 1.6 * np.exp(-t * 4)
    x = np.sin(2 * np.pi * f * t + idx * np.sin(2 * np.pi * f * t))
    x += 0.2 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t * 6)
    return x * np.minimum(1, t / 0.005) * np.exp(-t * 1.4)

def kick():
    t = np.arange(int(0.3 * SR)) / SR
    return np.sin(2 * np.pi * (55 + 90 * np.exp(-t * 30)) * t) * np.exp(-t * 9)

def snare():
    n = int(0.18 * SR); x = rng.standard_normal(n)
    x = x - np.convolve(x, np.ones(8) / 8, "same")
    return x * np.exp(-np.arange(n) / SR * 22) * 0.5

def hat():
    n = int(0.05 * SR); x = rng.standard_normal(n)
    x = x - np.convolve(x, np.ones(3) / 3, "same")
    return x * np.exp(-np.arange(n) / SR * 80) * 0.25

def lowpass(x, k):
    return np.convolve(x, np.ones(k) / k, "same")

# ---------------- section A: comedy pizzicato, 128 bpm, F major
A = np.zeros(N)
beat = 60 / 128
# bouncy 2-bar motif (scale degrees in F major), None = rest
F = 65  # F4
motif = [0, None, 4, None, 7, 9, 7, None, 5, None, 4, 2, 0, None, -3, None,
         0, None, 4, None, 7, 9, 12, None, 11, 9, 7, None, 5, 4, 2, None]
deg = {-3: -3, 0: 0, 2: 2, 4: 4, 5: 5, 7: 7, 9: 9, 11: 11, 12: 12}
bass_prog = [41, 41, 36, 36, 38, 38, 36, 41]  # F, C, D, C (MIDI, low)
step = beat / 2
nsteps = int(TSW / step) + 8
for i in range(nsteps):
    at = i * step
    m = motif[i % len(motif)]
    if m is not None and (i // len(motif)) % 4 != 3:   # breathe every 4th phrase
        put(A, pluck(midi(F + deg[m])), at, 0.55)
    if i % 2 == 0:
        bar = (i // 8) % len(bass_prog)
        root = bass_prog[bar]
        put(A, tuba(midi(root + (7 if (i // 2) % 2 else 0))), at, 0.5)
    if i % 4 == 2:
        put(A, block(), at, 0.18)
A = lowpass(A, 2)

# ---------------- section B: lo-fi groove, 78 bpm, swung
B = np.zeros(N)
bb = 60 / 78
chords = [(53, 57, 60, 64), (52, 55, 59, 62), (50, 53, 57, 60), (48, 52, 55, 59)]  # Fmaj7 Em7 Dm7 Cmaj7
bars = int((DUR - TSW) / (4 * bb)) + 2
for b in range(bars):
    t0 = TSW + b * 4 * bb
    ch = chords[b % 4]
    for j, m in enumerate(ch):               # rolled chord
        put(B, epiano(midi(m), 3.2), t0 + j * 0.03, 0.22)
    put(B, epiano(midi(ch[-1] + 12), 1.0), t0 + 2.5 * bb, 0.12)   # little top note answer
    put(B, tuba(midi(ch[0] - 12), 0.9), t0, 0.35)
    put(B, tuba(midi(ch[0] - 12 + 7), 0.6), t0 + 2.5 * bb, 0.25)
    for k in range(4):
        tb = t0 + k * bb
        if k in (0, 2): put(B, kick(), tb, 0.55)
        if k in (1, 3): put(B, snare(), tb, 0.35)
        put(B, hat(), tb, 0.5); put(B, hat(), tb + bb * 0.62, 0.35)   # swing
B = lowpass(B, 5)
crackle = np.zeros(N)
for _ in range(int((DUR - TSW) * 30)):
    p = rng.integers(int(TSW * SR), N - 10); crackle[p:p + 3] += rng.uniform(-1, 1) * 0.08
B += lowpass(rng.standard_normal(N) * 0.004, 40) + crackle

# ---------------- arrange with crossfade + final chord
t = np.arange(N) / SR
xf = np.clip((t - (TSW - 0.5)) / 1.0, 0, 1)
mix = A * (1 - xf) + B * xf
end = np.zeros(N)
for m in (53, 57, 60, 64, 69):
    put(end, epiano(midi(m), 2.5), DUR - 2.4, 0.25)
fade = np.clip((DUR - 2.4 - t) / 1.0, 0, 1)
mix = mix * np.maximum(fade, 0) + end
mix *= np.minimum(1, t / 0.3)
mix /= np.abs(mix).max() / 0.9
sf.write(OUT, mix, SR)
print("ok", DUR)
