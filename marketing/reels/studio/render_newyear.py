"""New Year's Eve (one night-time counter scene, party hats, fireworks outside): opens zoomed on a fishbowl whose
fish dart around in panic at each bang (hook), Vic explains why, gives 5 tips (light off + dark cloth over the
bowl, close windows, no tapping, normal feeding, battery air pump), the fish calm down, then the big
Happy New Year greeting, the closed days (Dec 31 and Jan 1, same as the Dec 15 holiday Reel) and the outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_newyear.py OUT.mp4 [frames,csv]"""
import os, sys, math, subprocess, random
import os as _os
NO_TEXT = bool(_os.environ.get("NO_TEXT"))
ASSETS = _os.environ.get("REEL_ASSETS", _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), "assets"))
OUT = sys.argv[1]; ONLY = sys.argv[2] if len(sys.argv) > 2 else None
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.argv = ["render2.py", OUT]
import cairo
from PIL import Image
import render as R
import render2 as V
from render import keyed, lerp, ease, rrect, INK, W, H, FPS

R.TIPS = []
R.TITLE = R.SYNC.get("title", R.TITLE)
R.T_SWAP = 1e9; V.T_SWAP = 1e9
S, E = V.S, V.E
DUR = R.SYNC["dur"]
GOLD = (1, 0.82, 0.2)
NAVY = (0.08, 0.1, 0.3)
RED = (0.82, 0.18, 0.22)
_o0, _o1 = V.T["outro"]; V.T["outro"] = (_o0 + 0.8 * (_o1 - _o0), _o1)   # follow screen comes in at "Follow us for more!"
V.OUTRO_TOP = "Happy New Year!"; V.OUTRO_BOTTOM = "for more fish tips!"

TIPS = [("t1", "1", "TIP 1 - LIGHTS OFF", "Turn off the tank light or cover it with a dark cloth"),
        ("t2", "2", "TIP 2 - CLOSE WINDOWS", "Keep fireworks smoke and ash out of the water"),
        ("t3", "3", "TIP 3 - HANDS OFF", "No tapping the glass, don't move the tank"),
        ("t4", "4", "TIP 4 - FEED NORMALLY", "No extra party food tonight"),
        ("t5", "5", "TIP 5 - KEEP AIR ON", "Have a battery air pump ready for brownouts")]
TIP_COLS = [(0.12, 0.55, 0.35), (0.15, 0.45, 0.85), RED, (0.85, 0.5, 0.1), (0.45, 0.25, 0.75)]

# ------------------------------------------------------------------ fireworks
def _bursts():
    rnd = random.Random(7); out = []
    cols = [(1, 0.35, 0.35), (1, 0.85, 0.25), (0.4, 0.85, 1), (0.6, 1, 0.5), (1, 0.5, 0.95), (1, 1, 1)]
    big = [S("q1") - 0.8, S("q1") - 0.5, S("q1") - 0.35, S("q1") + 1.6, S("q1") + 1.8, S("why") + 1.5, S("what")]
    for tb in big:
        out.append(dict(t=tb, x=150 + rnd.random() * 780, y=560 + rnd.random() * 180, col=rnd.choice(cols), n=36, r=210 + rnd.random() * 90))
    tb = S("five")
    while tb < S("calm"):                      # small far-away ones in the background during the tips
        out.append(dict(t=tb, x=120 + rnd.random() * 840, y=320 + rnd.random() * 300, col=rnd.choice(cols), n=24, r=140 + rnd.random() * 60))
        tb += 2.6 + rnd.random() * 1.8
    for i in range(9):                         # midnight-style finale with the greeting
        out.append(dict(t=S("hny") - 0.3 + i * 0.45, x=120 + rnd.random() * 840, y=300 + rnd.random() * 400, col=rnd.choice(cols), n=36, r=230 + rnd.random() * 110))
    return out

BURSTS = None

