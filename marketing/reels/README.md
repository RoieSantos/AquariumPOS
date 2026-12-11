# Reels outbox

Push a folder to `marketing/reels/outbox/<name>/` and the **Publish Reel** GitHub Action
(`.github/workflows/publish-reel.yml`) posts it to Facebook. No laptop is needed at publish time.

```
marketing/reels/outbox/2026-12-12-tank-tips/
  reel.mp4     9:16, 3-90 seconds, under 50 MB (1080x1920 recommended)
  cover.jpg    optional - set as the Reel's cover
  post.json
```

`post.json`:

```json
{
  "page": "GMA",
  "caption": "Bagong gawa! 🐟 ... #RSPetStop",
  "scheduled_at": "2026-12-12T18:00:00+08:00"
}
```

- `page`: `GMA`, `RSPETSTOP` or `both`.
- When: `"publish": "now"`, or `"scheduled_at_unix": 1765533600`, or `"scheduled_at"` as a date/time
  with its timezone. A scheduled time must be 10 minutes to 29 days ahead.
- Folder names: letters, numbers, `.`, `-`, `_` only.
- Only folders with a `post.json` are picked up, so commit `post.json` last or in the same commit.
- `script` (optional, but always add it for talking/educational Reels): what the Reel says, as plain
  text - the title on the first line, then one spoken line per line, e.g.
  `"script": "Beginner Fishkeeping, Part 2: Cycling your tank\nCustomer: My tank's all set up!\nOwner: ..."`.
  It's saved in ReelQueue, and when someone comments on the Reel, Alice reads it to answer questions
  about what the Reel taught. Never posted. For a studio Reel, build it from
  `studio/reels/<name>/script.json` (`title` + each line's `who`/`text`).

## Writing the caption

The caption is posted exactly as written in `post.json`. Nothing rewrites it at publish time, so
whoever makes the Reel (you, a Claude session, Video Ad Builder, the stickman generator) writes the
final caption, because they know what the Reel is about.

1. **Opening, 2-3 short lines about THIS Reel.** Say what it shows or teaches in a few words, using
   its script or topic. Friendly and upbeat, like a local shop, not an ad agency. English with light,
   casual Taglish is fine. A few relevant emojis, not one per line.
2. **Facts only from what you were given.** Never invent a price, discount, size, stock count or
   promo.
3. **Then the standing footer, word for word.** It comes from AI Bot Setup > Facebook Posts and may
   change, so read the current version first (read-only):
   `npx --no-install supabase db query --remote=hymcmesqgpliyyeghpgq --read-only -f sql/supabase_check_facebook_caption_directions.sql`
   As of 2026-12-08 it is:

   ```
   📩 PM Us to Order Yours
   🕗 Open Daily: 8 AM – 8 PM
   📍 RS PetStop GMA Branch — Blk 2 Lot 53, Brgy. Granados, Gen. Mariano Alvarez, Cavite
   📞 0997‑189‑1662
   📍 RS PetStop Tanza Branch — Amaya II, Antero Soriano Hwy, Tanza, Cavite
   📞 0945‑518‑4066

   💳 VISA • MasterCard • BancNet • JCB
   📱 QRPH & E‑wallets • Cash • GCash • ShopeePay • Alipay+

   🐠 From aquariums to pet‑care essentials, we've got everything to make your space a sanctuary.
   💬 Follow us for the next wave of promos and product drops!

   #RSPetStop #CustomAquarium #AquariumPH #FishKeepingPH #CavitePetShop #AquariumSetup
   ```
4. **Stickman tip Reels: add the series hashtags** (Roie, 2026-12-09) on the very last line, after the
   footer's hashtags, on every stickman Reel:

   ```
   #stickman #stickmanfishkeepingtips #RSPetStopTips #BeginnerFishKeeping #FishKeepingTips #AquariumTips
   ```

In JSON, write line breaks as `\n`, e.g.
`"caption": "Alam mo ba? 🐟 ...\n\n📩 PM Us to Order Yours\n🕗 Open Daily: 8 AM – 8 PM\n..."`.
Check it with `jq -r .caption post.json` before pushing. To change a caption after it's posted, edit
it in Meta Business Suite.

## Waiting for approval (review folder)

The daily reel run saves each finished Reel it sends to Roie in `marketing/reels/review/<date>-<name>/`
(`reel.mp4`, `cover.jpg`, `post.draft.json` with page, caption, scheduled_at and script). Nothing there
is posted: the Publish Reel Action only watches `outbox/`. While a Reel waits in `review/`, the next
daily run does NOT build another one; it reminds Roie instead. When Roie says "approved" in ANY chat,
move the folder to `outbox/`, rename `post.draft.json` to `post.json` (commit the media first, then
`post.json`), update schedule.md and topics.md. If he wants changes, fix and re-render it in place.

## After posting

After the Reel is published or scheduled, the Action deletes the folder in a follow-up commit, so
`git pull` afterwards. A failed folder stays and the run goes red. Fix it and push again, or re-run the
workflow. A re-run never posts the same folder + files twice. The queue and links to the live Reels
are on the portal's **Reel Queue** page (super users).

## How each Reel is doing

Every night at 11 pm Manila the **Reel Stats** GitHub Action (`.github/workflows/reel-stats.yml`) reads
Facebook's numbers for every Reel live in the last 30 days, per Page. It saves them in the `ReelStats`
table (one row per Reel per Page per day, so the history is kept, see `sql/supabase_reel_stats.sql`)
and rewrites **[stats.md](stats.md)**: plain markdown, newest Reel first, one row per Reel per Page with
plays, new plays since the day before, reach, average watch time, the share still watching at 3 s / 10 s /
the end, reactions, comments, shares and follows. The daily reel run reads `stats.md` to compare Reels
(e.g. where viewers drop off). The same numbers are in the Stats column of the portal's **Reel Queue**
page. To refresh now, run the Reel Stats workflow from the Actions tab. "-" in a column means Facebook
didn't return that number, and the bottom of `stats.md` lists why.
