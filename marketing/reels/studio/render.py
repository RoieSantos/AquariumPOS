import cairo, math, random, subprocess, sys
import numpy as np
NO_TEXT = bool(__import__("os").environ.get("NO_TEXT"))
from PIL import Image, ImageFilter

W, H, FPS = 1080, 1920, 30
DUR = 15.0
OUT = sys.argv[1] if len(sys.argv) > 1 else "test_reel.mp4"
INK = (0.08, 0.08, 0.1)

TITLE = "When a customer asks which fish won't die"
# (speaker, start, end, text)
LINES = [
    ("cust", 0.4, 2.4, "So which fish won't die?"),
    ("own", 2.8, 4.9, "The ones you don't overfeed."),
    ("cust", 5.3, 7.0, "But they look hungry."),
    ("own", 8.3, 10.0, "They are ALWAYS hungry."),
    ("own", 10.2, 11.4, "It's a SCAM."),
    ("cust", 12.2, 13.6, "...so how much food?"),
]

import json, os
SYNC = json.load(open(os.environ["SYNC"])) if os.environ.get("SYNC") else None
TIPS = []
if SYNC and "lines" in SYNC:
    LINES = [(w, a, b, txt) for w, a, b, txt, tip in SYNC["lines"]]
    TIPS = [(a, tip) for w, a, b, txt, tip in SYNC["lines"] if tip]
    DUR = SYNC["dur"]
elif SYNC:
    LINES = [(w, a, e, txt) for (w, a, _, txt), e in zip(LINES, SYNC["ends"])]
TIP_TEXT = {1: "Feed only what they finish in 2 minutes", 2: "Change about 25% of the water weekly",
            3: "Add water conditioner to tap water", 4: "Don't overcrowd the tank"}
T_TIPS = TIPS[0][0] if TIPS else 99
T_END = LINES[-1][1] if TIPS else 99   # owner's final line

def ease(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)

def lerp(a, b, t):
    return a + (b - a) * t

def keyed(t, keys):
    """keys: list of (time, value) - smooth interpolation"""
    if t <= keys[0][0]:
        return keys[0][1]
    for (t0, v0), (t1, v1) in zip(keys, keys[1:]):
        if t0 <= t <= t1:
            return lerp(v0, v1, ease((t - t0) / max(1e-6, t1 - t0)))
    return keys[-1][1]

def talking(who, t):
    for s, a, b, _ in LINES:
        if s == who and a <= t <= b:
            return True
    return False

def rrect(ctx, x, y, w, h, r):
    ctx.new_sub_path()
    ctx.arc(x + w - r, y + r, r, -math.pi / 2, 0)
    ctx.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
    ctx.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
    ctx.arc(x + r, y + r, r, math.pi, 1.5 * math.pi)
    ctx.close_path()

# ---------------- background ----------------
TANKS = []
for row, (y0, y1) in enumerate([(300, 600), (660, 960)]):
    xs = [40, 380, 720]
    for x in xs:
        TANKS.append((x, y0, 320, y1 - y0))

def draw_static_bg():
    s = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    c = cairo.Context(s)
    g = cairo.LinearGradient(0, 0, 0, 1200)
    g.add_color_stop_rgb(0, 0.20, 0.26, 0.30)
    g.add_color_stop_rgb(1, 0.12, 0.16, 0.19)
    c.set_source(g); c.rectangle(0, 0, W, 1200); c.fill()
    # ceiling light glow
    rg = cairo.RadialGradient(540, 120, 20, 540, 120, 700)
    rg.add_color_stop_rgba(0, 1, 0.95, 0.8, 0.35)
    rg.add_color_stop_rgba(1, 1, 0.95, 0.8, 0)
    c.set_source(rg); c.paint()
    # rack
    c.set_source_rgb(0.07, 0.07, 0.08)
    c.rectangle(25, 270, 1030, 715); c.fill()
    for (x, y, w, h) in TANKS:
        g = cairo.LinearGradient(0, y, 0, y + h)
        g.add_color_stop_rgb(0, 0.45, 0.85, 0.95)
        g.add_color_stop_rgb(0.25, 0.12, 0.55, 0.75)
        g.add_color_stop_rgb(1, 0.04, 0.22, 0.38)
        c.set_source(g); c.rectangle(x, y, w, h); c.fill()
        # gravel
        c.set_source_rgb(0.55, 0.47, 0.36)
        c.move_to(x, y + h)
        for i in range(0, 21):
            c.line_to(x + w * i / 20, y + h - 30 - 8 * math.sin(i * 1.7 + x))
        c.line_to(x + w, y + h); c.close_path(); c.fill()
        # plants
        rnd = random.Random(x * 7 + y)
        for k in range(5):
            px = x + 20 + rnd.random() * (w - 40)
            ph = 80 + rnd.random() * 140
            c.set_source_rgb(0.15 + rnd.random() * 0.15, 0.5 + rnd.random() * 0.25, 0.2)
            c.set_line_width(9 + rnd.random() * 6); c.set_line_cap(cairo.LINE_CAP_ROUND)
            c.move_to(px, y + h - 20)
            c.curve_to(px - 25, y + h - ph * 0.4, px + 25, y + h - ph * 0.7, px - 5, y + h - ph)
            c.stroke()
        # light bar
        c.set_source_rgba(1, 1, 1, 0.9); c.rectangle(x, y, w, 10); c.fill()
        c.set_source_rgba(1, 1, 1, 0.08); c.rectangle(x, y, w, h * 0.5); c.fill()
    # floor
    g = cairo.LinearGradient(0, 1200, 0, H)
    g.add_color_stop_rgb(0, 0.22, 0.19, 0.17)
    g.add_color_stop_rgb(1, 0.10, 0.09, 0.08)
    c.set_source(g); c.rectangle(0, 1200, W, H - 1200); c.fill()
    c.set_source_rgba(0, 0, 0, 0.35); c.rectangle(0, 1195, W, 10); c.fill()
    # blur for depth (like the photo-background look)
    arr = np.ndarray((H, W, 4), np.uint8, s.get_data()).copy()
    img = Image.fromarray(arr, "RGBA").filter(ImageFilter.GaussianBlur(5))
    out = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    np.ndarray((H, W, 4), np.uint8, out.get_data())[:] = np.asarray(img)
    out.mark_dirty()
    return out

FISH = []
rnd = random.Random(3)
colors = [(1, 0.55, 0.1), (1, 0.85, 0.2), (0.95, 0.3, 0.35), (0.4, 0.9, 1), (1, 1, 1)]
for ti, (x, y, w, h) in enumerate(TANKS):
    for k in range(4):
        FISH.append(dict(tank=ti, yy=y + 50 + rnd.random() * (h - 120), sp=0.3 + rnd.random() * 0.5,
                         ph=rnd.random() * 6.28, col=rnd.choice(colors), sz=12 + rnd.random() * 10))

