-- New Arrivals: one-time "Also available" note for the NEXT post of a Page.
-- Run AFTER supabase_new_arrivals.sql. Safe to re-run (re-arms the Amaya note below).
--
-- NewArrivalSettings."NextPostNoteAmaya" / "NextPostNoteGma": one fish name per line. The
-- new-arrivals-post Edge Function adds it under "Also available at our <branch> branch:" on the next
-- post to that Page and clears it once that post succeeds (a failed post keeps it for the retry).

alter table public."NewArrivalSettings" add column if not exists "NextPostNoteAmaya" text;
alter table public."NewArrivalSettings" add column if not exists "NextPostNoteGma" text;

-- 2026-11-26: Amaya's available fish list, for the next Amaya New Arrivals post only.
update public."NewArrivalSettings"
   set "NextPostNoteAmaya" = E'Glo Tetra\nRainbow Shark\nRTC\nRed Mammoon\nAlbino Gar\nSilver Arowana\nAlbino Silver Arowana\nChilli Red Oscar\nHeroes Curare\nFlower Horn\nLeporinus\nPacu Fish\nTiger Barb\nBlue Danios\nPink Danios\nRed Cross Tetra\nGreen Sumatra\nAlbino Tinfoil\nAfrican Cichlid\nSerpae Tetra\nGolden Gourami\nHammer Head\nPlatinum Koi\nSilver Dollar\nRosy Barb\nGuppy\nCherry Barb',
       "UpdatedAtUtc" = now()
 where "Id" = 1;

select "Id", "NextPostNoteAmaya", "NextPostNoteGma" from public."NewArrivalSettings" where "Id" = 1;
