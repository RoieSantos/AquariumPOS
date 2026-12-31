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
    big = [S("q1") - 0.8, S("q1") - 0.5, S("q1") - 0.35, S("q1") + 1.6, S("q1") + 1.8, S("q1") + 2.3, S("why") + 1.5, S("what")]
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

def draw_burst(c, t, b):
    a = t - b["t"]
    if a < -0.35 or a > 1.7:
        return
    if a < 0:                                  # rising trail
        k = 1 + a / 0.35
        c.move_to(b["x"], b["y"] + 500 * (1 - k)); c.line_to(b["x"], b["y"] + 500 * (1 - k) + 60)
        c.set_source_rgba(1, 0.9, 0.6, 0.8); c.set_line_width(5); c.stroke(); return
    k = 1 - math.exp(-a * 3.2); fade = max(0, 1 - a / 1.7)
    if a < 0.15:
        c.new_path(); c.arc(b["x"], b["y"], 18 + 140 * a, 0, 6.28)
        c.set_source_rgba(*b["col"], 0.9 * (1 - a / 0.15)); c.fill()
    for i in range(b["n"]):
        ang = i * 6.283 / b["n"]
        px = b["x"] + math.cos(ang) * b["r"] * k
        py = b["y"] + math.sin(ang) * b["r"] * k + 90 * a * a
        c.move_to(px, py)
        c.line_to(px - math.cos(ang) * 26 * fade, py - math.sin(ang) * 26 * fade - 6)
        c.set_source_rgba(*b["col"], fade); c.set_line_width(9); c.stroke()
        c.arc(px, py, 7 * fade + 1, 0, 6.28); c.set_source_rgba(1, 1, 1, fade); c.fill()

def fireworks(c, t):
    for b in BURSTS:
        if b["t"] > T_IN() - 0.4 or b["n"] <= 30:   # big bangs before the cut are shown outside
            draw_burst(c, t, b)

def flash(t):
    v = 0
    for b in BURSTS:
        a = t - b["t"]
        if 0 <= a < 0.4 and b["n"] > 30:
            v = max(v, 0.22 * (1 - a / 0.4))
    return v


# ------------------------------------------------------------------ opening: night street outside the shop
HO = 2700                      # tall world, the camera tilts down from the fireworks to the shop front
def T_IN(): return S("q1") + 1.9   # cut inside through the shop window

def star_path(c, x, y, r, r2, rot=-math.pi / 2):
    for i in range(10):
        a = rot + i * math.pi / 5; rr = r if i % 2 == 0 else r2
        (c.move_to if i == 0 else c.line_to)(x + rr * math.cos(a), y + rr * math.sin(a))
    c.close_path()

