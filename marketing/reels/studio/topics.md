# Reel topic queue

The daily reel run takes the FIRST item that isn't done. Facts in a reel come only from this file, the shop's
own rules in the repo (e.g. the glass thickness rule in docs/WebAquariumCalculator/custom-aquarium-calculator.js)
or what Roie confirms in chat. If a topic says "needs Roie", ask him in the review message before building it.

## Ready to post (already built, ElevenLabs voices on the Starter plan, covers made)
Rebuild from the repo (`build_audio.py reels/<name>` + its render script), write the caption, send for approval.
1. (done - scheduled 2026-12-14) overstock - "When a customer wants 30 fish in a tiny bowl" (render_overstock.py, cover "30 FISH IN / ONE BOWL?!", banner "WHY OVERSTOCKING KILLS FISH")
2. (built - review/2026-12-17-glass, waiting for Roie's approval) glass - "75-gallon tank with 3mm glass" (render_glass.py, cover "75 GALLONS WITH / 3MM GLASS?!", banner "WATCH WHAT HAPPENS")
3b. (done - scheduled 2026-12-13) sealant - "Black or clear sealant? Rimless or braced?" (render_sealant.py, cover "BLACK OR CLEAR? / RIMLESS OR BRACED?", banner "WHICH LOOKS BETTER?"; cover frame at 27 s)
3. (done - scheduled 2026-12-12) fishwontdie - "Which fish won't die" (render2.py, then speed up 4% with ffmpeg to stay under 90 s; cover via cover_fishwontdie.py)

## To build (new reels) - most-asked customer questions first (Roie's list, 2026-12-09)
4. (done - scheduled 2026-12-15) Gallons explained: how big is 15g vs 20g vs 75g? (reels/gallons, render_gallons.py) Roie's standard sizes (2026-12-14): 15 gal 24x12x12 in, about 57 L, min glass 3mm braced / 6mm rimless; 20 gal 24x12x16, about 76 L, 6mm braced or rimless; 35 gal 30x16x18, about 142 L; 50 gal 36x18x18, about 191 L; 75 gal 48x18x20, about 283 L; 35-75 gal min glass 6mm braced / 10mm rimless. These are standard sizes; some may vary. Bigger tanks too (120, 150, even 280 gal) need 10-12mm glass. We build any size: tell us your size and we do the rest.
5. What's in a complete set? Tank, stand, sump, pump, pipes, assembled piece by piece. Needs Roie: what the shop's complete set includes.
6. (done - scheduled 2026-12-16) Overhead vs undersump: which one do you need? (reels/sump, render_sump.py) Facts approved by Roie 2026-12-14: overhead = tray on top, same length as the tank (standard 6 x 6 in), simple, cheapest, easy to rinse, but visible, noisier, takes lid/light space, no extra water; best under ~4 ft, freshwater, normal stocking, beginners, budget. Undersump = glass box in the stand (standard tank length x 18 x 18 in) with chambers and an overflow box, hidden, quieter, extra water = more stable, needs sump holder + more piping, about 3-4x an overhead; best 4 ft+, big messy fish, marine/reef, clean look. In between: we quote both. Both custom-built to fit the tank.
7. How thick should the glass be? 6mm vs 10mm vs 12mm by tank size, with a too-thin tank cracking ("50 gal nabasag na ilalim" came up). Facts = the shop rule getMinimumGlassForSize in docs/WebAquariumCalculator/custom-aquarium-calculator.js: 3mm only up to 24" long (and 15 gal once a side is over 12"); 6mm braced up to 20" tall and 20" wide (up to 72" long at 18" tall or less, 60" above 18"); rimless 6mm only up to 15" tall, 20" wide, 48" long and under 30 gal; 10mm up to 24" tall, 24" wide, 72" long, 180 gal; 12mm beyond that; 19mm at 48" tall or more. Never thin the glass to save money.
8. Best tank for a betta, arowana or goldfish (betta asked 119x, arowana 69x - all big-tank buyers). Arowana approved: grows up to about 3 ft; adult needs at least 6 ft long and 20-24 in wide, height depends on the setup; we build custom tanks. Needs Roie: betta and goldfish recommendations.
9. Custom aquarium: how to order one - measure the space, choose glass, sealant and stand, get a quote. Build time (Roie, 2026-12-14): most custom tanks about 3-5 days, 10mm and thicker glass about 10-15 days (new tanks need time to cure).
9b. Why does a custom tank take days? (built - reels/cure, render_cure.py; review/2026-12-18-cure, waiting for Roie's approval) Facts: Roie's build times above; the silicone holds the glass together and needs time to fully set (strong, leak-free); thick glass is pre-ordered and cut to size and thicker joints need extra curing (shop rule in chatbot-engine.ts).
10. Stand guide: 1, 2 or 3 layers? Needs Roie: when the shop recommends each.
10b. What to put in your filter chambers? (Roie's idea, 2026-12-14) Needs Roie: which filter media the shop uses/recommends and in what order (mechanical, biological, chemical...).
11. Delivery and the 5k minimum, explained (most-tapped ad button, "is 100 real?" doubt). Needs Roie: the exact delivery rules. Never guess these.
12. (built - see 3b in Ready to post) Black vs clear sealant, rimless vs rimmed.

## Later
13. Which filter should I get? (bonus) - sponge / hang-on-back / canister / sump (we build custom sumps). Needs Roie: the flow rule of thumb the shop uses, if any.
14. What size aquarium should I get? - pick fish first (adult size), bigger is more stable, check space and stand (1 L of water = about 1 kg). Needs Roie: recommended tank size for one adult flowerhorn.
15. (built - reels/overfeed, render_overfeed.py; review/2026-12-19-overfeed, waiting for Roie's approval) Don't overfeed - feed what they finish in about 2 minutes, once or twice a day; leftovers turn into ammonia.
16. Quarantine new fish (advanced). Needs Roie: how the shop advises quarantine (tank, how long).
(The beginner "first aquarium" idea is done: beginner Part 1-3.)

17. Aquarium filters Part 1: AIO, top filter, canister, trickle (built - reels/filters1; review/2026-12-20-filters1, waiting for Roie's approval). Part 2 (sponge, hang-on-back, internal, undergravel, box/corner) built - reels/filters2; review/2026-12-21-filters2, waiting for Roie's approval. Facts (sent to Roie 2026-12-14, he split them into 2 parts with no corrections): canister = sealed canister outside the tank, usually in the stand, hoses out and back, lots of media, quiet, hidden, open it to clean, medium-large and planted tanks; trickle/wet-dry = water trickles through media trays open to the air, very good biological filtration, stacked trays or part of a sump; sponge = air pump bubbles pull water through a sponge, cheap, gentle, safe for fry and shrimp, backup/quarantine; HOB = hangs on the back rim, pulls water up into a media box, spills back like a waterfall, easy to set up and clean, needs a rimless tank (thicker glass), small-medium tanks; internal = small pump + sponge inside the tank on suction cups, cheap, simple, takes space, small tanks; undergravel = plate under the gravel, air or a pump pulls water down so the gravel is the filter, old-school, cheap, vacuum the gravel often; box/corner = small air-driven box with floss/media in a corner, cheap, gentle, fry/breeding/small tanks. top filter (Roie added) = a filter box on top of the tank, pump pushes water up, drips through media back in, like a small overhead; AIO (we build): filter chambers, heater and return pump built into the tank, back or side filter, no sump needed.

Ideas Roie can add any time: write them at the end of "To build".
