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

After the Reel is published or scheduled, the Action deletes the folder in a follow-up commit, so
`git pull` afterwards. A failed folder stays and the run goes red. Fix it and push again, or re-run the
workflow. A re-run never posts the same folder + files twice. The queue and links to the live Reels
are on the portal's **Reel Queue** page (super users).
