# TikTok auto-posting: setup

Goal: everything that auto-posts to the GMA and RS Pet Stop (Amaya) Facebook Pages also posts to the
RS Pet Stop TikTok account. This file covers **step 1, connecting the account**. Posting comes next.

Already built (in the repo):

- [sql/supabase_tiktok_auth.sql](../../sql/supabase_tiktok_auth.sql): token storage. Tokens can only be read by the Edge Functions.
- [supabase/functions/tiktok-auth](../../supabase/functions/tiktok-auth/index.ts): TikTok login and callback, test, disconnect.
- [supabase/functions/_shared/tiktok.ts](../../supabase/functions/_shared/tiktok.ts): keeps the token fresh. TikTok tokens last 24 h, so it renews them by itself.
- Portal page **Marketing > TikTok > Connect TikTok** (`tiktok-connect.html`, super users).
- A TikTok section in the [privacy policy](../../docs/privacy-policy.html#tiktok). TikTok's review reads it.

## A. Create the developer app (Roie, about 20 min)

1. Go to **https://developers.tiktok.com** and log in with the **RS Pet Stop TikTok account**.
2. **Manage apps > Connect an app**. Choose the organization type if asked (RS Pet Stop).
3. **Basic information**
   - App name: `RS Pet Stop Poster`. The name can't contain "TikTok".
   - App icon: 1024x1024 PNG/JPG of the RS Pet Stop logo.
   - Category: Business (or Lifestyle).
   - Description: `Posts RS Pet Stop's own product videos, new arrivals and fishkeeping tips to the shop's TikTok account.`
   - Terms of Service URL: `https://rspetstop.com/terms-and-conditions.html`
   - Privacy Policy URL: `https://rspetstop.com/privacy-policy.html`
   - Platforms: **Web** > Website URL `https://rspetstop.com/`
4. **Verify the website** (URL properties). TikTok asks you to prove you own `rspetstop.com`.
   Pick **URL prefix** `https://rspetstop.com/`. TikTok gives you a small `tiktok....txt` signature file
   to download. Put it in the project folder (or send it to Claude), and Claude adds it to `docs/` so it
   is served at `https://rspetstop.com/<file>`. After it is pushed and live, click **Verify**.
   The same verification is needed later for photo posts, which TikTok fetches from our domain.
5. **Add products**
   - **Login Kit**: Redirect URI (Web) =
     `https://hymcmesqgpliyyeghpgq.supabase.co/functions/v1/tiktok-auth`
     (also shown on the Connect TikTok page).
   - **Content Posting API**: add it, and switch **Direct Post** on.
6. **Scopes**: make sure these are added: `user.info.basic`, `video.upload`, `video.publish`.
7. **Sandbox** (top of the app page): create a sandbox and add the RS Pet Stop TikTok account as a
   **target user**. The sandbox works right away without review, so we can test the whole flow.
   It has its **own** Client key/secret.

## B. Give Supabase the app keys (Roie, 2 min)

Copy the sandbox's **Client key** and **Client secret** (app page > Credentials). Run this yourself
in a terminal in the project folder, putting in the real values. Keep the secret out of chat and out of
git.

```powershell
npx --no-install supabase secrets set TIKTOK_CLIENT_KEY=your_client_key TIKTOK_CLIENT_SECRET=your_client_secret --project-ref hymcmesqgpliyyeghpgq
```

## C. Database + function (Claude, with Roie's OK)

1. Run [sql/supabase_tiktok_auth.sql](../../sql/supabase_tiktok_auth.sql) on live.
2. Deploy: `supabase functions deploy tiktok-auth --project-ref hymcmesqgpliyyeghpgq --no-verify-jwt`
3. Push the portal page, nav link and privacy-policy change to `main` (live at rspetstop.com).

## D. Connect (Roie, 1 min)

Portal > **Marketing > TikTok > Connect TikTok** > **Connect TikTok** > log in to TikTok and allow it.
You land back on the page with "TikTok connected", the account name and the date it needs reconnecting
(about a year). **Test connection** renews the login on the spot to prove it works.

## E. Review and audit (later, once posting is built)

TikTok has two separate gates:

1. **App review** (to leave the sandbox): submit the app with a short screen recording that shows the
   Connect TikTok page, the login, and a post going out. Takes several days to 2 weeks. Then swap the
   Supabase secrets to the production Client key/secret and click **Reconnect TikTok**.
2. **Content Posting API audit**: until it passes, API posts can only be **private ("Only me")** and
   the account must be set to private while posting. Until then, posts go to the TikTok inbox as
   drafts (`video.upload`), and you tap **Post** in the app. When the audit passes, flip one switch and
   everything posts publicly by itself.

## F. Auto-posting (step 2, built 2026-12-10)

- [sql/supabase_tiktok_post_queue.sql](../../sql/supabase_tiktok_post_queue.sql): `TikTokSettings` (master switch, which
  sources, Direct vs Draft, privacy, daily limit) + `TikTokPostQueue`. pg_cron `dispatch-tiktok-posts` runs
  every 5 min, only when something is due.
- [supabase/functions/tiktok-post](../../supabase/functions/tiktok-post/index.ts): copies the media into the public
  `tiktok-media` bucket, starts the TikTok post (PULL_FROM_URL), polls until done, removes the copy.
- `facebook-page-post` queues: every Reel (once Facebook took it, due at the Reel's scheduled time),
  every Shipped photo (`ship:<order>`), and every Delivery Done stop once (`delivery:<stop>`, GMA caption).
  A queue failure never affects the Facebook post.
- Also ([sql/supabase_tiktok_more_sources.sql](../../sql/supabase_tiktok_more_sources.sql)): every New Arrivals
  announcement (`new_arrival:<id>`, the banner from its web address, converted PNG -> JPG) and every
  Quick Post (`quick:<FB post id>`; Facebook Post Test is not sent). Each has its own switch.
- **Media URL prefix**: TikTok must verify
  `https://hymcmesqgpliyyeghpgq.supabase.co/storage/v1/object/public/tiktok-media/` (URL properties, per
  Sandbox and again for Production). Use the "TikTok media folder check" box on Connect TikTok to put
  TikTok's `tiktokXXXX.txt` file there, then click Verify in TikTok.
- Starts **off**. While the app is unaudited: Direct + "Only me" (the TikTok account must be private), or
  Draft (goes to the TikTok app inbox; finish the post there). After the audit: Direct + Everyone.

## G. TikTok API for Business - fully automatic public posting (built 2026-12-21)

The creator app above can only send drafts (TikTok's audit rejects in-house tools). The approved
TikTok API for Business app **RS Pet Stop Portal** (App ID `7717602642045714440`, scope TikTok accounts)
publishes straight to @rspetstop: public, no drafts, labelled "Promotional content", Reels with their
caption, hashtags and `cover.jpg`. 15 videos + 15 photos a day.

1. **Secrets (Roie):** Supabase > Project Settings > Edge Functions > Secrets:
   `TIKTOK_BIZ_APP_ID` = `7717602642045714440`, `TIKTOK_BIZ_SECRET` = the app's Secret
   (business-api.tiktok.com > My Apps > RS Pet Stop Portal > Basic Information).
2. **Database:** [supabase_tiktok_business.sql](../../sql/supabase_tiktok_business.sql) (run 2026-12-21).
3. **Deploy:** `tiktok-auth` and `tiktok-post` (both `--no-verify-jwt`); push `docs/` (the
   `tiktok-business/` return page and the Connect TikTok page).
4. **Connect (Roie):** Connect TikTok page > **Connect TikTok Business**, log in as @rspetstop, approve.
   TikTok returns to `https://rspetstop.com/tiktok-business/`, which hands the code to `tiktok-auth`.
5. **Verify media folder:** click **Verify media folder** (registers the `tiktok-media` URL prefix with
   the Business app and puts TikTok's signature file in the bucket).
6. **Switch on:** Mode = **Post automatically (TikTok Business)**, photo privacy = Everyone, Save.
   Test with **Send latest Reel to TikTok now**.

The Business login lasts a year (refreshed by itself); reconnect by the date on the page.

## Notes

- One TikTok account serves both branches. A Reel posted to both Facebook Pages posts **once** on TikTok.
- TikTok has no scheduled posts through the API. A Reel with `scheduled_at` is posted to TikTok by a job at
  that time.
- Disconnect (portal) revokes the login at TikTok. You can also remove it in the TikTok app:
  Settings and privacy > Security > Manage app permissions.