def draw_fish(c, t):
    for f in FISH:
        x, y, w, h = TANKS[f["tank"]]
        u = math.sin(f["sp"] * t + f["ph"])
        d = math.cos(f["sp"] * t + f["ph"])
        fx = x + 30 + (w - 60) * (0.5 + 0.5 * u)
        fy = f["yy"] + 8 * math.sin(t * 2 + f["ph"])
        s = f["sz"]; dirn = 1 if d > 0 else -1
        c.save(); c.rectangle(x, y, w, h); c.clip()
        c.translate(fx, fy); c.scale(dirn, 1)
        c.set_source_rgba(*f["col"], 0.85)
        c.save(); c.scale(1, 0.55); c.arc(0, 0, s, 0, 2 * math.pi); c.restore(); c.fill()
        wag = 0.3 * math.sin(t * 12 + f["ph"])
        c.move_to(-s * 0.8, 0); c.line_to(-s * 1.6, -s * (0.5 + wag)); c.line_to(-s * 1.6, s * (0.5 - wag))
        c.close_path(); c.fill()
        c.restore()

# ---------------- characters ----------------
def draw_body(c, cx, cy, r, shirt, apron=False):
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    c.set_source_rgb(*INK); c.set_line_width(12)
    c.move_to(cx, cy + r - 10); c.line_to(cx, cy + r + 60); c.stroke()
    # shirt / torso
    c.set_source_rgb(*shirt)
    c.move_to(cx - r * 0.42, cy + r + 50); c.line_to(cx + r * 0.42, cy + r + 50)
    c.line_to(cx + r * 0.5, cy + r + 400); c.line_to(cx - r * 0.5, cy + r + 400); c.close_path()
    c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(6); c.stroke()
    if apron:
        c.set_source_rgb(*APRON_COL)
        c.rectangle(cx - r * 0.32, cy + r + 90, r * 0.64, 320); c.fill_preserve()
        c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
        c.set_line_width(5); c.move_to(cx - r * 0.32, cy + r + 92); c.line_to(cx - r * 0.18, cy + r + 50); c.stroke()
        c.move_to(cx + r * 0.32, cy + r + 92); c.line_to(cx + r * 0.18, cy + r + 50); c.stroke()

# ---- customer look (the lady). CUST_LOOK env picks one; "curly" is the original.
CUST_LOOKS = {
    "curly": dict(skin=(0.55, 0.36, 0.25), hair=(0.25, 0.15, 0.1), style="curly"),
    "A": dict(skin=(0.99, 0.86, 0.77), hair=(0.93, 0.78, 0.45), style="long", fringe="side", lips=(0.8, 0.1, 0.18), earring="pearl", lashes=True, blush=True),
    "B": dict(skin=(0.98, 0.85, 0.76), hair=(0.33, 0.2, 0.12), style="long", fringe="middle", lips=(0.85, 0.42, 0.48), earring="hoop", lashes=True, blush=True),
    "C": dict(skin=(0.99, 0.88, 0.8), hair=(0.1, 0.09, 0.1), style="bob", fringe="blunt", lips=(0.6, 0.08, 0.2), earring="stud", lashes=True, blush=True),
    "D": dict(skin=(0.98, 0.84, 0.74), hair=(0.52, 0.24, 0.12), style="long", fringe="tuck", lips=(0.78, 0.25, 0.25), earring="drop", lashes=True, blush=True),
}
CUST_LOOK = CUST_LOOKS[__import__("os").environ.get("CUST_LOOK", "D")]   # D chosen by Roie 2026-12-09

def _hair_back(c, cx, cy, r, L):
    c.set_source_rgb(*L["hair"])
    if L["style"] == "curly":
        for a in range(-170, 11, 18):
            ang = math.radians(a)
            c.arc(cx + math.cos(ang) * r * 0.92, cy + math.sin(ang) * r * 0.92, r * 0.28, 0, 2 * math.pi); c.fill()
        return
    if L["style"] == "long":   # long straight hair falling past the shoulders, soft tapered ends
        bot = cy + r * 1.5; w = r * 1.1
        c.move_to(cx, cy - r * 1.12)
        c.curve_to(cx + r * 0.75, cy - r * 1.12, cx + w, cy - r * 0.7, cx + w, cy - r * 0.1)
        c.curve_to(cx + w * 1.02, cy + r * 0.6, cx + w * 0.98, bot - r * 0.3, cx + w * 0.88, bot)
        c.curve_to(cx + w * 0.75, bot + r * 0.06, cx + w * 0.62, bot - r * 0.02, cx + w * 0.55, bot - r * 0.12)
        c.line_to(cx - w * 0.55, bot - r * 0.12)
        c.curve_to(cx - w * 0.62, bot - r * 0.02, cx - w * 0.75, bot + r * 0.06, cx - w * 0.88, bot)
        c.curve_to(cx - w * 0.98, bot - r * 0.3, cx - w * 1.02, cy + r * 0.6, cx - w, cy - r * 0.1)
        c.curve_to(cx - w, cy - r * 0.7, cx - r * 0.75, cy - r * 1.12, cx, cy - r * 1.12)
    else:                      # sleek bob, chin length, slightly curved under
        bot = cy + r * 0.72; w = r * 1.14
        c.move_to(cx, cy - r * 1.14)
        c.curve_to(cx + r * 0.8, cy - r * 1.14, cx + w, cy - r * 0.7, cx + w, cy - r * 0.1)
        c.curve_to(cx + w * 1.02, cy + r * 0.4, cx + w, bot, cx + w * 0.82, bot + r * 0.04)
        c.line_to(cx - w * 0.82, bot + r * 0.04)
        c.curve_to(cx - w, bot, cx - w * 1.02, cy + r * 0.4, cx - w, cy - r * 0.1)
        c.curve_to(cx - w, cy - r * 0.7, cx - r * 0.8, cy - r * 1.14, cx, cy - r * 1.14)
    c.close_path()
    c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(6); c.stroke()
    c.set_source_rgba(1, 1, 1, 0.2); c.set_line_width(r * 0.06)   # shine
    c.move_to(cx - r * 0.85, cy - r * 0.55); c.curve_to(cx - r * 1.0, cy - r * 0.1, cx - r * 1.0, cy + r * 0.5, cx - r * 0.92, cy + r * 0.9); c.stroke()

HAIRLINES = {   # front hair: hairline curve from left temple to right temple (unit circle coords), then around the top
    "side":   [(-1.0, 0.1), (-0.65, -0.3), (-0.15, -0.72), (0.3, -0.62), (0.6, -0.8), (0.9, -0.65), (1.0, -0.35)],
    "middle": [(-1.0, 0.15), (-0.75, -0.35), (-0.25, -0.62), (0.0, -0.9), (0.25, -0.62), (0.75, -0.35), (1.0, 0.15)],
    "blunt":  [(-1.0, 0.2), (-0.95, -0.35), (-0.85, -0.55), (0.0, -0.55), (0.85, -0.55), (0.95, -0.35), (1.0, 0.2)],
    "tuck":   [(-1.0, 0.25), (-0.8, -0.25), (-0.45, -0.7), (-0.2, -0.85), (0.3, -0.75), (0.75, -0.75), (0.95, -0.55)],
}