def fireworks(c, t):
    for b in BURSTS:
        a = t - b["t"]
        if a < -0.35 or a > 1.7:
            continue
        if a < 0:                                  # rising trail
            k = 1 + a / 0.35
            c.move_to(b["x"], b["y"] + 500 * (1 - k)); c.line_to(b["x"], b["y"] + 500 * (1 - k) + 60)
            c.set_source_rgba(1, 0.9, 0.6, 0.8); c.set_line_width(5); c.stroke(); continue
        k = 1 - math.exp(-a * 3.2); fade = max(0, 1 - a / 1.7)
        c.arc(b["x"], b["y"], 40 + 60 * (1 - fade), 0, 6.28)
        c.set_source_rgba(*b["col"], 0.35 * max(0, 1 - a * 3)); c.fill()
        for i in range(b["n"]):
            ang = i * 6.283 / b["n"]
            px = b["x"] + math.cos(ang) * b["r"] * k
            py = b["y"] + math.sin(ang) * b["r"] * k + 90 * a * a
            c.move_to(px, py)
            c.line_to(px - math.cos(ang) * 26 * fade, py - math.sin(ang) * 26 * fade - 6)
            c.set_source_rgba(*b["col"], fade); c.set_line_width(9); c.stroke()
            c.arc(px, py, 7 * fade + 1, 0, 6.28); c.set_source_rgba(1, 1, 1, fade); c.fill()

def flash(t):
    v = 0
    for b in BURSTS:
        a = t - b["t"]
        if 0 <= a < 0.4 and b["n"] > 30:
            v = max(v, 0.22 * (1 - a / 0.4))
    return v

# ------------------------------------------------------------------ fish state
def panic(t):
    """1 = darting in panic, 0 = calm. Calms once the light goes off and the cloth is on (tip 1)."""
    return 1 - ease((t - (S("t1") + 1.2)) / 3.0)

def since_bang(t):
    best = 9
    for b in BURSTS:
        a = t - b["t"]
        if 0 <= a and b["n"] > 30:
            best = min(best, a)
    return best

def light(t):   # tank light on/off
    return 1 - ease((t - (S("t1") + 0.5)) / 0.4)

def cloth(t):   # dark cloth drops over the back/top of the bowl
    return ease((t - (S("t1") + 1.6)) / 0.6)

