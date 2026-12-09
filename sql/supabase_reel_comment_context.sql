-- Alice replies to comments on our Reels knowing what the Reel says.
-- Run AFTER supabase_reel_queue.sql. Safe to re-run.
--
-- ReelQueue gets a "Script" column: the Reel's title + spoken lines, as plain text. The publish-reel
-- Action passes post.json's optional "script" to facebook-page-post (queue_reel), which saves it with
-- service_reel_set_script. When someone comments on one of our Reels, the comment auto-reply
-- (facebook-messenger-webhook/comments.ts) finds the Reel by its Facebook video id and gives Alice the
-- script, so she can answer questions about what the Reel taught.
-- Also backfills the script for Beginner Fishkeeping Parts 1-3 (QueueId 2, 3, 4), already queued.

alter table public."ReelQueue" add column if not exists "Script" text;

create or replace function public.service_reel_set_script(p_queue_id bigint, p_script text)
returns void
language sql
security definer
set search_path = public
as $$
  update public."ReelQueue"
     set "Script" = nullif(trim(coalesce(p_script, '')), ''), "UpdatedAtUtc" = now()
   where "QueueId" = p_queue_id;
$$;

revoke all on function public.service_reel_set_script(bigint, text) from public, anon, authenticated;
grant execute on function public.service_reel_set_script(bigint, text) to service_role;

-- Backfill: the three Beginner Fishkeeping Reels (from marketing/reels/studio/reels/beginner1-3/script.json).
update public."ReelQueue" set "Script" = $s$Beginner Fishkeeping, Part 1: Setting up (stickman story: a customer and the store owner)
Customer: I'm starting my first aquarium!
Owner: Nice! Where will you put it?
Customer: On my bedside table, by the sunny window!
Owner: ...A bedside table? Let's see how that goes.
Customer: Wait... why is the water GREEN?! And why is the table bending?!
Owner: Direct sun grows algae and heats up the water. And that table can't hold the weight.
Owner: Come. Let's set it up the right way.
Owner: Step one: know your space. Measure where the tank will go, before you buy it.
Owner: Step two: use a real aquarium stand. Water weighs about one kilo per liter.
Owner: Step three: make sure it's level. Check the stand and the tank. An uneven tank puts stress on the glass.
Customer: So... no sunny window?
Owner: Step four: for beginners, no direct sunlight, and stay near a power outlet. Some pros use sun on purpose, like tanning arowanas. That's advanced.
Owner: Step five: get a good filter. It's the heart of your tank, and it holds the good bacteria.
Owner: Tricky space? We build custom tanks and stands to fit.
Customer: Got it! Space, stand, level, shade, filter!
Owner: Next: how to cycle your tank. Follow us for Part 2!$s$
 where "QueueId" = 2 and "FolderName" = '2026-12-09-beginner-part1';

update public."ReelQueue" set "Script" = $s$Beginner Fishkeeping, Part 2: Cycling your tank (stickman story: a customer and the store owner)
Customer: My tank's all set up! I'll take twenty fish... today!
Owner: You set it up when?
Customer: This morning!
Owner: ...Let's see how that goes.
Customer: Why are they all gasping at the top?!
Owner: New Tank Syndrome. No good bacteria yet, so ammonia builds up.
Owner: Come. Let me show you how to cycle.
Owner: Step one: add water conditioner. It removes chlorine, which kills fish and bacteria.
Owner: Step two: keep your filter running 24/7. That's where the good bacteria live.
Owner: Step three: bacteria turn ammonia into nitrite, then into nitrate, which is much safer.
Customer: How long does that take?!
Owner: From scratch, four to six weeks. Used filter wool, about a week. Safe Start, one to three days!
Owner: Step four: test! Ammonia and nitrite at zero. Nitrate under 40, even better under 20.
Owner: Need a test kit, Safe Start, or filter wool? We've got you.
Customer: Cycle first, test, then just a few fish!
Owner: Next: choosing fish. Follow us for Part 3!$s$
 where "QueueId" = 3 and "FolderName" = '2026-12-10-beginner-part2';

update public."ReelQueue" set "Script" = $s$Beginner Fishkeeping, Part 3: Adding fish (stickman story: a customer and the store owner)
Customer: My tank is cycled! Ammonia zero, nitrite zero!
Owner: Look at you! Okay, let's pick your fish.
Customer: Already got them!
Owner: ...Both in one bag?
Customer: Why is the big one chasing the little one?!
Owner: Big fish eat small fish. And never dump the bag water in.
Owner: Come. Let me show you how it's done.
Owner: Step one: choose healthy fish that get along. Clear eyes, active, no spots. Check their adult size.
Owner: Step two: acclimate. Float the bag 15 to 20 minutes. Add a cup of tank water every 5 minutes, 3 or 4 times.
Owner: Then net the fish in, no bag water. Lights off for a few hours.
Customer: Can I add them all at once?
Owner: Step three: a few at a time. Wait a week or two, so the bacteria can catch up.
Owner: Step four: feed lightly. Only what they finish in 2 minutes, once or twice a day.
Owner: Step five: change about 25 percent weekly. Vacuum the gravel, add conditioner.
Customer: Choose, acclimate, go slow, feed light, change water!
Owner: And enjoy! Watch your fish every day. Follow us for more!$s$
 where "QueueId" = 4 and "FolderName" = '2026-12-11-beginner-part3';

-- Result: each Reel, its Facebook video ids, and whether it has a script now.
select q."QueueId", q."FolderName", q."Status",
       string_agg(p."Page" || ':' || coalesce(p."VideoId", '-'), ', ' order by p."Page") as video_ids,
       (q."Script" is not null) as has_script,
       left(q."Script", 60) as script_start
from public."ReelQueue" q
left join public."ReelQueuePages" p on p."QueueId" = q."QueueId"
group by q."QueueId"
order by q."QueueId";