def _hair_front(c, cx, cy, r, L):
    if L["style"] == "curly" or not L.get("fringe"): return
    P = [(cx + x * r, cy + y * r) for x, y in HAIRLINES[L["fringe"]]]
    c.move_to(*P[0])
    c.curve_to(*P[1], *P[2], *P[3]); c.curve_to(*P[4], *P[5], *P[6])
    a1 = math.atan2(P[6][1] - cy, P[6][0] - cx); a0 = math.atan2(P[0][1] - cy, P[0][0] - cx)
    if a0 > a1: a0 -= 2 * math.pi
    c.arc_negative(cx, cy, r * 1.03, a1, a0); c.close_path()
    c.set_source_rgb(*L["hair"]); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
    # a couple of strand lines
    c.set_source_rgba(0, 0, 0, 0.25); c.set_line_width(3)
    mx, my = P[3]
    for k in (-0.3, 0.3):
        c.move_to(mx + k * r * 0.4, my - r * 0.05); c.curve_to(mx + k * r * 0.5, cy - r * 0.95, mx + k * r * 0.2, cy - r * 1.0, mx + k * r * 0.1, cy - r * 1.0); c.stroke()

def _earrings(c, cx, cy, r, L):
    e = L.get("earring")
    if not e: return
    for sd in (-1, 1):
        x, y = cx + sd * r * 0.99, cy + r * 0.28
        if e == "pearl":
            c.set_source_rgb(0.98, 0.97, 0.93); c.arc(x, y + r * 0.08, r * 0.075, 0, 6.28); c.fill_preserve()
            c.set_source_rgb(*INK); c.set_line_width(3); c.stroke()
        elif e == "hoop":
            c.set_source_rgb(0.9, 0.72, 0.2); c.set_line_width(r * 0.04); c.arc(x, y + r * 0.14, r * 0.12, 0, 6.28); c.stroke()
        elif e == "stud":
            c.set_source_rgb(0.95, 0.95, 1); c.arc(x, y, r * 0.05, 0, 6.28); c.fill()
        elif e == "drop":
            c.set_source_rgb(0.9, 0.72, 0.2); c.set_line_width(3); c.move_to(x, y); c.line_to(x, y + r * 0.12); c.stroke()
            c.set_source_rgb(0.15, 0.55, 0.45); c.save(); c.translate(x, y + r * 0.2); c.scale(1, 1.4); c.arc(0, 0, r * 0.055, 0, 6.28); c.restore(); c.fill()


def draw_head(c, cx, cy, r, skin, p, kind):
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    LK = CUST_LOOK if kind == "cust" else None
    if LK:
        skin = LK["skin"]; _hair_back(c, cx, cy, r, LK)
    # head
    c.arc(cx, cy, r, 0, 2 * math.pi)
    c.set_source_rgb(*skin); c.fill_preserve()
    c.set_source_rgb(*INK); c.set_line_width(7); c.stroke()
    if LK:
        if LK.get("blush"):
            for sd in (-1, 1):
                c.save(); c.translate(cx + sd * r * 0.55, cy + r * 0.38); c.scale(r * 0.16, r * 0.09); c.arc(0, 0, 1, 0, 6.28); c.restore()
                c.set_source_rgba(0.95, 0.45, 0.5, 0.35); c.fill()
        _hair_front(c, cx, cy, r, LK); _earrings(c, cx, cy, r, LK)
    look = p.get("look", 0); lid = p.get("lid", 0); brow = p.get("brow", 0)
    raise_ = p.get("raise", 0); pup = p.get("pupil", 1.0); twitch = p.get("twitch", 0)
    for side in (-1, 1):
        ex, ey = cx + side * r * 0.33, cy - r * 0.05
        rx, ry = r * 0.25, r * 0.31
        c.save(); c.translate(ex, ey); c.scale(rx, ry); c.arc(0, 0, 1, 0, 2 * math.pi); c.restore()
        c.set_source_rgb(1, 1, 1); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
        if LK and LK.get("lashes"):
            c.set_line_width(4)
            for k in range(3):
                ang = math.radians(-100 + side * (25 + k * 22))
                x0, y0 = ex + rx * math.cos(ang) * 1.0, ey + ry * math.sin(ang) * 1.0
                c.move_to(x0, y0); c.line_to(x0 + side * r * 0.05 + math.cos(ang) * r * 0.06, y0 + math.sin(ang) * r * 0.07); c.stroke()
        pr = r * 0.1 * pup
        jx = twitch * math.sin(p.get("t", 0) * 90) * 3
        c.arc(ex + look * rx * 0.55 + jx, ey + ry * (0.15 + 0.5 * p.get('look_y', 0)), pr, 0, 2 * math.pi)
        c.set_source_rgb(*INK); c.fill()
        c.arc(ex + look * rx * 0.55 + jx - pr * 0.35, ey + ry * (0.15 + 0.5 * p.get('look_y', 0)) - pr * 0.35, pr * 0.28, 0, 2 * math.pi)
        c.set_source_rgb(1, 1, 1); c.fill()
        # eyelid
        L = min(1.0, lid + (twitch * 0.12 * (1 + math.sin(p.get("t", 0) * 40)) if side == 1 else 0))
        if L > 0.01:
            c.save(); c.translate(ex, ey); c.scale(rx, ry); c.arc(0, 0, 1, 0, 2 * math.pi); c.restore()
            c.save(); c.clip()
            c.set_source_rgb(*skin); c.rectangle(ex - rx - 2, ey - ry - 2, 2 * rx + 4, 2 * ry * L + 2); c.fill()
            c.set_source_rgb(*INK); c.set_line_width(5)
            c.move_to(ex - rx, ey - ry + 2 * ry * L); c.line_to(ex + rx, ey - ry + 2 * ry * L); c.stroke()
            c.restore()
            c.save(); c.translate(ex, ey); c.scale(rx, ry); c.arc(0, 0, 1, 0, 2 * math.pi); c.restore()
            c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
        # brow
        by = ey - ry - r * 0.1 - raise_ * r * 0.12 - side * p.get('tilt', 0) * r * 0.16
        inner_x, outer_x = ex - side * rx, ex + side * rx
        c.set_line_width(r * 0.085); c.set_source_rgb(*INK)
        c.move_to(outer_x, by - brow * r * 0.05)
        c.line_to(inner_x, by + brow * r * 0.13 - (twitch * 4 * math.sin(p.get("t", 0) * 70) if side == 1 else 0))
        c.stroke()
    # mouth
    m = p.get("mouth", 0); smile = p.get("smile", 0)
    mx, my = cx + look * r * 0.06, cy + r * 0.52
    if p.get("squiggle") and m < 0.08:
        c.set_line_width(6); c.set_source_rgb(*INK); c.move_to(mx - r * 0.2, my)
        for i in range(1, 9):
            c.line_to(mx - r * 0.2 + i * r * 0.05, my + (r * 0.04 if i % 2 else -r * 0.04))
        c.stroke()
    elif m < 0.08:
        c.set_line_width(9 if (LK and LK.get("lips")) else 6); c.set_source_rgb(*(LK["lips"] if (LK and LK.get("lips")) else INK))
        c.move_to(mx - r * 0.18, my); c.curve_to(mx - r * 0.06, my + smile * r * 0.12, mx + r * 0.06, my + smile * r * 0.12, mx + r * 0.18, my)
        c.stroke()
    else:
        w = r * (0.2 + 0.12 * m); h = r * 0.3 * m
        c.save(); c.translate(mx, my); c.scale(w, max(1, h)); c.arc(0, 0, 1, 0, 2 * math.pi); c.restore()
        c.set_source_rgb(0.35, 0.05, 0.07); c.fill_preserve()
        c.save(); c.clip()
        c.set_source_rgb(0.9, 0.4, 0.45); c.arc(mx, my + h * 0.9, w * 0.6, 0, 2 * math.pi); c.fill()
        c.restore()
        c.save(); c.translate(mx, my); c.scale(w, max(1, h)); c.arc(0, 0, 1, 0, 2 * math.pi); c.restore()
        c.set_source_rgb(*(LK["lips"] if (LK and LK.get("lips")) else INK)); c.set_line_width(8 if (LK and LK.get("lips")) else 5); c.stroke()
    if kind == "own":  # shop cap
        c.set_source_rgb(*CAP_COL)
        c.arc(cx, cy - r * 0.35, r * 0.82, math.pi * 1.08, math.pi * 1.92)
        c.close_path(); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(6); c.stroke()
        c.set_source_rgb(*BRIM_COL)
        c.move_to(cx - r * 0.05, cy - r * 0.62); c.curve_to(cx + r * 0.5, cy - r * 0.78, cx + r * 1.1, cy - r * 0.7, cx + r * 1.15, cy - r * 0.6)
        c.line_to(cx + r * 0.6, cy - r * 0.55); c.close_path(); c.fill_preserve()
        c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
        if LOGO is not None:
            lw = r * 0.5
            c.save(); c.translate(cx - r * 0.12, cy - r * 0.8)
            sc = lw / LOGO.get_width(); c.scale(sc, sc)
            c.set_source_surface(LOGO, -LOGO.get_width() / 2, -LOGO.get_height() / 2); c.paint()
            c.restore()
        else:
            c.set_source_rgb(1, 0.6, 0.1)
            c.save(); c.translate(cx - r * 0.1, cy - r * 0.85); c.scale(1, 0.55); c.arc(0, 0, r * 0.1, 0, 6.28); c.restore(); c.fill()
            c.move_to(cx - r * 0.18, cy - r * 0.85); c.line_to(cx - r * 0.28, cy - r * 0.92); c.line_to(cx - r * 0.28, cy - r * 0.78); c.close_path(); c.fill()

