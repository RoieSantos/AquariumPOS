-- Read-only: the standing Facebook caption directions (AI Bot Setup > Facebook Posts), e.g. the footer
-- every post must end with. Used when writing a Reel caption for marketing/reels/outbox/<name>/post.json
-- (see marketing/reels/README.md). Safe to run any time.
--   npx --no-install supabase db query --remote=hymcmesqgpliyyeghpgq --read-only -f sql/supabase_check_facebook_caption_directions.sql
select 'caption_directions' as section,
       coalesce((select "CaptionDirections" from public."FacebookPostSettings" where "Id" = 1), '(none set)') as detail;
