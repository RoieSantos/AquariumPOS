# Stickman reel studio

Code and art for the RSPetStop stickman Reels (owner in the black cap and apron, the customer,
the cartoon shop, the real monster tank with swimming fish). Output: 1080x1920, 30 fps MP4.

```
setup.sh            one-time setup for a fresh Linux session (packages, Anton font, free Kokoro voices)
render.py           characters, captions, counter, base helpers
render2.py          fish room, monster tank, cards, outro
render_<topic>.py   one per reel (arowana, overstock, glass ...) - copy the closest one for a new topic
build_audio.py      voices + sound effects + music -> reels/<name>/build/track.wav + sync.json
music.py            original background score
cover.py            reel cover (frame + title + logo)
make_voices.py      ElevenLabs clips (run by the Reel Voices GitHub Action)
reels/<name>/       script.json (lines), sfx.json (sound effects), clips/ (voices from the Action)
assets/             logo, cartoon shop, monster tank photo + cut-out fish
```

## Making a reel

1. Write `reels/<name>/script.json` (and `sfx.json`). Each line: `who` (`own`/`cust`), `tag`,
   `text` (caption), optional `say` (how the free voice should read it), `el` (what ElevenLabs reads,
   with tags like `[shouting]`), and `at` or `gap` (seconds).
2. Push it to `main`. The **Reel Voices** Action (`.github/workflows/reel-voices.yml`) makes one
   ElevenLabs clip per line with the `ELEVENLABS_API_KEY` secret and commits `reels/<name>/clips/`.
   Only changed lines are regenerated. `clips/status.json` lists what was made or failed.
   Voices: owner = "RSPetStop Owner" (custom, `LkUb1pElAyWL4DSkysVo`), customer = Irene (`w9xM4Spfmuw28ZXAirWK`).
3. Pull, then build and render:
   ```
   ./setup.sh
   python3 build_audio.py reels/<name>        # FREE_VOICES=1 to ignore the clips
   SYNC=reels/<name>/build/sync.json AUDIO=reels/<name>/build/track.wav python3 render_<topic>.py out.mp4
   ```
   Add a comma list of seconds after the output name to save preview frames (`fr_<frame>.png`) instead.
4. Make the cover (every reel gets one): render one funny moment at full size without captions,
   then add the title text and logo:
   ```
   FULL_FRAMES=1 NO_TEXT=1 SYNC=... AUDIO=... python3 render_<topic>.py x.mp4 <seconds>   # -> fr_<frame>.png
   python3 cover.py fr_<frame>.png cover.jpg "LINE 1" "BIG LINE 2" "RED BANNER"
   ```
5. Show the reel, cover and caption to Roie. Only after he approves, copy it to `../outbox/<name>/`
   with `cover.jpg` and `post.json` (see `../README.md`) and the Publish Reel Action posts it.

Lines without a clip (no key, API error) fall back to the free Kokoro voice automatically.
ElevenLabs audio is only postable when it was made on a paid plan (Starter since 2026-12-09).
