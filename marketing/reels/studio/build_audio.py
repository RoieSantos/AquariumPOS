"""Generic reel audio: free Kokoro voices from a script.json, sound effects, original score, ducking.
Usage: build_audio.py REEL_DIR   (reads REEL_DIR/script.json and optional REEL_DIR/sfx.json,
writes REEL_DIR/build/track.wav + sync.json)"""
import sys, os, json, subprocess
import numpy as np, soundfile as sf

D = sys.argv[1]
S = json.load(open(f"{D}/script.json"))
SFX = json.load(open(f"{D}/sfx.json")) if os.path.exists(f"{D}/sfx.json") else []
OUT = f"{D}/build"; os.makedirs(OUT, exist_ok=True)
MODELS = os.environ.get("KOKORO_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), ".models"))
k = None   # loaded only when a line has no pre-made clip
SR = 24000
rng = np.random.default_rng(1)

clips, lines, prev_end = [], [], 0.0
def load_clip(li):
    """Pre-made clip for line li (ElevenLabs, made by the reel-voices GitHub Action), as 24 kHz mono, or None."""
    for ext in ("wav", "mp3"):
        p = f"{D}/clips/{li + 1:02d}.{ext}"
        if os.path.exists(p):
            raw = subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                                 capture_output=True, check=True).stdout
            a = np.frombuffer(raw, np.float32).astype(np.float64)
            return a / max(1e-6, np.abs(a).max()) * 0.6
    return None

def kokoro():
    global k
    if k is None:
        from kokoro_onnx import Kokoro
        k = Kokoro(f"{MODELS}/kokoro-v1.0.onnx", f"{MODELS}/voices-v1.0.bin")
    return k

for li, ln in enumerate(S["lines"]):
    a = None if os.environ.get("FREE_VOICES") else load_clip(li)
    sr = SR
    if a is None:
        voice = S["owner_voice"] if ln["who"] == "own" else S["customer_voice"]
        a, sr = kokoro().create(ln.get("say", ln["text"]), voice=voice, speed=ln.get("speed", 1.0), lang="en-us")
    assert sr == SR
    nz = np.where(np.abs(a) > 0.01)[0]
    a = a[max(0, nz[0] - 600): nz[-1] + 1200]
    if ln.get("fit") and len(a) / SR > ln["fit"]:   # squeeze into a fixed animation slot (max 1.35x faster)
        r = min(1.35, len(a) / SR / ln["fit"])
        raw = subprocess.run(["ffmpeg", "-v", "error", "-f", "f64le", "-ar", str(SR), "-ac", "1", "-i", "-",
                              "-af", f"atempo={r:.4f}", "-f", "f64le", "-"], input=a.astype(np.float64).tobytes(),
                             capture_output=True, check=True).stdout
        a = np.frombuffer(raw, np.float64).copy()
    start = max(ln["at"], prev_end + 0.3) if "at" in ln else prev_end + ln.get("gap", 0.4)
    end = start + len(a) / SR
    clips.append((start, a)); lines.append([ln["who"], round(start, 3), round(end, 3), ln["text"], ln.get("tag")])
    prev_end = end
DUR = prev_end + 1.8
N = int(SR * DUR)
T = {l[4]: (l[1], l[2]) for l in lines if l[4]}

voice = np.zeros(N)
env = {"own": np.zeros(int(DUR * 30) + 2), "cust": np.zeros(int(DUR * 30) + 2)}
hop = SR // 30
for (start, a), ln in zip(clips, lines):
    s = int(start * SR); voice[s:s + len(a)] += a
    for f in range(len(a) // hop):
        env[ln[0]][int(start * 30) + f] = np.sqrt(np.mean(a[f * hop:(f + 1) * hop] ** 2))
for kk in env:
    e = env[kk]; e /= np.percentile(e[e > 0], 95); env[kk] = np.clip(e, 0, 1.2)

# ---------- sound effects
def tt(d): return np.arange(int(d * SR)) / SR
def whoosh(d=0.45):
    n = int(d * SR); x = np.convolve(rng.standard_normal(n), np.ones(12) / 12, "same")
    return x * np.sin(np.linspace(0, np.pi, n)) ** 2 * 0.6
def pop(f=900):
    t = tt(0.12); return np.sin(2 * np.pi * f * (1 + 3 * t) * t) * np.exp(-t * 40)
def boing():
    t = tt(0.6); f = 180 + 60 * np.sin(2 * np.pi * 9 * t) * np.exp(-t * 4)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 5)
def thump():
    t = tt(0.5); return np.sin(2 * np.pi * (90 * t - 60 * t * t)) * np.exp(-t * 7)
def step():
    t = tt(0.08); return rng.standard_normal(len(t)) * np.exp(-t * 60) * 0.5 + np.sin(2 * np.pi * 90 * t) * np.exp(-t * 50)
def sting():
    out = np.zeros(int(1.0 * SR))
    for i, f in enumerate((110, 104)):
        t = tt(0.45); x = (np.sign(np.sin(2 * np.pi * f * t)) * 0.3 + np.sin(np.pi * f * t)) * np.exp(-t * 4)
        s0 = int(i * 0.35 * SR); out[s0:s0 + len(x)] += x
    return out
def chime(notes=(660, 880, 1100), d=0.12):
    out = np.zeros(int((len(notes) * d + 0.6) * SR))
    for i, f in enumerate(notes):
        t = tt(0.6); x = (np.sin(2 * np.pi * f * t) + 0.3 * np.sin(4 * np.pi * f * t)) * np.exp(-t * 6)
        s0 = int(i * d * SR); out[s0:s0 + len(x)] += x
    return out