def outdoor_bg():
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, HO); c = cairo.Context(surf)
    g = cairo.LinearGradient(0, 0, 0, 1800)
    g.add_color_stop_rgb(0, 0.02, 0.02, 0.1); g.add_color_stop_rgb(0.6, 0.08, 0.06, 0.25); g.add_color_stop_rgb(1, 0.25, 0.12, 0.35)
    c.set_source(g); c.rectangle(0, 0, W, HO); c.fill()
    rnd = random.Random(11)
    for _ in range(140):
        c.arc(rnd.random() * W, rnd.random() * 1400, 1 + rnd.random() * 2.2, 0, 6.28); c.set_source_rgba(1, 1, 1, 0.3 + rnd.random() * 0.6); c.fill()
    c.arc(860, 230, 70, 0, 6.28); c.set_source_rgb(1, 0.97, 0.85); c.fill()
    c.arc(890, 210, 64, 0, 6.28); c.set_source_rgb(0.03, 0.03, 0.12); c.fill()      # crescent moon
    # far skyline
    x = 0
    while x < W:
        bw = 50 + rnd.random() * 90; bh = 120 + rnd.random() * 260
        c.rectangle(x, 1650 - bh, bw, bh + 200); c.set_source_rgb(0.1, 0.08, 0.2); c.fill()
        for wy in range(int(1650 - bh + 15), 1640, 34):
            for wx in range(int(x + 10), int(x + bw - 12), 24):
                if rnd.random() < 0.35:
                    c.rectangle(wx, wy, 10, 14); c.set_source_rgba(1, 0.85, 0.45, 0.7); c.fill()
        x += bw + 6
    # houses on both sides
    for hx, hw, col, roof in ((-60, 330, (0.85, 0.55, 0.35), (0.55, 0.2, 0.2)), (850, 320, (0.35, 0.6, 0.75), (0.2, 0.3, 0.5))):
        top = 1780
        c.rectangle(hx, top, hw, 2260 - top); c.set_source_rgb(*[v * 0.55 for v in col]); c.fill()
        c.move_to(hx - 30, top); c.line_to(hx + hw / 2, top - 170); c.line_to(hx + hw + 30, top); c.close_path()
        c.set_source_rgb(*[v * 0.6 for v in roof]); c.fill()
        for wx, wy in ((hx + 60, top + 80), (hx + hw - 140, top + 80)):
            rrect(c, wx, wy, 90, 110, 6); c.set_source_rgb(1, 0.82, 0.4); c.fill()
            c.rectangle(wx + 42, wy, 6, 110); c.rectangle(wx, wy + 52, 90, 6); c.set_source_rgb(0.3, 0.2, 0.15); c.fill()
        rrect(c, hx + hw / 2 - 45, 2090, 90, 170, 6); c.set_source_rgb(0.3, 0.18, 0.12); c.fill()
    # the shop front
    sx0, sx1, st = 250, 830, 1720
    c.rectangle(sx0, st, sx1 - sx0, 2260 - st); c.set_source_rgb(0.18, 0.2, 0.24); c.fill()
    c.move_to(sx0 - 40, st); c.line_to(sx1 + 40, st); c.line_to(sx1 + 20, st - 40); c.line_to(sx0 - 20, st - 40); c.close_path()
    c.set_source_rgb(0.1, 0.1, 0.12); c.fill()
    rrect(c, sx0 + 40, st + 30, sx1 - sx0 - 80, 120, 14); c.set_source_rgb(0.06, 0.08, 0.1); c.fill_preserve()
    c.set_source_rgb(1, 0.82, 0.2); c.set_line_width(6); c.stroke()
    c.select_font_face("Anton"); c.set_font_size(92); te = c.text_extents("RSPetStop")
    c.move_to(540 - te.width / 2 - te.x_bearing, st + 90 - te.height / 2 - te.y_bearing)
    c.text_path("RSPetStop"); c.set_source_rgb(0, 0, 0); c.set_line_width(10); c.stroke_preserve(); c.set_source_rgb(1, 0.85, 0.2); c.fill()
    # striped awning
    for i in range(10):
        c.move_to(sx0 + i * 58, st + 175); c.line_to(sx0 + (i + 1) * 58, st + 175); c.line_to(sx0 + (i + 1) * 58, st + 235)
        c.curve_to(sx0 + (i + 0.7) * 58, st + 260, sx0 + (i + 0.3) * 58, st + 260, sx0 + i * 58, st + 235); c.close_path()
        c.set_source_rgb(*((0.12, 0.55, 0.35) if i % 2 else (0.95, 0.95, 0.92))); c.fill()
    # big window with glowing tanks (where we go in)
    rrect(c, 300, 1990, 330, 250, 8); c.set_source_rgb(0.12, 0.4, 0.55); c.fill()
    for i, (tx, ty, tw, th) in enumerate(((315, 2010, 140, 100), (470, 2010, 145, 100), (315, 2125, 300, 100))):
        c.rectangle(tx, ty, tw, th); c.set_source_rgb(0.3, 0.75, 0.95); c.fill()
        c.rectangle(tx, ty + th - 18, tw, 18); c.set_source_rgb(0.75, 0.65, 0.45); c.fill()
    rrect(c, 300, 1990, 330, 250, 8); c.set_source_rgb(0.08, 0.08, 0.1); c.set_line_width(10); c.stroke()
    rrect(c, 670, 2010, 120, 250, 8); c.set_source_rgb(0.08, 0.3, 0.2); c.fill()          # door
    c.arc(770, 2140, 7, 0, 6.28); c.set_source_rgb(1, 0.85, 0.3); c.fill()
    # street
    c.rectangle(0, 2260, W, HO - 2260); c.set_source_rgb(0.16, 0.16, 0.2); c.fill()
    c.rectangle(0, 2260, W, 30); c.set_source_rgb(0.4, 0.4, 0.45); c.fill()
    for i in range(6):
        c.rectangle(40 + i * 190, 2500, 110, 16); c.set_source_rgb(0.85, 0.8, 0.4); c.fill()
    return surf

OUT_FISH = [(0, 2050, 1, 0.0), (1, 2170, -1, 1.7), (2, 2060, -1, 3.1)]

