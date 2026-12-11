"""Make ElevenLabs voice clips for stickman reels (run by the reel-voices GitHub Action).

Usage: python make_voices.py REEL_DIR [REEL_DIR ...]

For each REEL_DIR/script.json line it writes REEL_DIR/clips/NN.mp3 (NN = line number, 01-based).
Only lines whose text, voice or model changed since the last run are regenerated (tracked in
clips/manifest.json), so re-running never spends credits twice. Needs ELEVENLABS_API_KEY; without
it, or if a line fails, that line has no clip and build_audio.py falls back to the free Kokoro voice.

Line text sent to ElevenLabs: line["el"] (with audio tags such as [shouting]) or line["say"] or line["text"].
Voices: script.json "el_owner_voice" / "el_customer_voice", else the defaults below.
"""
import hashlib, json, os, sys, time, urllib.error, urllib.request

KEY = os.environ.get("ELEVENLABS_API_KEY", "").strip()
API = "https://api.elevenlabs.io/v1"
DEFAULT_VOICES = {"own": "LkUb1pElAyWL4DSkysVo",    # "RSPetStop Owner" (custom designed voice)
                  "cust": "w9xM4Spfmuw28ZXAirWK"}   # Irene
MODELS = ["eleven_v4", "eleven_v3"]                  # first one that the API accepts is used


def tts(text, voice, model):
    req = urllib.request.Request(
        f"{API}/text-to-speech/{voice}?output_format=mp3_44100_128",
        data=json.dumps({"text": text, "model_id": model}).encode(),
        headers={"xi-api-key": KEY, "Content-Type": "application/json", "Accept": "audio/mpeg"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def credits_left():
    try:
        req = urllib.request.Request(f"{API}/user/subscription", headers={"xi-api-key": KEY})
        with urllib.request.urlopen(req, timeout=30) as r:
            s = json.load(r)
        return {"used": s.get("character_count"), "limit": s.get("character_limit"),
                "resets_unix": s.get("next_character_count_reset_unix")}
    except Exception as e:   # key may not have User read permission; not needed for TTS
        return {"error": str(e)[:200]}


def run(reel):
    script = json.load(open(f"{reel}/script.json"))
    clips = f"{reel}/clips"; os.makedirs(clips, exist_ok=True)
    mpath = f"{clips}/manifest.json"
    manifest = json.load(open(mpath)) if os.path.exists(mpath) else {}
    voices = {"own": script.get("el_owner_voice", DEFAULT_VOICES["own"]),
              "cust": script.get("el_customer_voice", DEFAULT_VOICES["cust"])}
    models = [script["el_model"]] if script.get("el_model") else MODELS
    report = {"reel": os.path.basename(reel.rstrip("/")), "made": [], "kept": [], "moved": [], "failed": []}
    lines = script["lines"]
    # clips already made, by content hash, so a line that only moved (new line inserted above it) is reused, not re-paid
    old = {}
    for k, v in manifest.items():
        f = f"{clips}/{k}.mp3"
        if os.path.exists(f) and v.get("hash"):
            old[v["hash"]] = (open(f, "rb").read(), v)
    for i, ln in enumerate(lines):
        nn = f"{i + 1:02d}"
        text = ln.get("el") or ln.get("say") or ln["text"]
        voice = voices["own" if ln["who"] == "own" else "cust"]
        h = hashlib.sha1(f"{voice}|{','.join(models)}|{text}".encode()).hexdigest()[:16]
        out = f"{clips}/{nn}.mp3"
        if manifest.get(nn, {}).get("hash") == h and os.path.exists(out):
            report["kept"].append(nn); continue
        if h in old:
            open(out, "wb").write(old[h][0]); manifest[nn] = old[h][1]
            report["moved"].append(nn); continue
        if not KEY:
            report["failed"].append({"line": nn, "error": "no ELEVENLABS_API_KEY"}); continue
        err = None
        for model in models:
            for attempt in range(3):
                try:
                    audio = tts(text, voice, model)
                    open(out, "wb").write(audio)
                    manifest[nn] = {"hash": h, "model": model, "voice": voice, "text": text}
                    report["made"].append(nn); err = None
                    break
                except urllib.error.HTTPError as e:
                    body = e.read().decode(errors="replace")[:300]
                    err = f"HTTP {e.code}: {body}"
                    if e.code == 429 or e.code >= 500:
                        time.sleep(5 * (attempt + 1)); continue
                    break                      # 4xx: try the next model (if any)
                except Exception as e:
                    err = str(e)[:300]; time.sleep(3)
            if err is None:
                break
        if err:
            report["failed"].append({"line": nn, "error": err})
            if os.path.exists(out) and manifest.get(nn, {}).get("hash") != h:
                os.remove(out)                 # stale clip from old text: better the free voice than a wrong line
                manifest.pop(nn, None)
    # drop clips for lines that no longer exist
    for f in os.listdir(clips):
        if f.endswith(".mp3") and int(f[:2]) > len(lines):
            os.remove(f"{clips}/{f}"); manifest.pop(f[:2], None)
    json.dump(manifest, open(mpath, "w"), indent=1, ensure_ascii=False)
    return report


if __name__ == "__main__":
    reports = [run(d) for d in sys.argv[1:]]
    summary = {"reports": reports, "credits": credits_left() if KEY else None,
               "when": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    for d, r in zip(sys.argv[1:], reports):
        json.dump({**r, "credits": summary["credits"], "when": summary["when"]},
                  open(f"{d}/clips/status.json", "w"), indent=1, ensure_ascii=False)
    print(json.dumps(summary, indent=1, ensure_ascii=False))
    if any(r["failed"] for r in reports):
        print("::warning::Some lines have no ElevenLabs clip; those lines will use the free voice.")
