# Project instructions

## SQL file links

Whenever telling the user which `.sql` file(s) to run, or handing them a newly generated/one-off SQL script (e.g. a data backfill), always reference it as a clickable markdown link, e.g. `[supabase_pancake_manual_sync.sql](sql/supabase_pancake_manual_sync.sql)` — never as a plain filename in backticks or a bare inline code block.

Save one-off/generated SQL as an actual `.sql` file in the `sql/` folder (matching the existing `supabase_*.sql` naming convention) before linking it, so the user can click to open and copy it into the Supabase SQL editor. This applies project-wide, not just to one page/feature.

The Supabase SQL editor only shows the LAST statement's result, so a read-only check/diagnostic file the user runs as a whole must end in ONE result query (combine several checks with `union all` and a `section` column) - never several separate SELECTs they'd have to highlight and run one by one.

### Always give an ordered run list

Whenever a change needs SQL run (one file or several), end the reply with a numbered **"Run in this order"** list - every file the user still has to run, in the exact order, each as a clickable link with a one-line "what it does". Don't scatter run instructions through the text.

- Include files from earlier in the session that the user hasn't confirmed running yet, so the list is always the complete picture - not just the newest file.
- Put a file AFTER anything it depends on (its "Run AFTER ..." header), and put urgent fixes (data loss, broken flows) first.
- Say which files are already done (user ran them / confirmed output) and which must NOT be re-run (e.g. an older file that would overwrite a newer version of the same function).
- Note which are safe to re-run and which are read-only checks, and end with any follow-up step (e.g. reload the page for a new JS cache version).

### Run SQL yourself via the Supabase CLI (preferred)

Instead of handing Roie a run list to paste into the SQL editor, run the files yourself against the live project with the Supabase CLI (set up 2026-11-18, logged in on this PC):

```
npx --no-install supabase db query --remote=hymcmesqgpliyyeghpgq --yes -f sql/<file>.sql
```

- Pass the project ref explicitly (`--remote=hymcmesqgpliyyeghpgq`). Plain `--remote` fails with "Cannot find project ref" because the CLI v3 doesn't read the old `supabase/.temp/linked-project.json`.
- **This is the live production database (rspetstop.com).** Before running anything that changes data, functions or tables, show Roie the file(s), the order, and a one-line "what it does", and get a yes in the current conversation. Only then add `--yes`. An approval covers the files named, not later ones.
- Read-only checks (diagnostics, verifying a function exists, previewing what a backfill would touch) can be run without asking, using `--read-only` instead of `--yes`. Put multi-line test queries in a scratch `.sql` file and pass it with `-f`, because inline SQL with quoted identifiers gets mangled by the shell.
- Still save every script in `sql/` first and link it, and still run multi-file changes in dependency order. After a run, report the result and verify it with a `--read-only` query (PL/pgSQL only hits column errors at runtime, so test the function body's query, not just that it compiled).
- If the CLI errors (auth expired, network), fall back to the "Run in this order" list above.

## Changelog

Whenever you make a code change (any edit/add/delete to a tracked file - SQL, JS, HTML, Edge Functions, etc.), append a dated entry to [CHANGELOG.md](CHANGELOG.md) summarizing what changed and why, in the same session as the change itself - don't wait to be asked. Newest entries go at the top, under a `## YYYY-MM-DD` heading (reuse today's heading if one already exists from earlier in the day). Keep each entry to 1-2 lines per change; this is a running log for the user, not a detailed diff.

## Facebook Reels: the reel maker writes the caption

Whenever you make a Reel to publish (a folder in `marketing/reels/outbox/<name>/` with `reel.mp4`, optional `cover.jpg` and `post.json`), write the final Facebook caption into `post.json` yourself, because you know the Reel's script and topic. Nothing rewrites it at publish time; the `publish-reel` GitHub Action posts it exactly as written. Follow "Writing the caption" in [marketing/reels/README.md](marketing/reels/README.md): 2-3 short lines about this Reel (facts only from what you were given), then the standing footer word for word. Read the footer first with the read-only [supabase_check_facebook_caption_directions.sql](sql/supabase_check_facebook_caption_directions.sql), because it can change in AI Bot Setup. Show Roie the caption with the folder before pushing it.

Also put the Reel's spoken lines in `post.json` as `"script"` (title, then one line each, see the README). Alice reads it when someone comments on the Reel, so she can answer questions about what it taught.

## Keep the AI bot ("Alice") in sync

Whenever you add, change, or remove a customer-facing feature, price, policy, or business rule - a new pricing setup, a new product option, a new safety/delivery/cancellation rule, a new page or ordering flow, etc. - check whether the AI bot needs to know about it too, and update it in the same session rather than leaving it to drift:

- The bot's persona/knowledge/rules live in `buildSystemPrompt` (`supabase/functions/_shared/chatbot-engine.ts`) - this is what both the Facebook Messenger bot and the website widget ("Alice", `chatbot-web-reply`) actually run on.
- Some pricing logic is NOT shared code - it's a separate, hand-ported TypeScript copy inside `chatbot-engine.ts` (e.g. `calculateCustomAquarium` backing the `compute_aquarium_quote` tool is a duplicate of `docs/WebAquariumCalculator/custom-aquarium-calculator.js`, not an import of it). A change to the "real" calculator does NOT automatically apply to what the bot quotes - check both copies whenever you touch aquarium/stand/delivery pricing.
- If a new feature needs a new tool input (e.g. a new option the bot should be able to quote), update the relevant tool's JSON schema in `TOOLS` too, not just the calculation function - Claude can't pass a parameter that doesn't exist in the schema.
- If you decide NOT to update the bot in a given change (time/scope), say so explicitly to the user rather than silently leaving it out of sync - e.g. "the bot doesn't know about this yet" - the way the Hole/Divider aquarium pricing gap was flagged.