def fishbowl(c, t, x, y):
    r = 105; p = panic(t); jolt = math.exp(-since_bang(t) * 5) * p
    c.save()
    c.arc(x, y - r, r, 0, 6.28); c.set_source_rgba(0.75, 0.92, 1, 0.35); c.fill()
    c.save(); c.arc(x, y - r, r - 6, 0, 6.28); c.clip()
    lt = light(t)
    c.rectangle(x - r, y - r * 1.45, 2 * r, 2 * r)
    c.set_source_rgba(lerp(0.12, 0.3, lt), lerp(0.25, 0.65, lt), lerp(0.5, 0.95, lt), 0.6); c.fill()
    c.rectangle(x - r, y - 22, 2 * r, 30); c.set_source_rgb(0.85 * lerp(0.6, 1, lt), 0.75 * lerp(0.6, 1, lt), 0.55 * lerp(0.6, 1, lt)); c.fill()
    for j, (col, ph) in enumerate((((1, 0.5, 0.12), 0.0), ((1, 0.85, 0.2), 2.1))):
        sp = lerp(1.0, 3.6, p)
        fx = x + (38 - 10 * j) * math.sin(t * 1.2 * sp + ph) + p * 14 * math.sin(t * 19 + j) + jolt * 30 * (1 if j else -1)
        fy = y - r + 10 + 9 * math.sin(t * 1.9 * sp + ph) - 22 * j + p * 10 * math.sin(t * 15 + j * 2) - jolt * 18
        d = 1 if math.cos(t * 1.2 * sp + ph) > 0 else -1
        c.save(); c.translate(fx, fy); c.scale(d * (0.85 - 0.15 * j), 0.85 - 0.15 * j)
        wag = 0.25 * math.sin(t * lerp(9, 24, p))
        c.move_to(-28, 0); c.line_to(-58, -22 + 10 * wag); c.line_to(-58, 22 + 10 * wag); c.close_path()
        c.set_source_rgb(*[v * lerp(0.75, 1, lt) for v in col]); c.fill()
        c.save(); c.scale(1.4, 1); c.arc(0, 0, 26, 0, 6.28); c.restore(); c.fill()
        c.arc(18, -6, 7 + 3 * p, 0, 6.28); c.set_source_rgb(1, 1, 1); c.fill()
        c.arc(20, -6, 3.5, 0, 6.28); c.set_source_rgb(0, 0, 0); c.fill()
        if p > 0.5:   # scared "o" mouth
            c.arc(27, 7, 4, 0, 6.28); c.set_line_width(3); c.stroke()
        else:
            c.arc(26, 8, 5, 0.2, 2.6); c.set_line_width(3); c.stroke()
        # tiny party hat
        c.save(); c.translate(4, -24); c.rotate(-0.2)
        c.move_to(-12, 0); c.line_to(0, -30); c.line_to(12, 0); c.close_path(); c.set_source_rgb(*GOLD); c.fill()
        c.arc(0, -31, 4, 0, 6.28); c.set_source_rgb(*RED); c.fill()
        c.restore(); c.restore()
    for i in range(5 if t > S("t5") else 3):   # air bubbles (keep the air pump on)
        by = y - 20 - ((t * 60 + i * 40) % 170)
        c.arc(x + 55 - 6 * i, by, 4 + i % 2 * 2, 0, 6.28); c.set_source_rgba(1, 1, 1, 0.7); c.set_line_width(2); c.stroke()
    c.restore()
    c.arc(x, y - r, r, 0, 6.28); c.set_source_rgba(0.2, 0.4, 0.55, 0.9); c.set_line_width(6); c.stroke()
    c.arc(x - 45, y - r - 45, 30, 3.6, 4.6); c.set_source_rgba(1, 1, 1, 0.7); c.set_line_width(8); c.stroke()
    # tank light clipped to the bowl top
    rrect(c, x - 70, y - 2 * r - 26, 140, 26, 10); c.set_source_rgb(0.25, 0.25, 0.28); c.fill()
    if lt > 0.01:
        rrect(c, x - 60, y - 2 * r - 6, 120, 8, 4); c.set_source_rgba(1, 1, 0.8, lt); c.fill()
    # dark cloth draped over the back and top
    k = cloth(t)
    if k > 0.001:
        top = y - 2 * r - 40; drop = lerp(0, r * 0.7, k)
        c.move_to(x - r - 18, top - 60 * (1 - k))
        c.curve_to(x - r * 0.5, top - 30 - 60 * (1 - k), x + r * 0.5, top - 30 - 60 * (1 - k), x + r + 18, top - 60 * (1 - k))
        c.line_to(x + r + 22, top + drop)
        for i in range(6, -1, -1):
            c.line_to(x - r - 22 + (2 * r + 44) * i / 6, top + drop + (14 if i % 2 else 0))
        c.close_path(); c.set_source_rgba(*NAVY, 0.96); c.fill()
    # battery air pump beside the bowl (tip 5)
    kp = ease((t - S("t5") - 0.2) / 0.35)
    if kp > 0.01:
        c.save(); c.translate(x + 175, y); c.scale(kp, kp)
        rrect(c, -48, -78, 96, 78, 12); c.set_source_rgb(0.2, 0.55, 0.3); c.fill()
        rrect(c, -30, -64, 60, 26, 6); c.set_source_rgb(1, 1, 1); c.fill()
        c.select_font_face("Archivo Black"); c.set_font_size(15); c.set_source_rgb(0.2, 0.55, 0.3)
        te = c.text_extents("BATTERY"); c.move_to(-te.width / 2 - te.x_bearing, -45); c.show_text("BATTERY")
        c.move_to(-40, -20); c.curve_to(-90, -20, -110, -150, -150, -150)
        c.set_source_rgb(0.35, 0.6, 0.4); c.set_line_width(5); c.stroke()
        c.restore()
    c.restore()