LOGO = None
CAP_COL = (0.13, 0.13, 0.14); BRIM_COL = (0.06, 0.06, 0.07); APRON_COL = (0.12, 0.12, 0.13)
ZO = 11.6
FLOOR_Y = 1680
def load_logo(path):
    global LOGO
    from PIL import Image as _I
    im = _I.open(path).convert("RGBA")
    a = np.asarray(im).astype(np.float32)
    rgb = a[..., :3] * (a[..., 3:4] / 255.0)       # premultiply for cairo
    bgra = np.dstack([rgb[..., 2], rgb[..., 1], rgb[..., 0], a[..., 3]]).astype(np.uint8)
    h, w = bgra.shape[:2]
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, w, h)
    stride = surf.get_stride()
    buf = np.ndarray((h, stride // 4, 4), np.uint8, surf.get_data())
    buf[:, :w] = bgra; surf.mark_dirty()
    LOGO = surf

def blink(t, seed):
    period = 3.1 + seed
    ph = (t + seed * 1.7) % period
    return 1.0 if ph < 0.12 else 0.0

def mouth_amt(who, t):
    if not talking(who, t):
        return 0.0
    if SYNC:
        e = SYNC["env"][who]; i = min(len(e) - 1, int(t * FPS))
        return min(1.0, e[i] * 1.1)
    return 0.25 + 0.75 * abs(math.sin(t * 17 + (1 if who == "own" else 0))) * (0.7 + 0.3 * math.sin(t * 5.3))

def draw_counter(c, t):
    c.set_source_rgb(0.62, 0.42, 0.25)
    c.rectangle(-200, 1330, W + 400, 55); c.fill()
    c.set_source_rgb(0.4, 0.25, 0.14)
    c.rectangle(-200, 1385, W + 400, H); c.fill()
    c.set_source_rgba(0, 0, 0, 0.25); c.set_line_width(4)
    for x in range(-200, W + 200, 160):
        c.move_to(x, 1395); c.line_to(x, H); c.stroke()

def draw_hands(c, t, own_head_drop):
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    # owner arms resting on counter
    c.set_source_rgb(*INK); c.set_line_width(12)
    point = keyed(t, [(T_TIPS - 0.4, 0.0), (T_TIPS, 1.0), (T_END - 2.6, 1.0), (T_END - 2.2, 0.0)]) if TIPS else 0
    arms = [(230, 170, 1345)]
    arms.append((370, lerp(430, 470, point), lerp(1345, 1130 + 10 * math.sin(t * 4), point)))
    for sx, hx, hy in arms:
        if hy < 1300:
            c.set_source_rgb(*INK); c.set_line_width(12)
            c.move_to(sx, 1250); c.line_to(hx, hy); c.stroke()
            c.set_line_width(11); c.move_to(hx, hy); c.line_to(hx + 8, hy - 55); c.stroke()
            c.arc(hx, hy, 22, 0, 6.28); c.set_source_rgb(0.91, 0.7, 0.54); c.fill_preserve()
            c.set_source_rgb(*INK); c.set_line_width(5); c.stroke(); c.set_line_width(12)
            continue
        c.set_source_rgb(*INK); c.set_line_width(12)
        c.move_to(sx, 1250); c.line_to(hx, hy); c.stroke()
        c.arc(hx, hy, 20, 0, 6.28); c.set_source_rgb(0.91, 0.7, 0.54); c.fill_preserve()
        c.set_source_rgb(*INK); c.set_line_width(5); c.stroke(); c.set_line_width(12)
    # customer arm holding fish bag
    bob = 8 * math.sin(t * 2.2)
    hx, hy = 600, 1080 + bob
    c.set_source_rgb(*INK); c.set_line_width(12)
    c.move_to(720, 1250); c.line_to(660, 1200); c.line_to(hx, hy); c.stroke()
    # bag
    c.save()
    c.move_to(hx, hy + 10)
    c.curve_to(hx - 90, hy + 60, hx - 100, hy + 220, hx, hy + 230)
    c.curve_to(hx + 100, hy + 220, hx + 90, hy + 60, hx, hy + 10)
    c.set_source_rgba(0.7, 0.9, 1, 0.45); c.fill_preserve()
    c.set_source_rgba(1, 1, 1, 0.9); c.set_line_width(4); c.stroke()
    fx = hx + 25 * math.sin(t * 1.5); fy = hy + 150
    c.set_source_rgb(1, 0.55, 0.1)
    c.save(); c.translate(fx, fy); c.scale(1, 0.6); c.arc(0, 0, 22, 0, 6.28); c.restore(); c.fill()
    c.move_to(fx - 18, fy); c.line_to(fx - 40, fy - 15); c.line_to(fx - 40, fy + 15); c.close_path(); c.fill()
    c.restore()
    c.arc(hx, hy, 20, 0, 6.28); c.set_source_rgb(0.55, 0.36, 0.25); c.fill_preserve()
    c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()

# ---------------- UI ----------------
def draw_title(c):
    if NO_TEXT: return   # cover frames: no captions/cards
    c.select_font_face("Anton"); fs = 66
    c.set_font_size(fs); te = c.text_extents(TITLE)
    while te.width > 940:
        fs -= 2; c.set_font_size(fs); te = c.text_extents(TITLE)
    bw = te.width + 60; bh = fs + 50
    rrect(c, 540 - bw / 2, 190, bw, bh, 16); c.set_source_rgba(0, 0, 0, 0.9); c.fill()
    c.move_to(540 - te.width / 2 - te.x_bearing, 190 + bh / 2 - te.height / 2 - te.y_bearing)
    c.set_source_rgb(1, 1, 1); c.show_text(TITLE)

WORDS = []
for s, a, b, txt in LINES:
    ws = txt.split()
    weights = [len(w) + 2 for w in ws]
    tot = sum(weights); acc = a
    for w, k in zip(ws, weights):
        d = (b - a) * k / tot
        WORDS.append((acc, acc + d, w, a, b)); acc += d

def draw_tip(c, t):
    if NO_TEXT: return   # cover frames: no captions/cards
    cur = None
    for a, n in TIPS:
        if t >= a - 0.15:
            cur = (a, n)
    if cur is None or t > T_END - 3.0:
        return
    a, n = cur
    k = ease((t - a + 0.15) / 0.25)
    out = ease((t - (T_END - 3.3)) / 0.3)
    c.save(); c.translate(540 + 1100 * (1 - k) - 1100 * out, 0)
    txt = TIP_TEXT[n]
    c.select_font_face("Archivo Black"); fs = 58; c.set_font_size(fs)
    words = txt.split(); l1 = []
    while words and c.text_extents(" ".join(l1 + [words[0]])).width < 700:
        l1.append(words.pop(0))
    rows = [" ".join(l1), " ".join(words)]
    while max(c.text_extents(r).width for r in rows) > 740:
        fs -= 2; c.set_font_size(fs)
    bw = 960; bx = -bw / 2; by = 320; bh = 250
    rrect(c, bx, by, bw, bh, 30); c.set_source_rgba(1, 1, 1, 0.97); c.fill_preserve()
    c.set_source_rgb(0.12, 0.55, 0.35); c.set_line_width(9); c.stroke()
    c.arc(bx + 95, by + bh / 2, 62, 0, 6.28); c.set_source_rgb(0.12, 0.55, 0.35); c.fill()
    c.select_font_face("Anton"); c.set_font_size(92); te2 = c.text_extents(str(n))
    c.move_to(bx + 95 - te2.width / 2 - te2.x_bearing, by + bh / 2 - te2.height / 2 - te2.y_bearing)
    c.set_source_rgb(1, 1, 1); c.show_text(str(n))
    c.select_font_face("Anton"); c.set_font_size(40)
    c.move_to(bx + 185, by + 62); c.set_source_rgb(0.12, 0.55, 0.35); c.show_text("FISHKEEPING TIP #" + str(n))
    c.select_font_face("Archivo Black"); c.set_font_size(fs); c.set_source_rgb(0.08, 0.08, 0.1)
    for i, r in enumerate(rows):
        c.move_to(bx + 185, by + 135 + i * 72); c.show_text(r)
    c.restore()

CAPTION_Y = 1330   # a reel can set R.CAPTION_Y to a number or a function of t

def draw_caption(c, t):
    if NO_TEXT: return   # cover frames: no captions/cards
    cur = None
    for i, (a, b, w, la, lb) in enumerate(WORDS):
        if a <= t < b or (lb <= t < lb + 0.35 and b == lb):
            cur = i
    if cur is None:
        return
    a, b, w, la, lb = WORDS[cur]
    pop = 1.0 + 0.3 * (1 - ease((t - a) / 0.12))
    c.select_font_face("Anton"); fs = 150 if len(w) <= 7 else 120
    c.set_font_size(fs)
    txt = w.upper()
    te = c.text_extents(txt)
    while te.width > 960:
        fs -= 6; c.set_font_size(fs); te = c.text_extents(txt)
    c.save(); c.translate(540, CAPTION_Y(t) if callable(CAPTION_Y) else CAPTION_Y); c.scale(pop, pop)
    c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing)
    c.text_path(txt)
    c.set_source_rgb(0, 0, 0); c.set_line_width(22); c.set_line_join(cairo.LINE_JOIN_ROUND); c.stroke_preserve()
    caps = any(ch.isupper() for ch in w[1:])
    c.set_source_rgb(1, 0.87, 0.15) if caps else c.set_source_rgb(1, 1, 1)
    c.fill()
    # underline bar like the reference
    c.set_source_rgb(0.2, 0.85, 0.4)
    rrect(c, -te.width / 2, te.height / 2 + 18, te.width, 14, 7); c.fill()
    c.restore()

# ---------------- timeline ----------------
OWN_SKIN = (0.91, 0.70, 0.54)
CUST_SKIN = CUST_LOOK["skin"]

def own_params(t):
    if t > 14.3 and TIPS:
        tw = 1.0 if t > T_END + 1.2 else 0.0
        return dict(t=t, look=keyed(t, [(14.3, 0.0), (15.6, 0.5)]),
                    brow=keyed(t, [(14.3, 0.3), (T_TIPS, 0.1), (T_END - 0.6, 0.1), (T_END - 0.2, 0.6), (T_END + 0.4, -0.2)]),
                    lid=keyed(t, [(14.3, 0.6), (T_TIPS, 0.25), (T_END - 0.6, 0.25), (T_END - 0.2, 0.0)]),
                    raise_=0, pupil=keyed(t, [(T_END - 0.3, 1.0), (T_END, 1.3)]), twitch=tw,
                    mouth=mouth_amt("own", t),
                    smile=keyed(t, [(14.3, -0.4), (T_TIPS, 0.2), (T_END - 0.3, 0.2), (T_END + 0.2, 1.0)]))
    return dict(
        t=t,
        look=keyed(t, [(0, 0.6), (12, 0.6), (12.6, 0.0)]) if not (8.1 < t < 11.7) else 0.0,
        brow=keyed(t, [(0, 0.0), (5.3, 0.0), (6.3, 0.6), (8.0, 0.9), (11.5, 1.0), (12.0, 0.2)]),
        lid=keyed(t, [(0, 0.0), (5.6, 0.0), (6.6, 0.45), (8.0, 0.5), (8.2, 0.0), (11.6, 0.0), (12.2, 0.55), (13.6, 0.7)]),
        raise_=0, pupil=keyed(t, [(0, 1.0), (8.0, 1.0), (8.2, 0.6), (11.6, 0.6), (11.8, 1.0)]),
        twitch=1.0 if 7.0 < t < 8.0 else 0.0,
        mouth=mouth_amt("own", t) * (1.4 if 8.2 < t < 11.5 else 1.0),
        smile=keyed(t, [(0, 0.4), (5.3, 0.4), (6.0, -0.5)]),
    )

def cust_params(t):
    if t > 14.3 and TIPS:
        return dict(t=t, look=keyed(t, [(14.3, 0.0), (15.0, -0.6)]), brow=-0.4, raise_=0.6, lid=0.0,
                    pupil=keyed(t, [(T_END - 2, 1.15), (T_END - 1.5, 1.35)]), mouth=mouth_amt("cust", t), smile=0.9)
    return dict(
        t=t, look=keyed(t, [(0, -0.6), (3.0, -0.6), (3.6, 0.3), (4.6, -0.6)]),
        brow=-0.4, raise_=keyed(t, [(0, 0.6), (8.0, 0.6), (8.3, 1.2), (11.5, 1.2), (12.0, 0.6)]),
        lid=0.0, pupil=keyed(t, [(0, 1.15), (8.2, 1.15), (8.4, 0.8), (11.6, 0.8), (11.8, 1.15)]),
        mouth=mouth_amt("cust", t), smile=0.6,
    )

def camera(t):
    z = keyed(t, [(0, 0.0), (8.0, 0.0), (8.25, 1.0), (ZO, 1.0), (ZO + 0.25, 0.0)])
    push = keyed(t, [(15.3, 0.0), (16.3, 1.0), (T_END - 2.6, 1.0), (T_END - 2.0, 0.0)]) if TIPS else 0
    z2 = keyed(t, [(T_END - 0.1, 0.0), (T_END + 0.15, 1.0)]) if TIPS else 0
    s = lerp(1.2, 2.4, z) + 0.15 * push + 0.9 * z2
    cx = lerp(540, 300, z) - 90 * push - 220 * z2; cy = lerp(1010, 1010, z)
    if TIPS and T_END - 0.1 < t < T_END + 0.4:
        k = (T_END + 0.4 - t) / 0.5 * 8
        cx += k * math.sin(t * 97); cy += k * math.cos(t * 83)
    if 8.0 < t < 8.6:
        k = (8.6 - t) / 0.6 * 14
        cx += k * math.sin(t * 97); cy += k * math.cos(t * 83)
    s *= 1.0 + 0.015 * math.sin(t * 0.6)  # slow breathing zoom
    return s, cx, cy


# ================= scene 2: fish room =================
_follow = [b for w, a, b, txt in LINES if "Follow me" in txt]
T_SWAP = (_follow[0] + 0.5) if _follow else 999
WIPE = 0.9
TANKS2 = [(x, y, 150, 140) for y in (250, 420) for x in (100, 270, 440, 610, 780)]
BIG = (90, 620, 900, 440)

def draw_static_bg2():
    sf_ = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    c = cairo.Context(sf_)
    g = cairo.LinearGradient(0, 0, 0, 1250)
    g.add_color_stop_rgb(0, 0.05, 0.08, 0.15); g.add_color_stop_rgb(1, 0.03, 0.05, 0.10)
    c.set_source(g); c.rectangle(0, 0, W, 1250); c.fill()
    # rack of small tanks
    c.set_source_rgb(0.02, 0.02, 0.03); c.rectangle(80, 230, 870, 350); c.fill()
    for (x, y, w, h) in TANKS2:
        g = cairo.LinearGradient(0, y, 0, y + h)
        g.add_color_stop_rgb(0, 0.3, 0.75, 0.95); g.add_color_stop_rgb(1, 0.03, 0.2, 0.4)
        c.set_source(g); c.rectangle(x, y, w, h); c.fill()
        c.set_source_rgba(1, 1, 1, 0.8); c.rectangle(x, y, w, 5); c.fill()
    # big display tank with glow
    x, y, w, h = BIG
    glow = cairo.RadialGradient(540, 840, 100, 540, 840, 750)
    glow.add_color_stop_rgba(0, 0.2, 0.6, 1, 0.35); glow.add_color_stop_rgba(1, 0.2, 0.6, 1, 0)
    c.set_source(glow); c.paint()
    c.set_source_rgb(0.02, 0.02, 0.03); c.rectangle(x - 14, y - 14, w + 28, h + 28); c.fill()
    g = cairo.LinearGradient(0, y, 0, y + h)
    g.add_color_stop_rgb(0, 0.5, 0.9, 0.95); g.add_color_stop_rgb(0.3, 0.1, 0.6, 0.7); g.add_color_stop_rgb(1, 0.02, 0.25, 0.3)
    c.set_source(g); c.rectangle(x, y, w, h); c.fill()
    rnd = random.Random(11)
    # rocks
    for k in range(5):
        rx = x + 80 + k * 190 + rnd.random() * 40
        c.set_source_rgb(0.35 + rnd.random() * 0.1, 0.33, 0.3)
        c.save(); c.translate(rx, y + h - 40); c.scale(1, 0.6); c.arc(0, 0, 50 + rnd.random() * 40, math.pi, 2 * math.pi); c.restore(); c.fill()
    # plants
    for k in range(18):
        px = x + 20 + rnd.random() * (w - 40); ph = 120 + rnd.random() * 260
        c.set_source_rgb(0.1 + rnd.random() * 0.2, 0.55 + rnd.random() * 0.3, 0.25)
        c.set_line_width(10 + rnd.random() * 8); c.set_line_cap(cairo.LINE_CAP_ROUND)
        c.move_to(px, y + h - 20)
        c.curve_to(px - 30, y + h - ph * 0.4, px + 30, y + h - ph * 0.7, px - 8, y + h - ph); c.stroke()
    c.set_source_rgb(0.6, 0.52, 0.4); c.rectangle(x, y + h - 30, w, 30); c.fill()
    c.set_source_rgba(1, 1, 1, 0.9); c.rectangle(x, y, w, 10); c.fill()
    # stand + floor
    c.set_source_rgb(0.08, 0.08, 0.1); c.rectangle(x - 14, y + h + 14, w + 28, 160); c.fill()
    g = cairo.LinearGradient(0, 1250, 0, H)
    g.add_color_stop_rgb(0, 0.42, 0.47, 0.55); g.add_color_stop_rgb(1, 0.26, 0.29, 0.35)
    c.set_source(g); c.rectangle(0, 1240, W, H); c.fill()
    c.set_source_rgba(1, 1, 1, 0.12)
    for i in range(8):
        c.rectangle(0, 1300 + i * 80, W, 3); c.fill()
    arr = np.ndarray((H, W, 4), np.uint8, sf_.get_data()).copy()
    img = Image.fromarray(arr, "RGBA").filter(ImageFilter.GaussianBlur(4))
    out = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    np.ndarray((H, W, 4), np.uint8, out.get_data())[:] = np.asarray(img); out.mark_dirty()
    return out

FISH2 = []
_r = random.Random(5)
_cols = [(1, 0.5, 0.1), (1, 0.85, 0.2), (0.3, 0.8, 1), (0.95, 0.3, 0.4), (1, 1, 1), (0.6, 0.4, 1)]
for k in range(14):
    FISH2.append(dict(tank=-1, yy=BIG[1] + 60 + _r.random() * (BIG[3] - 160), sp=0.15 + _r.random() * 0.3,
                      ph=_r.random() * 6.28, col=_r.choice(_cols), sz=18 + _r.random() * 16))
for ti in range(len(TANKS2)):
    for k in range(2):
        FISH2.append(dict(tank=ti, yy=TANKS2[ti][1] + 40 + _r.random() * 70, sp=0.4 + _r.random() * 0.5,
                          ph=_r.random() * 6.28, col=_r.choice(_cols), sz=9 + _r.random() * 5))

def draw_fish2(c, t):
    global TANKS, FISH
    saved = (TANKS, FISH)
    TANKS = TANKS2 + [BIG]
    for f in FISH2:
        if f["tank"] == -1:
            f["tank"] = len(TANKS2)
    FISH = FISH2
    draw_fish(c, t)
    TANKS, FISH = saved

def walk_x(t, x0, x1, start, dur):
    p = (t - start) / dur
    return lerp(x0, x1, ease(p)), (0 < p < 1)

def draw_fullbody(c, cx, cy, r, shirt, t, moving, apron=False):
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    hip = cy + r + 330
    sw = math.sin(t * 13) if moving else 0
    for leg in (-1, 1):
        a = 0.45 * sw * leg
        kx = cx + leg * 22 + math.sin(a) * 160; ky = hip + math.cos(a) * 160
        fx = kx + math.sin(a * 0.4) * 170; fy = min(FLOOR_Y, ky + 170)
        c.set_source_rgb(*INK); c.set_line_width(13)
        c.move_to(cx + leg * 22, hip - 10); c.line_to(kx, ky); c.line_to(fx, fy); c.stroke()
        c.set_line_width(16); c.move_to(fx - 6, fy); c.line_to(fx + 34, fy); c.stroke()
    # shadow
    c.save(); c.translate(cx, FLOOR_Y + 20); c.scale(1, 0.18); c.arc(0, 0, 130, 0, 6.28); c.restore()
    c.set_source_rgba(0, 0, 0, 0.35); c.fill()
    draw_body_torso(c, cx, cy, r, shirt, hip, apron)

def draw_body_torso(c, cx, cy, r, shirt, hip, apron):
    c.set_source_rgb(*INK); c.set_line_width(12)
    c.move_to(cx, cy + r - 10); c.line_to(cx, cy + r + 60); c.stroke()
    c.set_source_rgb(*shirt)
    c.move_to(cx - r * 0.42, cy + r + 50); c.line_to(cx + r * 0.42, cy + r + 50)
    c.line_to(cx + r * 0.5, hip); c.line_to(cx - r * 0.5, hip); c.close_path()
    c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(6); c.stroke()
    if apron:
        c.set_source_rgb(*APRON_COL)
        c.rectangle(cx - r * 0.32, cy + r + 90, r * 0.64, hip - (cy + r + 90) + 40); c.fill_preserve()
        c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()

def draw_arm(c, sx, sy, ex, ey, hx, hy, skin, finger=False):
    c.set_line_cap(cairo.LINE_CAP_ROUND); c.set_source_rgb(*INK); c.set_line_width(12)
    c.move_to(sx, sy); c.line_to(ex, ey); c.line_to(hx, hy); c.stroke()
    if finger:
        c.set_line_width(11); c.move_to(hx, hy); c.line_to(hx + 6, hy - 55); c.stroke()
    c.arc(hx, hy, 21, 0, 6.28); c.set_source_rgb(*skin); c.fill_preserve()
    c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()

def draw_bag(c, hx, hy, t):
    c.move_to(hx, hy + 10)
    c.curve_to(hx - 90, hy + 60, hx - 100, hy + 220, hx, hy + 230)
    c.curve_to(hx + 100, hy + 220, hx + 90, hy + 60, hx, hy + 10)
    c.set_source_rgba(0.7, 0.9, 1, 0.45); c.fill_preserve()
    c.set_source_rgba(1, 1, 1, 0.9); c.set_line_width(4); c.stroke()
    fx = hx + 25 * math.sin(t * 1.5); fy = hy + 150
    c.set_source_rgb(1, 0.55, 0.1)
    c.save(); c.translate(fx, fy); c.scale(1, 0.6); c.arc(0, 0, 22, 0, 6.28); c.restore(); c.fill()
    c.move_to(fx - 18, fy); c.line_to(fx - 40, fy - 15); c.line_to(fx - 40, fy + 15); c.close_path(); c.fill()

def scene2_world(c, t, bg2):
    c.set_source_surface(bg2, 0, 0); c.paint()
    draw_fish2(c, t)
    r_o, r_c = 150, 145
    ox, om = walk_x(t, -220, 330, T_SWAP, 1.4)
    kx, km = walk_x(t, -520, 770, T_SWAP + 0.15, 1.6)
    oy = 930 - (abs(math.sin(t * 13)) * 12 if om else 4 * math.sin(t * 1.8))
    nod = (10 * max(0.0, math.sin(t * 5)) if T_TIPS < t < T_END - 3 and not talking('cust', t) else 0)
    ky = 935 - (abs(math.sin(t * 13 + 1)) * 12 if km else 4 * math.sin(t * 1.6 + 1)) + nod
    draw_fullbody(c, kx, ky, r_c, (0.85, 0.3, 0.35), t + 0.3, km)
    draw_fullbody(c, ox, oy, r_o, (0.95, 0.95, 0.92), t, om, apron=True)
    op = own_params(t); op["lid"] = max(op["lid"], blink(t, 0.0)); op["raise"] = 0
    if om: op["look"] = 0.7; op["mouth"] = 0
    cp = cust_params(t); cp["lid"] = max(cp["lid"], blink(t, 0.7)); cp["raise"] = cp.pop("raise_")
    if km: cp["look"] = 0.3
    draw_head(c, kx, ky, r_c, CUST_SKIN, cp, "cust")
    draw_head(c, ox, oy, r_o, OWN_SKIN, op, "own")
    # arms
    point = keyed(t, [(T_TIPS - 0.4, 0.0), (T_TIPS, 1.0), (T_END - 2.6, 1.0), (T_END - 2.2, 0.0)])
    sy = oy + r_o + 75
    sw = math.sin(t * 13) * 30 if om else 0
    draw_arm(c, ox - 40, sy, ox - 75 - sw, sy + 110, ox - 70 - sw * 1.5, sy + 220, OWN_SKIN)
    hx = lerp(ox + 70 + sw, ox + 175, point); hy = lerp(sy + 220, sy - 70 + 8 * math.sin(t * 4), point)
    draw_arm(c, ox + 40, sy, lerp(ox + 75, ox + 150, point), lerp(sy + 110, sy + 40, point), hx, hy, OWN_SKIN, finger=point > 0.5)
    csy = ky + r_c + 75
    bx, by = kx - 175, csy + 10 + 6 * math.sin(t * 2.2)
    draw_arm(c, kx + 40, csy, kx + 70, csy + 110, kx + 70, csy + 220, CUST_SKIN)
    draw_bag(c, bx, by, t)
    draw_arm(c, kx - 40, csy, kx - 110, csy + 70, bx, by, CUST_SKIN)

def camera2(t):
    z2 = keyed(t, [(T_END - 0.1, 0.0), (T_END + 0.15, 1.0)])
    s = 1.2 + 0.08 * ease((t - T_SWAP) / 6) + 1.0 * z2
    cx = lerp(540, 330, z2); cy = lerp(1060, 930, z2)
    if T_END - 0.1 < t < T_END + 0.4:
        k = (T_END + 0.4 - t) / 0.5 * 8
        cx += k * math.sin(t * 97); cy += k * math.cos(t * 83)
    return s, cx, cy

def draw_wipe(c, t):
    p = (t - (T_SWAP - WIPE / 2)) / WIPE
    if not (0 < p < 1):
        return
    if p < 0.5:
        top = H - (H + 200) * ease(p * 2); bot = H + 50
    else:
        top = -150; bot = H - (H + 200) * ease((p - 0.5) * 2)
    g = cairo.LinearGradient(0, top, 0, bot)
    g.add_color_stop_rgb(0, 0.25, 0.75, 0.95); g.add_color_stop_rgb(1, 0.02, 0.2, 0.45)
    c.move_to(0, bot)
    c.line_to(0, top)
    for i in range(0, 21):
        x = W * i / 20
        c.line_to(x, top + 35 * math.sin(i * 0.9 + t * 14))
    c.line_to(W, bot); c.close_path(); c.set_source(g); c.fill()
    rnd = random.Random(int(p * 12))
    for k in range(40):
        bx = rnd.random() * W; byy = top + rnd.random() * max(1, bot - top)
        c.arc(bx, byy, 8 + rnd.random() * 30, 0, 6.28)
        c.set_source_rgba(1, 1, 1, 0.5); c.set_line_width(4); c.stroke()

def draw_location_tag(c, t):
    if NO_TEXT: return   # cover frames: no captions/cards
    a0, a1 = T_SWAP + 0.4, T_TIPS - 0.25
    if not (a0 < t < a1):
        return
    k = ease((t - a0) / 0.2) * (1 - ease((t - a1 + 0.2) / 0.2))
    c.save(); c.translate(540, 400); c.scale(k, k)
    c.select_font_face("Anton"); c.set_font_size(80); txt = "THE FISH ROOM"
    te = c.text_extents(txt); bw = te.width + 80
    rrect(c, -bw / 2, -65, bw, 130, 65); c.set_source_rgb(0.12, 0.55, 0.35); c.fill_preserve()
    c.set_source_rgb(1, 1, 1); c.set_line_width(6); c.stroke()
    c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.show_text(txt)
    c.restore()

def render():
    bg = draw_static_bg()
    bg2 = draw_static_bg2() if _follow else None
    proc = subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgra",
                             "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
                             *(["-i", os.environ["AUDIO"]] if os.environ.get("AUDIO") else ["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo"]),
                             "-shortest", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                             "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", OUT],
                            stdin=subprocess.PIPE)
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    n = int(DUR * FPS)
    for f in range(n):
        t = f / FPS
        c = cairo.Context(surf)
        c.set_source_rgb(0, 0, 0); c.paint()
        if bg2 is not None and t >= T_SWAP:
            s, cx, cy = camera2(t)
            c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
            scene2_world(c, t, bg2)
            c.restore()
            rg = cairo.RadialGradient(540, 960, 500, 540, 960, 1250)
            rg.add_color_stop_rgba(0, 0, 0, 0, 0); rg.add_color_stop_rgba(1, 0, 0, 0, 0.45)
            c.set_source(rg); c.paint()
            draw_wipe(c, t); draw_title(c); draw_location_tag(c, t); draw_tip(c, t); draw_caption(c, t)
            surf.flush(); proc.stdin.write(bytes(surf.get_data()))
            continue
        s, cx, cy = camera(t)
        c.save()
        c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
        c.set_source_surface(bg, 0, 0); c.paint()
        draw_fish(c, t)
        # bodies
        drop = keyed(t, [(0, 0), (13.7, 0), (14.2, 1), (15.0, 1), (15.5, 0)]) if TIPS else keyed(t, [(0, 0), (13.7, 0), (14.2, 1)])
        ob = 4 * math.sin(t * 1.8)
        cb = 4 * math.sin(t * 1.6 + 1) + (10 * max(0.0, math.sin(t * 5)) if T_TIPS < t < T_END - 3 and not talking('cust', t) else 0)
        draw_body(c, 300, 1000 + ob, 160, (0.95, 0.95, 0.92), apron=True)
        draw_body(c, 790, 1010 + cb, 155, (0.85, 0.3, 0.35))
        draw_counter(c, t)
        op = own_params(t); op["lid"] = op["lid"] if 7.0 < t < 12.0 else max(op["lid"], blink(t, 0.0)); op["raise"] = 0
        cp = cust_params(t); cp["lid"] = max(cp["lid"], blink(t, 0.7)); cp["raise"] = cp.pop("raise_")
        draw_head(c, 790, 1010 + cb, 155, CUST_SKIN, cp, "cust")
        c.save()
        c.translate(300, 1000 + ob + drop * 170); c.rotate(drop * 0.25); c.translate(-300, -1000)
        draw_head(c, 300, 1000, 160, OWN_SKIN, op, "own")
        c.restore()
        draw_hands(c, t, drop)
        c.restore()
        # vignette
        rg = cairo.RadialGradient(540, 960, 500, 540, 960, 1250)
        rg.add_color_stop_rgba(0, 0, 0, 0, 0); rg.add_color_stop_rgba(1, 0, 0, 0, 0.45)
        c.set_source(rg); c.paint()
        draw_wipe(c, t)
        draw_title(c)
        draw_tip(c, t)
        draw_caption(c, t)
        surf.flush()
        proc.stdin.write(bytes(surf.get_data()))
    proc.stdin.close(); proc.wait()

if __name__ == "__main__":
    render()