def bubbles(d=1.0):
    out = np.zeros(int(d * SR))
    for _ in range(int(d * 25)):
        p = rng.integers(0, max(1, len(out) - 2000)); f = rng.uniform(300, 900); t = tt(0.06)
        out[p:p + len(t)] += np.sin(2 * np.pi * f * (1 + 25 * t) * t) * np.exp(-t * 50)
    return out
def crack():
    n = int(0.35 * SR); x = rng.standard_normal(n)
    x = x - np.convolve(x, np.ones(4) / 4, "same")
    clicks = np.zeros(n)
    for _ in range(12): clicks[rng.integers(0, n - 50):][:40] += rng.uniform(0.5, 1.0)
    return (x * 0.4 + clicks) * np.exp(-np.arange(n) / SR * 9)
def stretch(d=1.5):  # rising cartoon "growing" slide whistle
    t = tt(d); f = 300 * 2 ** (t / d * 1.6)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.minimum(1, t / 0.05) * np.minimum(1, (d - t) / 0.1) * 0.6
def splash(d=0.6):
    n = int(d * SR); x = rng.standard_normal(n); x = x - np.convolve(x, np.ones(6) / 6, "same")
    return x * 0.5 * np.exp(-np.arange(n) / SR * 4)
def creak(d=1.2):  # glass straining: wobbly low groan
    t = tt(d); f = 70 + 25 * np.sin(2 * np.pi * 3.5 * t) + 30 * t / d
    x = np.sign(np.sin(2 * np.pi * np.cumsum(f) / SR)) * 0.25 + np.sin(2 * np.pi * np.cumsum(f * 2) / SR) * 0.3
    return x * np.minimum(1, t / 0.2) * np.minimum(1, (d - t) / 0.15)
def boom(d=1.6):  # tank burst: low thump + roaring splash
    t = tt(d); low = np.sin(2 * np.pi * (60 * t - 15 * t * t)) * np.exp(-t * 3)
    n = rng.standard_normal(len(t)); n = n - np.convolve(n, np.ones(3) / 3, "same") * 0.5
    return low * 0.9 + n * 0.45 * np.exp(-t * 2.2) * np.minimum(1, t / 0.01)
def squeeze(d=1.0):  # silicone gun bead
    n = rng.standard_normal(int(d * SR)); n = np.convolve(n, np.ones(30) / 30, "same")
    t = tt(d); return n * 3 * (0.6 + 0.4 * np.sin(2 * np.pi * 6 * t)) * np.minimum(1, t / 0.05) * np.minimum(1, (d - t) / 0.08)
def pour(d=1.5):  # water filling
    n = rng.standard_normal(int(d * SR)); n = n - np.convolve(n, np.ones(8) / 8, "same")
    t = tt(d); return n * 0.35 * np.minimum(1, t / 0.1) * np.minimum(1, (d - t) / 0.2) + bubbles(d)[:len(t)] * 0.4
def clink():  # glass panel set down
    t = tt(0.4); return (np.sin(2 * np.pi * 2400 * t) + 0.6 * np.sin(2 * np.pi * 3700 * t)) * np.exp(-t * 14) * 0.5
KINDS = dict(creak=creak, boom=boom, squeeze=squeeze, pour=pour, clink=clink, whoosh=whoosh, pop=pop, boing=boing, thump=thump, sting=sting, chime=chime, bubbles=bubbles,
             crack=crack, stretch=stretch, splash=splash)

sfx = np.zeros(N)
def put(x, at, vol):
    s0 = int(at * SR)
    if 0 <= s0 < N:
        x = x[:N - s0]; sfx[s0:s0 + len(x)] += vol * x
for e in SFX:
    base = T[e["tag"]][0 if e.get("rel", "start") == "start" else 1] if "tag" in e else 0.0
    at = base + e.get("off", 0.0)
    x = KINDS[e["kind"]](*e.get("args", []))
    if e["kind"] == "step":
        pass
    for r in range(e.get("repeat", 1)):
        put(x, at + r * e.get("every", 0.16), e.get("vol", 0.3))
# footsteps after the follow line (walk into the second scene)
if "follow" in T:
    for i in range(10): put(step(), T["follow"][1] + 0.6 + i * 0.16, 0.35)

# ---------- music: original score (comedy -> lo-fi at the scene change)
tswap = T["follow"][1] + 0.5 if "follow" in T else DUR
subprocess.run(["python3", os.path.join(os.path.dirname(os.path.abspath(__file__)), "music.py"), f"{OUT}/score.wav", str(DUR), str(tswap)], check=True,
               stdout=subprocess.DEVNULL)
music, _ = sf.read(f"{OUT}/score.wav")
music = np.pad(music, (0, max(0, N - len(music))))[:N]
music *= 0.105 / max(1e-9, np.sqrt(np.mean(music ** 2)))     # same loudness as the approved reel
venv = np.convolve(np.abs(voice), np.ones(int(0.25 * SR)) / int(0.25 * SR), "same")
venv = np.clip(venv / (venv.max() * 0.15), 0, 1)
duck = 1 - 0.75 * venv
mix = voice + sfx + float(os.environ.get("MUSIC", "0.17")) * music * duck
mix /= max(1, np.abs(mix).max() / 0.95)
sf.write(f"{OUT}/track.wav", mix, SR)
json.dump({"dur": DUR, "t_swap": tswap, "title": S.get("title", ""), "lines": lines,
           "env": {kk: v.tolist() for kk, v in env.items()}}, open(f"{OUT}/sync.json", "w"))
for l in lines: print(l)
print("DUR", round(DUR, 2), "swap", round(tswap, 2))