def own_p(t):
    p = dict(t=t, look=0.6, brow=-0.1, lid=0.0, pupil=1.1, twitch=0, smile=0.7, mouth=R.mouth_amt("own", t))
    if R.talking("own", t): p.update(look=0.15)
    if S("hny") - 0.2 < t: p.update(smile=1.0, brow=-0.3, pupil=1.3)
    p["lid"] = max(p["lid"], R.blink(t, 0.0)); p["raise"] = 0
    return p

def cust_p(t):
    p = dict(t=t, look=-0.6, brow=-0.4, raise_=0.6, lid=0, pupil=1.2, mouth=R.mouth_amt("cust", t), smile=0.5)
    if t < E("what") + 0.3: p.update(brow=0.35, raise_=1.2, smile=0.0, look=-0.35, look_y=0.4, pupil=1.45)
    if S("calm") - 0.1 < t: p.update(smile=1.0, raise_=1.0, pupil=1.35)
    p["lid"] = max(p["lid"], R.blink(t, 0.7)); p["raise"] = p.pop("raise_")
    return p

def party_hat(c, x, y, r, col, stripe):
    c.save(); c.translate(x, y - r * 0.8); c.rotate(-0.12)
    c.move_to(-r * 0.55, 0); c.line_to(0, -r * 1.25); c.line_to(r * 0.55, 0); c.close_path()
    c.set_source_rgb(*col); c.fill_preserve(); c.save(); c.clip()
    for i in range(4):
        yy = -r * 0.25 - i * r * 0.3
        c.rectangle(-r, yy, 2 * r, r * 0.1); c.set_source_rgb(*stripe); c.fill()
    c.restore()
    c.arc(0, -r * 1.28, r * 0.14, 0, 6.28); c.set_source_rgb(1, 1, 1); c.fill()
    c.restore()

def scene(c, t, bg):
    z = ease((t - (S("why") - 0.2)) / 0.9)   # starts zoomed on the panicking fish, pulls back as Vic explains
    z2 = ease((t - (S("calm") - 0.2)) / 0.7) * (1 - ease((t - (E("calm") + 0.2)) / 0.6))   # quick look at the calm fish
    s = lerp(lerp(1.5, 1.2, z), 1.55, z2); cx = lerp(lerp(545, 540, z), 545, z2); cy = lerp(lerp(1110, 1010, z), 1130, z2)
    c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
    c.set_source_surface(bg, 0, 0); c.paint()
    c.rectangle(0, 0, W, H); c.set_source_rgba(0.02, 0.03, 0.15, 0.45); c.fill()   # night
    fireworks(c, t)                               # behind the characters, as if seen outside
    ob = 4 * math.sin(t * 1.8); cb = 4 * math.sin(t * 1.6 + 1)
    if t < E("q1"): cb -= 16 * math.exp(-since_bang(t) * 6)   # jumps at each bang
    R.draw_body(c, 300, 1000 + ob, 160, (0.95, 0.95, 0.92), apron=True)
    R.draw_body(c, 790, 1010 + cb, 155, (0.85, 0.3, 0.35))
    R.draw_counter(c, t)
    fishbowl(c, t, 545, 1335)
    R.draw_head(c, 790, 1010 + cb, 155, R.CUST_SKIN, cust_p(t), "cust")
    R.draw_head(c, 300, 1000 + ob, 160, R.OWN_SKIN, own_p(t), "own")
    party_hat(c, 300, 1000 + ob, 160, (0.2, 0.45, 0.95), GOLD)
    party_hat(c, 790, 1010 + cb, 155, (0.9, 0.3, 0.6), (1, 1, 1))
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    R.draw_arm(c, 230, 1250, 200, 1300, 170, 1345, R.OWN_SKIN)
    if S("why") - 0.1 < t < E("five") + 0.2:          # points outside / at the bowl
        R.draw_arm(c, 370, 1250, 420, 1200, 455, 1185 + 6 * math.sin(t * 4), R.OWN_SKIN, finger=True)
    elif S("t1") - 0.1 < t < E("t5") + 0.2:          # counts the tips on raised hand
        R.draw_arm(c, 370, 1250, 430, 1130, 460, 1040 + 6 * math.sin(t * 5), R.OWN_SKIN, finger=True)
    elif S("hny") - 0.1 < t < E("ty"):               # waves
        R.draw_arm(c, 370, 1250, 420, 1120, 440 + 15 * math.sin(t * 9), 990, R.OWN_SKIN)
    else:
        R.draw_arm(c, 370, 1250, 390, 1300, 410, 1345, R.OWN_SKIN)
    if t < E("what"):                                # hands up in panic
        R.draw_arm(c, 720, 1250, 700, 1130, 680, 1050 + 8 * math.sin(t * 12), R.CUST_SKIN)
    elif S("t3") - 0.1 < t < S("t3") + 1.4:          # about to tap the glass... then pulls back
        k = ease((t - S("t3")) / 0.4) * (1 - ease((t - S("t3") - 0.9) / 0.4))
        R.draw_arm(c, 720, 1250, 690, 1250, lerp(748, 650, k), lerp(1345, 1235, k), R.CUST_SKIN, finger=True)
    elif S("hny") - 0.1 < t < E("ty"):
        R.draw_arm(c, 720, 1250, 690, 1120, 660, 990 + 10 * math.sin(t * 9), R.CUST_SKIN)
    else:
        R.draw_arm(c, 720, 1250, 735, 1300, 748, 1345, R.CUST_SKIN)
    c.restore()

