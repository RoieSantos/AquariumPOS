# Reel topic queue

The daily reel run takes the FIRST item that isn't done. Facts in a reel come only from this file, the shop's
own rules in the repo (e.g. the glass thickness rule in docs/WebAquariumCalculator/custom-aquarium-calculator.js)
or what Roie confirms in chat. If a topic says "needs Roie", ask him in the review message before building it.

## Ready to post (already built, ElevenLabs voices on the Starter plan, covers made)
Rebuild from the repo (`build_audio.py reels/<name>` + its render script), write the caption, send for approval.
1. overstock - "When a customer wants 30 fish in a tiny bowl" (render_overstock.py, cover "30 FISH IN / ONE BOWL?!", banner "WHY OVERSTOCKING KILLS FISH")
2. glass - "75-gallon tank with 3mm glass" (render_glass.py, cover "75 GALLONS WITH / 3MM GLASS?!", banner "WATCH WHAT HAPPENS")
3. fishwontdie - "Which fish won't die" (render2.py, then speed up 4% with ffmpeg to stay under 90 s; cover via cover_fishwontdie.py)

## To build (new reels)
4. Arowana in a 2ft tank - approved facts: arowanas grow up to about 3 ft; an adult needs a tank at least 6 ft long and 20-24 in wide, height depends on the setup; always check a fish's ADULT size; we build custom tanks. (render_arowana.py exists; script needs re-adding as reels/arowana.)
5. Which filter should I get? (bonus) - sponge / hang-on-back / canister / sump (we build custom sumps). Needs Roie: the flow rule of thumb the shop uses, if any.
6. What size aquarium should I get? - pick fish first (adult size), bigger is more stable, check space and stand (1 L of water = about 1 kg). Needs Roie: recommended tank size for one adult flowerhorn.
7. Don't overfeed (the #1 beginner mistake) - feed what they finish in about 2 minutes, once or twice a day; leftovers turn into ammonia.
8. Quarantine new fish (advanced follow-up to the beginner series). Needs Roie: how the shop advises quarantine (tank, how long).

Ideas Roie can add any time: write them at the end of "To build".
