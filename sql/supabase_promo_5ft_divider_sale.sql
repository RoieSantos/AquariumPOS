-- LIMITED STOCK SALE - 5ft aquarium (60" x 20" x 20") with 3 fixed dividers + FREE filter package
-- (2 pcs dual air pump AP-556 + 4 pcs bio sponge filter). Was PHP 7,500, now PHP 6,000. Only 3 pcs, stock at GMA.
-- Per "can you teach ai bot to this promo.. Stock onhand available in GMA Branch. Offer this on customer inquiring".
--
--   1. Creates ONE portal item in the AQUARIUM category (same way as supabase_item_clearance_75g_package.sql /
--      Item Setup > New Item): next code from the category prefix, matching Variants row, active, price = the SALE
--      price 6,000 (the bot and Order Now never see PromoPrice). Picture = the flyer
--      https://rspetstop.com/icons/promo-sale-5ft-divider.jpg (shows once docs/icons/promo-sale-5ft-divider.jpg is pushed).
--   2. Appends a promo block to AI Bot Setup > Custom Directions (ChatbotAiSettings Id 1), so the bot offers it and
--      can send the flyer with send_promo_image. It is the LAST section, under the heading
--      "LIMITED STOCK SALE - 5FT AQUARIUM WITH 3 FIXED DIVIDERS", so it can be cut off later the same way as
--      supabase_clearance_75g_sold_out.sql did for the 75G promo.
--   Stock is NOT set here: add the 3 units at GMA on the Physical Inventory Journal page.
--
-- Safe to re-run (item and block are only added once). Ends with ONE result.

do $$
declare
  v_name text := '5ft Aquarium with 3 Fixed Dividers + FREE Filter Package - LIMITED STOCK SALE';
  v_prefix text;
  v_code text;
  v_variation_id text := gen_random_uuid()::text;
  v_image text := 'https://rspetstop.com/icons/promo-sale-5ft-divider.jpg';
  v_description text :=
    'LIMITED STOCK SALE - only 3 pcs, available at the GMA branch. 5ft aquarium, 60" x 20" x 20" (L x W x H), '
    || 'with 3 fixed glass dividers (4 compartments). FREE filter package: 2 pcs dual air pump (AP-556) + '
    || '4 pcs bio sponge filter. Was PHP 7,500, now PHP 6,000 (save PHP 1,500).';
begin
  if exists (select 1 from public."Items" where "Name" = v_name) then
    raise notice 'Item already exists - nothing changed.';
    return;
  end if;

  select upper(nullif(trim("CodePrefix"), '')) into v_prefix from public."Categories" where "Code" = 'AQUARIUM';
  if v_prefix is null then
    raise exception 'Category AQUARIUM not found or has no code prefix - create the item on Item Setup > New Item instead.';
  end if;

  perform pg_advisory_xact_lock(hashtext('item-code|' || v_prefix));
  v_code := public._next_item_code(v_prefix);

  insert into public."Items" (
    "Code", "Name", "Description", "Brand", "CategoryCode", "SKU", "Price", "IsActive",
    "VariationId", "Images", "PortalEditedAtUtc", "PortalEditedBy"
  )
  values (
    v_code, v_name, v_description, null, 'AQUARIUM', v_code, 6000, true,
    v_variation_id, v_image, now(), 'sql: promo 5ft divider sale'
  );

  insert into public."Variants" ("VariationId", "MainItemCode", "ItemCode", "SKU", "VariantName", "Price", "CategoryCode", "Images")
  values (v_variation_id, v_code, v_code, v_code, v_name, 6000, 'AQUARIUM', v_image);
end;
$$;

update public."ChatbotAiSettings"
set "CustomDirections" = rtrim(coalesce("CustomDirections", ''), E' \t\r\n') || E'\n\n' ||
$block$LIMITED STOCK SALE - 5FT AQUARIUM WITH 3 FIXED DIVIDERS (only 3 pcs, stock at the GMA branch)
- What: 5ft aquarium, 60" x 20" x 20" (L x W x H), with 3 FIXED glass dividers (4 compartments) - great for breeding, quarantine or keeping fish separated.
- FREE filter package included: 2 pcs dual air pump (AP-556) + 4 pcs bio sponge filter (one sponge filter per compartment).
- Price: PHP 6,000 (was PHP 7,500 - save PHP 1,500). Item name: "5ft Aquarium with 3 Fixed Dividers + FREE Filter Package - LIMITED STOCK SALE" - order it like a normal item.
- Stock is at the GMA branch only: pick-up at GMA, or delivery from GMA following the usual delivery rules.
- WHEN TO OFFER: whenever a customer inquires about an aquarium / tank (any size, ready-made or custom, breeding / divider tanks) or asks about promos or sales, mention this promo once in a short friendly line, and offer to send the flyer. Don't push it again if they say they're not interested.
- Flyer: send it with send_promo_image using this exact URL when they want to see it or ask for details/photos: https://rspetstop.com/icons/promo-sale-5ft-divider.jpg
- The dividers are fixed (siliconed in) - they can't be removed. Don't promise a stand, glass thickness or other specs not listed here - say you'll check with the team.
- Only 3 pcs - first come, first served; payment first to reserve, same payment flow as other orders. If the item shows no stock left, tell the customer it's sold out.$block$
where "Id" = 1
  and position('LIMITED STOCK SALE - 5FT AQUARIUM WITH 3 FIXED DIVIDERS' in coalesce("CustomDirections", '')) = 0;

-- Check - one result.
select 'item' as section, i."Code" as ref,
       i."Name" || ' | price=' || i."Price" || ' active=' || i."IsActive" || ' | variants='
       || (select count(*) from public."Variants" v where v."MainItemCode" = i."Code") as info
from public."Items" i
where i."Name" = '5ft Aquarium with 3 Fixed Dividers + FREE Filter Package - LIMITED STOCK SALE'
union all
select 'bot_directions', s."Id"::text,
       'has promo=' || (position('LIMITED STOCK SALE - 5FT AQUARIUM WITH 3 FIXED DIVIDERS' in s."CustomDirections") > 0)
       || ' | ends with: ' || right(s."CustomDirections", 160)
from public."ChatbotAiSettings" s;