_CF = random.Random(5)
CONFETTI = [dict(x=_CF.random() * W, sp=150 + _CF.random() * 200, ph=_CF.random() * 6.28, o=_CF.random() * H,
                 col=_CF.choice([GOLD, RED, (0.3, 0.7, 1), (0.5, 0.9, 0.4), (1, 1, 1)])) for _ in range(80)]

def confetti(c, t):
    k = ease((t - S("hny") + 0.2) / 0.3)
    if k <= 0: return
    for f in CONFETTI:
        y = (f["o"] + (t - S("hny")) * f["sp"]) % (H + 40) - 20
        x = f["x"] + 30 * math.sin(t * 2 + f["ph"])
        c.save(); c.translate(x, y); c.rotate(t * 4 + f["ph"])
        c.rectangle(-9, -5, 18, 10); c.set_source_rgba(*f["col"], 0.9 * k); c.fill(); c.restore()

def calendar(c, t):
    if NO_TEXT: return
    k = V.slide(t, S("c1") - 0.1, E("c1") + 0.3)
    if k <= 0.001: return
    c.save(); c.translate(540, 520); c.scale(k, k); c.translate(-540, -520)
    V.panel_base(c, 300, 340, "CLOSED DAYS", RED)
    c.select_font_face("Archivo Black"); c.set_font_size(26); c.set_source_rgb(0.35, 0.35, 0.4)
    txt = "BOTH BRANCHES - MESSAGE US ANYTIME"; te = c.text_extents(txt); c.move_to(540 - te.width / 2 - te.x_bearing, 405); c.show_text(txt)
    for i, (dates, name, col, dl) in enumerate((("TODAY, DEC 31", "New Year's Eve", NAVY, 0.0), ("JAN 1", "New Year's Day", (0.85, 0.6, 0.1), 1.0))):
        ki = ease((t - S("c1") - 0.1 - dl) / 0.25)
        if ki <= 0: continue
        y = 425 + i * 98
        c.save(); c.translate(540, y + 42); c.scale(ki, ki); c.translate(-540, -(y + 42))
        rrect(c, 95, y, 890, 84, 42); c.set_source_rgb(*col); c.fill()
        c.select_font_face("Anton"); c.set_font_size(52); c.set_source_rgb(1, 1, 1)
        c.move_to(130, y + 62); c.show_text(dates)
        c.select_font_face("Archivo Black"); c.set_font_size(34); te = c.text_extents(name)
        c.move_to(950 - te.width - te.x_bearing, y + 56); c.show_text(name)
        c.restore()
    c.restore()