def outdoor(c, t, bg):
    # camera: tilt down from the sky (fireworks) to the shop, then push in through the window
    k = ease((t - 0.2) / max(0.5, T_IN() - 1.2))
    top = lerp(0, HO - H, k)
    zin = ease((t - (T_IN() - 0.8)) / 0.8)
    sc = lerp(1, 3.2, zin)
    c.save()
    c.translate(W / 2, H / 2); c.scale(sc, sc); c.translate(-lerp(540, 465, zin), -lerp(top + H / 2, 2110, zin))
    c.set_source_surface(bg, 0, 0); c.paint()
    for b in OUT_BURSTS:
        draw_burst(c, t, b)
    # string lights from the shop roof out to the houses
    for (x0, y0, x1, y1) in ((250, 1690, -20, 1560), (830, 1690, 1100, 1560), (-20, 1400, 1100, 1400)):
        for i in range(19):
            u = i / 18; x = lerp(x0, x1, u); y = lerp(y0, y1, u) + 90 * math.sin(math.pi * u)
            on = 0.5 + 0.5 * math.sin(t * 5 + i * 1.7)
            col = [(1, 0.3, 0.3), (0.3, 1, 0.4), (1, 0.85, 0.2), (0.3, 0.6, 1)][i % 4]
            c.arc(x, y, 9, 0, 6.28); c.set_source_rgba(*col, 0.45 + 0.55 * on); c.fill()
    # banner across the street
    c.move_to(-20, 1400); c.curve_to(300, 1480, 780, 1480, 1100, 1400); c.set_source_rgb(0.2, 0.2, 0.2); c.set_line_width(4); c.stroke()
    rrect(c, 230, 1440, 620, 120, 16); c.set_source_rgb(0.75, 0.12, 0.18); c.fill_preserve()
    c.set_source_rgb(1, 0.82, 0.2); c.set_line_width(6); c.stroke()
    c.select_font_face("Anton"); c.set_font_size(76); te = c.text_extents("HAPPY NEW YEAR!")
    c.move_to(540 - te.width / 2 - te.x_bearing, 1500 - te.height / 2 - te.y_bearing); c.set_source_rgb(1, 1, 1); c.show_text("HAPPY NEW YEAR!")
    # parol lanterns on the houses and the shop
    for i, (px, py, col) in enumerate(((110, 1700, (1, 0.3, 0.3)), (980, 1700, (1, 0.85, 0.2)), (540, 1660, (0.3, 0.8, 1)))):
        gl = 0.6 + 0.4 * math.sin(t * 3 + i)
        c.arc(px, py, 75, 0, 6.28); c.set_source_rgba(*col, 0.18 * gl); c.fill()
        star_path(c, px, py, 52, 22); c.set_source_rgb(*col); c.fill_preserve()
        c.set_source_rgba(1, 1, 1, 0.8); c.set_line_width(3); c.stroke()
        for j in (-1, 1):
            c.move_to(px + 14 * j, py + 40); c.line_to(px + 22 * j, py + 110); c.set_source_rgb(*col); c.set_line_width(5); c.stroke()
    # little fish darting in the window tanks (panicking at each bang)
    jolt = math.exp(-since_bang(t) * 5)
    for i, y, d, ph in OUT_FISH:
        x0, x1 = ((330, 440), (485, 600), (330, 600))[i]
        fx = (x0 + x1) / 2 + (x1 - x0) / 2.4 * math.sin(t * 4 + ph) + 10 * jolt * math.sin(t * 30)
        dd = 1 if math.cos(t * 4 + ph) > 0 else -1
        c.save(); c.translate(fx, y - 8 * jolt); c.scale(dd * 0.55, 0.55)
        c.move_to(-20, 0); c.line_to(-40, -14); c.line_to(-40, 14); c.close_path(); c.set_source_rgb(1, 0.5, 0.12); c.fill()
        c.save(); c.scale(1.4, 1); c.arc(0, 0, 18, 0, 6.28); c.restore(); c.fill()
        c.restore()
    c.restore()
    # white flash on the cut inside
    if T_IN() - 0.25 < t:
        c.rectangle(0, 0, W, H); c.set_source_rgba(1, 1, 1, ease((t - (T_IN() - 0.25)) / 0.25)); c.fill()

def _out_bursts():
    rnd = random.Random(21); out = []
    cols = [(1, 0.35, 0.35), (1, 0.85, 0.25), (0.4, 0.85, 1), (0.6, 1, 0.5), (1, 0.5, 0.95), (1, 1, 1)]
    q = S("q1")
    for tb in (q - 2.1, q - 1.95, q - 1.5, q - 1.3, q - 0.8, q - 0.55, q - 0.35, q + 0.4, q + 0.9, q + 1.3):
        out.append(dict(t=tb, x=120 + rnd.random() * 840, y=250 + rnd.random() * 1000, col=rnd.choice(cols), n=40, r=230 + rnd.random() * 130))
    return out
OUT_BURSTS = None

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
    global BURSTS, OUT_BURSTS
    BURSTS = _bursts(); OUT_BURSTS = _out_bursts()
    obg = outdoor_bg()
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
        if t < T_IN():
            outdoor(c, t, obg)
        else:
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