def greeting(c, t):
    if NO_TEXT: return
    k = max(V.slide(t, S("hny") - 0.05, S("c1") - 0.15), V.slide(t, _o0 - 0.1, V.S("outro") - 0.6))
    if k <= 0.001: return
    c.save(); c.translate(540, 520); c.scale(k, k); c.translate(-540, -520)
    rrect(c, 70, 290, 940, 470, 40); c.set_source_rgba(*NAVY, 0.96); c.fill_preserve()
    c.set_source_rgb(*GOLD); c.set_line_width(10); c.stroke()
    for txt, y, fs, font, col in (("FROM THE RSPETSTOP FAMILY", 365, 40, "Anton", GOLD),
                                  ("HAPPY NEW YEAR", 475, 100, "Anton", (1, 1, 1)),
                                  ("2027", 590, 100, "Anton", GOLD),
                                  ("Thank you for this year!  - Vic", 700, 40, "Archivo Black", (1, 1, 1))):
        c.select_font_face(font); c.set_font_size(fs); te = c.text_extents(txt)
        c.move_to(540 - te.width / 2 - te.x_bearing, y); c.set_source_rgb(*col); c.show_text(txt)
    c.restore()

def main():
    global BURSTS
    BURSTS = _bursts()
    R.load_logo(ASSETS + "/logo.png")
    bg = V.bg_from_photo(ASSETS + "/shop_cartoon.png")
    proc = None
    if not ONLY:
        proc = subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgra", "-s", f"{W}x{H}",
                                 "-r", str(FPS), "-i", "-", "-i", os.environ["AUDIO"], "-shortest", "-c:v", "libx264",
                                 "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k",
                                 "-movflags", "+faststart", OUT], stdin=subprocess.PIPE)
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    frames = [int(float(x) * FPS) for x in ONLY.split(",")] if ONLY else range(int(DUR * FPS))
    for f in frames:
        t = f / FPS
        c = cairo.Context(surf); c.set_source_rgb(0, 0, 0); c.paint()
        scene(c, t, bg)
        fl = flash(t)
        if fl > 0:
            c.rectangle(0, 0, W, H); c.set_source_rgba(1, 0.95, 0.85, fl); c.fill()
        confetti(c, t)
        rg = cairo.RadialGradient(540, 960, 500, 540, 960, 1250)
        rg.add_color_stop_rgba(0, 0, 0, 0, 0); rg.add_color_stop_rgba(1, 0, 0, 0, 0.45)
        c.set_source(rg); c.paint()
        covered = V.outro(c, t)
        if not covered:
            R.draw_title(c)
            greeting(c, t)
            if t < _o0 - 0.1:
                calendar(c, t)
                for i, (tag, icon, head, text) in enumerate(TIPS):
                    V.card(c, t, S(tag) - 0.05, E(tag) + 0.25, head, text, icon, TIP_COLS[i])
                V.card(c, t, S("calm") - 0.05, E("calm") + 0.3, "CALM FISH", "Dark, quiet and steady - just like that", "+", (0.12, 0.55, 0.35))
            if t < V.S("outro") - 0.2:
                R.draw_caption(c, t)
        surf.flush()
        if ONLY:
            Image.frombuffer("RGBA", (W, H), bytes(surf.get_data()), "raw", "BGRA", 0, 1).convert("RGB").resize((1080, 1920) if os.environ.get("FULL_FRAMES") else (360, 640)).save(f"fr_{f}.png")
        else:
            proc.stdin.write(bytes(surf.get_data()))
    if proc:
        proc.stdin.close(); proc.wait()

if __name__ == "__main__":
    main()
