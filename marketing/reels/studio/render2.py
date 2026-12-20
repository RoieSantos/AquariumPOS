"""Full RSPetStop reel v2: cartoon shop photo -> fish room monster tank lesson -> outro.
Usage: SYNC=sync.json AUDIO=track.wav python3 render2.py out.mp4"""
import os, sys, math, random, subprocess
import os as _os
NO_TEXT = bool(_os.environ.get("NO_TEXT"))
ASSETS = _os.environ.get("REEL_ASSETS", _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), "assets"))
import numpy as np, cairo
from PIL import Image, ImageFilter, ImageEnhance
sys.argv = sys.argv[:2]
import render as R
from render import keyed, lerp, ease, rrect, INK, W, H, FPS

R.TIPS = []
R.ZO = max(11.6, R.SYNC["lines"][4][2] + 0.2)
E6 = R.SYNC["lines"][5][2]; FOLLOW_S = R.SYNC["lines"][6][1]
OUT = sys.argv[1]
LN = R.SYNC["lines"]
T = {ln[4]: (ln[1], ln[2]) for ln in LN if ln[4]}
DUR = R.SYNC["dur"]
T_SWAP = R.T_SWAP
GREEN = (0.12, 0.55, 0.35)

def S(tag): return T[tag][0]
def E(tag): return T[tag][1]

# ------------------------------------------------------------------ part 1 background (cartoonized photo)
def bg_from_photo(path):
    img = Image.open(path).convert("RGB")
    canvas = Image.new("RGB", (W, H), (60, 62, 66))
    # photo x 456..1536 -> world 0..1080, photo y 0 -> world -200
    canvas.paste(img.crop((456, 0, 1536, 2048)), (0, -200))
    canvas = ImageEnhance.Brightness(canvas).enhance(0.95)
    arr = np.asarray(canvas.convert("RGBA")).copy()
    arr = arr[..., [2, 1, 0, 3]]  # RGBA -> BGRA for cairo
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    np.ndarray((H, W, 4), np.uint8, surf.get_data())[:] = arr
    surf.mark_dirty()
    return surf

def own_p(t):
    if t < 14.3:
        p = R.own_params(t)
    else:
        p = dict(t=t, look=0.0, brow=0.3, lid=0.6, pupil=1.0, twitch=0, smile=-0.4, mouth=R.mouth_amt("own", t))
    p["lid"] = p["lid"] if 7.0 < t < 12.0 else max(p["lid"], R.blink(t, 0.0))
    p["raise"] = 0
    return p

def cust_p(t):
    p = R.cust_params(t) if t < 14.3 else dict(t=t, look=-0.6, brow=-0.4, raise_=0.6, lid=0, pupil=1.15,
                                                 mouth=R.mouth_amt("cust", t), smile=0.6)
    p["lid"] = max(p["lid"], R.blink(t, 0.7)); p["raise"] = p.pop("raise_")
    return p

def part1(c, t, bg1):
    s, cx, cy = R.camera(t)
    c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
    c.set_source_surface(bg1, 0, 0); c.paint()
    drop = keyed(t, [(0, 0), (E6 + 0.15, 0), (E6 + 0.6, 1), (FOLLOW_S, 1), (FOLLOW_S + 0.5, 0)])
    ob = 4 * math.sin(t * 1.8); cb = 4 * math.sin(t * 1.6 + 1)
    R.draw_body(c, 300, 1000 + ob, 160, (0.95, 0.95, 0.92), apron=True)
    R.draw_body(c, 790, 1010 + cb, 155, (0.85, 0.3, 0.35))
    R.draw_counter(c, t)
    R.draw_head(c, 790, 1010 + cb, 155, R.CUST_SKIN, cust_p(t), "cust")
    c.save(); c.translate(300, 1000 + ob + drop * 170); c.rotate(drop * 0.25); c.translate(-300, -1000)
    R.draw_head(c, 300, 1000, 160, R.OWN_SKIN, own_p(t), "own")
    c.restore()
    R.draw_hands(c, t, drop)
    c.restore()

# ------------------------------------------------------------------ fish room
TANK_PHOTO = os.environ.get("TANK_PHOTO", ASSETS + "/monster_tank.png") or None   # cartoonized photo of the real monster tank
BIG = (-200, 450, 1600, 550) if TANK_PHOTO else (80, 500, 920, 560)   # x, y, w, h of monster tank
WT0 = BIG[1] + 18                  # full water line
STOOL_Y = BIG[1] + BIG[3] + 150 if TANK_PHOTO else 1062   # top of the stool the buckets sit on
DRAIN = 0.25 * (BIG[1] + BIG[3] - WT0)

def static_room():
    sf_ = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H); c = cairo.Context(sf_)
    g = cairo.LinearGradient(0, 0, 0, 1250)
    g.add_color_stop_rgb(0, 0.06, 0.09, 0.16); g.add_color_stop_rgb(1, 0.03, 0.05, 0.10)
    c.set_source(g); c.rectangle(0, 0, W, 1250); c.fill()
    c.set_source_rgb(0.02, 0.02, 0.03); c.rectangle(60, 280, 960, 190); c.fill()
    for i in range(6):
        x = 75 + i * 157
        g = cairo.LinearGradient(0, 295, 0, 455)
        g.add_color_stop_rgb(0, 0.3, 0.75, 0.95); g.add_color_stop_rgb(1, 0.03, 0.2, 0.4)
        c.set_source(g); c.rectangle(x, 295, 145, 160); c.fill()
    glow = cairo.RadialGradient(540, 800, 100, 540, 800, 800)
    glow.add_color_stop_rgba(0, 0.2, 0.6, 1, 0.35); glow.add_color_stop_rgba(1, 0.2, 0.6, 1, 0)
    c.set_source(glow); c.paint()
    x, y, w, h = BIG
    c.set_source_rgb(0.02, 0.02, 0.03); c.rectangle(x - 16, y - 16, w + 32, h + 32); c.fill()
    c.set_source_rgb(0.08, 0.08, 0.1); c.rectangle(x - 16, y + h + 16, w + 32, 170); c.fill()
    c.set_source_rgba(1, 1, 1, 0.06); c.rectangle(x - 16, y + h + 16, w + 32, 8); c.fill()
    g = cairo.LinearGradient(0, 1250, 0, H)
    g.add_color_stop_rgb(0, 0.42, 0.47, 0.55); g.add_color_stop_rgb(1, 0.26, 0.29, 0.35)
    c.set_source(g); c.rectangle(0, 1250, W, H); c.fill()
    c.set_source_rgba(1, 1, 1, 0.12)
    for i in range(8):
        c.rectangle(0, 1300 + i * 80, W, 3); c.fill()
    arr = np.ndarray((H, W, 4), np.uint8, sf_.get_data()).copy()
    img = Image.fromarray(arr, "RGBA").filter(ImageFilter.GaussianBlur(3))
    out = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    np.ndarray((H, W, 4), np.uint8, out.get_data())[:] = np.asarray(img); out.mark_dirty()
    return out

def photo_surface(path, w, h):
    img = Image.open(path).convert("RGBA").resize((int(w), int(h)), Image.LANCZOS)
    arr = np.asarray(img)[..., [2, 1, 0, 3]].copy()
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, int(w), int(h))
    np.ndarray((int(h), surf.get_stride() // 4, 4), np.uint8, surf.get_data())[:, :int(w)] = arr
    surf.mark_dirty()
    return surf

def tank_layers():
    if TANK_PHOTO:
        meta_p = os.path.join(os.path.dirname(TANK_PHOTO), "fish_meta.json")
        bg_p = TANK_PHOTO.replace(".png", "_bg.png")
        if os.path.exists(meta_p) and os.path.exists(bg_p):
            import json as _j
            meta = _j.load(open(meta_p)); fish = []
            rnd = random.Random(21)
            for n, m in meta.items():
                img = Image.open(os.path.join(os.path.dirname(TANK_PHOTO), f"fish_{n}.png")).convert("RGBA")
                a = np.asarray(img).astype(np.float32); al = a[..., 3:4] / 255.0
                bgra = np.dstack([a[..., 2] * al[..., 0], a[..., 1] * al[..., 0], a[..., 0] * al[..., 0], a[..., 3]]).astype(np.uint8)
                h_, w_ = bgra.shape[:2]
                sf_ = cairo.ImageSurface(cairo.FORMAT_ARGB32, w_, h_)
                np.ndarray((h_, sf_.get_stride() // 4, 4), np.uint8, sf_.get_data())[:, :w_] = bgra; sf_.mark_dirty()
                big = n == "arowana"
                fish.append(dict(surf=sf_, box=m["box"], face=m["face"],
                                 amp=160 if big else rnd.uniform(50, 120), sp=0.17 if big else rnd.uniform(0.28, 0.55),
                                 ph=rnd.uniform(0, 6.28), bob=rnd.uniform(4, 10)))
            return ("photo", photo_surface(bg_p, BIG[2], BIG[3]), fish)
        return ("photo", photo_surface(TANK_PHOTO, BIG[2], BIG[3]), None)
    x, y, w, h = BIG
    full = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H); c = cairo.Context(full)
    g = cairo.LinearGradient(0, y, 0, y + h)
    g.add_color_stop_rgb(0, 0.45, 0.85, 0.92); g.add_color_stop_rgb(0.35, 0.1, 0.55, 0.65); g.add_color_stop_rgb(1, 0.02, 0.22, 0.28)
    c.set_source(g); c.rectangle(x, y, w, h); c.fill()
    if R.LOGO is not None:   # logo printed on the tank's background
        lh = h - 40; sc = lh / R.LOGO.get_height()
        c.save(); c.translate(x + w / 2, y + h / 2 - 10); c.scale(sc, sc)
        c.set_source_surface(R.LOGO, -R.LOGO.get_width() / 2, -R.LOGO.get_height() / 2); c.paint_with_alpha(0.8)
        c.restore()
        c.set_source_rgba(0.1, 0.5, 0.65, 0.22); c.rectangle(x, y, w, h); c.fill()
    empty = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H); e = cairo.Context(empty)
    e.set_source_rgb(0.12, 0.16, 0.2); e.rectangle(x, y, w, h); e.fill()
    if R.LOGO is not None:
        lh = h - 40; sc = lh / R.LOGO.get_height()
        e.save(); e.translate(x + w / 2, y + h / 2 - 10); e.scale(sc, sc)
        e.set_source_surface(R.LOGO, -R.LOGO.get_width() / 2, -R.LOGO.get_height() / 2); e.paint_with_alpha(0.85)
        e.restore()
    e.set_source_rgba(1, 1, 1, 0.05); e.rectangle(x, y, w * 0.4, h); e.fill()
    deco = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H); d = cairo.Context(deco)
    rnd = random.Random(11)
    d.set_line_cap(cairo.LINE_CAP_ROUND)
    for k in range(22):
        px = x + 20 + rnd.random() * (w - 40); ph = 120 + rnd.random() * 300
        d.set_source_rgb(0.1 + rnd.random() * 0.2, 0.5 + rnd.random() * 0.3, 0.22)
        d.set_line_width(10 + rnd.random() * 9)
        d.move_to(px, y + h - 20); d.curve_to(px - 30, y + h - ph * 0.4, px + 30, y + h - ph * 0.7, px - 8, y + h - ph); d.stroke()
    for k in range(6):
        rx = x + 60 + k * 160 + rnd.random() * 40
        d.set_source_rgb(0.32 + rnd.random() * 0.1, 0.3, 0.27)
        d.save(); d.translate(rx, y + h - 30); d.scale(1, 0.6); d.arc(0, 0, 55 + rnd.random() * 45, math.pi, 2 * math.pi); d.restore(); d.fill()
    d.set_source_rgb(0.62, 0.53, 0.4); d.rectangle(x, y + h - 32, w, 32); d.fill()
    return full, empty, deco

def arowana(c, x, y, dirn, t):
    c.save(); c.translate(x, y); c.scale(dirn, 1)
    L, Hh = 170, 38
    wag = 0.12 * math.sin(t * 4)
    # tail
    c.move_to(-L + 10, 0); c.line_to(-L - 70, -50 + wag * 80); c.line_to(-L - 60, 50 + wag * 80); c.close_path()
    c.set_source_rgb(0.75, 0.78, 0.82); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
    # dorsal + anal fins near tail
    for sgn in (-1, 1):
        c.move_to(-L * 0.25, sgn * Hh * 0.8); c.curve_to(-L * 0.6, sgn * Hh * 1.9, -L * 0.9, sgn * Hh * 1.7, -L + 5, sgn * Hh * 0.6)
        c.close_path(); c.set_source_rgb(0.7, 0.72, 0.78); c.fill_preserve(); c.set_source_rgb(*INK); c.stroke()
    # body
    c.move_to(L + 20, -6)
    c.curve_to(L - 10, -Hh * 1.3, -L * 0.5, -Hh * 1.4, -L, -Hh * 0.35)
    c.line_to(-L, Hh * 0.35)
    c.curve_to(-L * 0.5, Hh * 1.3, L - 10, Hh * 1.2, L + 20, 4)
    c.close_path()
    g = cairo.LinearGradient(0, -Hh, 0, Hh)
    g.add_color_stop_rgb(0, 0.55, 0.6, 0.68); g.add_color_stop_rgb(0.5, 0.92, 0.9, 0.95); g.add_color_stop_rgb(1, 0.95, 0.78, 0.8)
    c.set_source(g); c.fill_preserve()
    c.save(); c.clip()
    c.set_source_rgba(0.3, 0.35, 0.45, 0.45); c.set_line_width(2.5)
    for i in range(-4, 9):
        for j in range(-2, 3):
            c.arc(L - 60 - i * 26, j * 22 + (i % 2) * 11, 13, math.pi * 0.5, math.pi * 1.5); c.stroke()
    c.restore()
    c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
    # mouth + barbels + eye
    c.set_line_width(4); c.move_to(L + 18, -4); c.line_to(L - 20, -18); c.stroke()
    c.move_to(L + 16, -6); c.curve_to(L + 40, -12, L + 55, -2, L + 60 + 8 * math.sin(t * 3), 4); c.stroke()
    c.arc(L - 30, -12, 11, 0, 6.28); c.set_source_rgb(1, 1, 1); c.fill_preserve(); c.set_source_rgb(*INK); c.stroke()
    c.arc(L - 28, -12, 6, 0, 6.28); c.fill()
    c.restore()

def oscar(c, x, y, dirn, t):
    c.save(); c.translate(x, y); c.scale(dirn, 1)
    wag = 0.2 * math.sin(t * 6)
    c.move_to(-60, 0); c.curve_to(-100, -40 + wag * 30, -110, 40 + wag * 30, -60, 0)
    c.arc(-100, wag * 30, 32, 0, 6.28)
    c.set_source_rgb(0.25, 0.2, 0.18); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
    c.save(); c.scale(1, 0.72); c.arc(0, 0, 85, 0, 6.28); c.restore()
    c.set_source_rgb(0.28, 0.22, 0.2); c.fill_preserve()
    c.save(); c.clip()
    c.set_source_rgb(0.95, 0.45, 0.12)
    for (px, py, r) in ((10, 25, 28), (-30, 10, 22), (40, -10, 18), (-10, -30, 16), (55, 30, 14)):
        c.arc(px, py, r, 0, 6.28); c.fill()
    c.restore()
    c.set_source_rgb(*INK); c.set_line_width(4)
    c.save(); c.scale(1, 0.72); c.arc(0, 0, 85, 0, 6.28); c.restore(); c.stroke()
    c.arc(52, -14, 13, 0, 6.28); c.set_source_rgb(0.85, 0.15, 0.1); c.fill()
    c.arc(52, -14, 7, 0, 6.28); c.set_source_rgb(*INK); c.fill()
    c.move_to(82, 8); c.line_to(70, 14); c.stroke()
    c.restore()

def pleco(c, x, y, dirn, t):
    c.save(); c.translate(x, y); c.scale(dirn, 1)
    c.move_to(-20, -22); c.curve_to(-10, -90, 60, -80, 70, -22); c.close_path()
    c.set_source_rgb(0.3, 0.24, 0.16); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
    c.move_to(-110, 0); c.line_to(-150, -25 + 8 * math.sin(t * 3)); c.line_to(-150, 25 + 8 * math.sin(t * 3)); c.close_path()
    c.set_source_rgb(0.3, 0.24, 0.16); c.fill_preserve(); c.set_source_rgb(*INK); c.stroke()
    c.save(); c.scale(1, 0.3); c.arc(0, 0, 115, 0, 6.28); c.restore()
    c.set_source_rgb(0.38, 0.3, 0.2); c.fill_preserve()
    c.save(); c.clip(); c.set_source_rgb(0.85, 0.75, 0.45)
    for i in range(16):
        c.arc(-100 + i * 14, -12 + (i % 3) * 10, 4, 0, 6.28); c.fill()
    c.restore(); c.set_source_rgb(*INK); c.set_line_width(4)
    c.save(); c.scale(1, 0.3); c.arc(0, 0, 115, 0, 6.28); c.restore(); c.stroke()
    c.arc(80, -8, 6, 0, 6.28); c.fill()
    c.restore()

SMALL = []
_r = random.Random(4)
for k in range(10):
    SMALL.append((_r.uniform(0.2, 0.5), _r.uniform(0, 6.28), _r.uniform(620, 980), _r.choice([(1, 0.5, 0.1), (0.3, 0.8, 1), (1, 0.85, 0.2), (0.95, 0.3, 0.4)])))
ROOM_FISH = []
for k in range(12):
    ROOM_FISH.append((k % 6, _r.uniform(0.4, 0.9), _r.uniform(0, 6.28), _r.uniform(320, 430), _r.choice([(1, 0.5, 0.1), (0.3, 0.8, 1), (1, 1, 1)])))

def small_fish(c, fx, fy, dirn, col, t, ph, sz=12):
    c.save(); c.translate(fx, fy); c.scale(dirn, 1)
    c.set_source_rgba(*col, 0.9)
    c.save(); c.scale(1, 0.55); c.arc(0, 0, sz, 0, 6.28); c.restore(); c.fill()
    wag = 0.3 * math.sin(t * 12 + ph)
    c.move_to(-sz * 0.8, 0); c.line_to(-sz * 1.6, -sz * (0.5 + wag)); c.line_to(-sz * 1.6, sz * (0.5 - wag)); c.close_path(); c.fill()
    c.restore()

def drain_amt(t):
    d1 = ease((t - (S("siphon") + 0.8)) / (E("siphon") + 0.6 - S("siphon") - 0.8))
    d2 = ease((t - (S("pour") + 2.4)) / (E("pour") + 0.8 - S("pour") - 2.4))
    return d1 * (1 - d2)

def draw_photo_fish(c, t, fish, wt):
    x, y, w, h = BIG
    k = w / 1420.0
    for f in fish:
        x0, y0, x1, y1 = f["box"]
        u = math.sin(f["sp"] * t + f["ph"]); v = math.cos(f["sp"] * t + f["ph"])
        cx = x + ((x0 + x1) / 2 + f["amp"] * u) * k
        cy = y + ((y0 + y1) / 2 + f["bob"] * math.sin(t * 1.3 + f["ph"])) * k
        top = cy - (y1 - y0) / 2 * k
        if top < wt + 8: cy += (wt + 8 - top)        # stay under the water line during a water change
        flip = -1 if (1 if v > 0 else -1) != f["face"] else 1
        wig = 1 + 0.03 * math.sin(t * 7 + f["ph"])
        c.save(); c.translate(cx, cy); c.scale(k * flip * wig, k)
        c.set_source_surface(f["surf"], -(x1 - x0) / 2, -(y1 - y0) / 2); c.paint(); c.restore()

def draw_tank_photo(c, t, photo, fish=None):
    x, y, w, h = BIG
    wt = WT0 + DRAIN * drain_amt(t)
    c.save(); c.rectangle(x, y, w, h); c.clip()
    c.set_source_surface(photo, x, y); c.paint()
    if R.LOGO is not None:   # faint logo blended into the back of the tank
        lh = h * 0.92; sc = lh / R.LOGO.get_height()
        c.save(); c.translate(540, y + h / 2 + 5); c.scale(sc, sc)
        c.set_source_surface(R.LOGO, -R.LOGO.get_width() / 2, -R.LOGO.get_height() / 2)
        c.paint_with_alpha(float(os.environ.get("LOGO_ALPHA", "0.28"))); c.restore()
        c.set_source_rgba(0.1, 0.45, 0.55, 0.08); c.rectangle(x, y, w, h); c.fill()   # water tint over it
    if fish: draw_photo_fish(c, t, fish, wt)
    if wt > WT0 + 1:   # drained part: no water, darker glass
        c.set_source_rgba(0.05, 0.07, 0.1, 0.55); c.rectangle(x, y, w, wt - y); c.fill()
    # moving caustic light ripples
    c.set_source_rgba(1, 1, 1, 0.06)
    for i in range(6):
        xx = x + 60 + i * 160 + 40 * math.sin(t * 0.6 + i)
        c.move_to(xx, wt); c.line_to(xx + 50, wt); c.line_to(xx + 140, y + h); c.line_to(xx + 70, y + h); c.close_path(); c.fill()
    rnd = random.Random(3)
    for i in range(26):   # rising bubbles
        bx = x + 30 + rnd.random() * (w - 60); sp = 40 + rnd.random() * 60
        by = y + h - ((t * sp + rnd.random() * h) % (y + h - wt))
        c.arc(bx + 6 * math.sin(t * 3 + i), by, 3 + rnd.random() * 5, 0, 6.28)
        c.set_source_rgba(1, 1, 1, 0.45); c.set_line_width(2); c.stroke()
    c.set_source_rgba(1, 1, 1, 0.7); c.set_line_width(3)
    c.move_to(x, wt)
    for i in range(0, 31):
        c.line_to(x + w * i / 30, wt + 3 * math.sin(i * 0.8 + t * 5))
    c.stroke()
    c.restore()
    c.set_source_rgba(1, 1, 1, 0.08); c.rectangle(x + 30, y + 15, 40, h - 30); c.fill()

def draw_tank(c, t, layers):
    if layers[0] == "photo":
        return draw_tank_photo(c, t, layers[1], layers[2])
    full, empty, deco = layers
    x, y, w, h = BIG
    wt = WT0 + DRAIN * drain_amt(t)
    c.save(); c.rectangle(x, y, w, h); c.clip()
    c.set_source_surface(empty, 0, 0); c.paint()
    c.save()
    c.move_to(x, y + h); c.line_to(x, wt)
    for i in range(0, 31):
        c.line_to(x + w * i / 30, wt + 4 * math.sin(i * 0.8 + t * 5))
    c.line_to(x + w, y + h); c.close_path(); c.clip()
    c.set_source_surface(full, 0, 0); c.paint()
    c.set_source_surface(deco, 0, 0); c.paint()
    for sp, ph, yy, col in SMALL:
        u = math.sin(sp * t + ph); d = math.cos(sp * t + ph)
        small_fish(c, x + 60 + (w - 120) * (0.5 + 0.5 * u), max(yy, wt + 30), 1 if d > 0 else -1, col, t, ph)
    pu = math.sin(0.08 * t)
    pleco(c, 560 + 120 * pu, y + h - 70, 1 if math.cos(0.08 * t) > 0 else -1, t)
    ou = math.sin(0.33 * t + 2)
    oscar(c, 540 + 280 * ou, 880 + 12 * math.sin(t), 1 if math.cos(0.33 * t + 2) > 0 else -1, t)
    au = math.sin(0.22 * t)
    arowana(c, 540 + 260 * au, max(720 + 14 * math.sin(t * 0.9), wt + 60), 1 if math.cos(0.22 * t) > 0 else -1, t)
    # light rays
    c.set_source_rgba(1, 1, 1, 0.05)
    for i in range(5):
        xx = x + 100 + i * 190 + 30 * math.sin(t * 0.5 + i)
        c.move_to(xx, wt); c.line_to(xx + 60, wt); c.line_to(xx + 160, y + h); c.line_to(xx + 80, y + h); c.close_path(); c.fill()
    c.restore()
    c.set_source_rgba(1, 1, 1, 0.75); c.set_line_width(4)
    c.move_to(x, wt)
    for i in range(0, 31):
        c.line_to(x + w * i / 30, wt + 4 * math.sin(i * 0.8 + t * 5))
    c.stroke()
    c.restore()
    c.set_source_rgba(1, 1, 1, 0.9); c.rectangle(x, y, w, 8); c.fill()
    c.set_source_rgba(1, 1, 1, 0.07); c.rectangle(x + 30, y + 20, 60, h - 40); c.fill()

def room_small_tanks(c, t):
    for ti, sp, ph, yy, col in ROOM_FISH:
        x = 75 + ti * 157
        u = math.sin(sp * t + ph); d = math.cos(sp * t + ph)
        c.save(); c.rectangle(x, 295, 145, 160); c.clip()
        small_fish(c, x + 25 + 95 * (0.5 + 0.5 * u), yy, 1 if d > 0 else -1, col, t, ph, 8)
        c.restore()

# --- water change props
def bucket(c, x, y, ang, fill, label="WATER", body_col=(0.15, 0.45, 0.85), water=(0.6, 0.9, 1, 0.9), rim=(0.12, 0.38, 0.75)):
    """x,y = bottom center. fill 0..1"""
    c.save(); c.translate(x, y); c.rotate(ang)
    bw_t, bw_b, bh = 80, 60, 155
    def body():
        c.move_to(-bw_b, 0); c.line_to(bw_b, 0); c.line_to(bw_t, -bh); c.line_to(-bw_t, -bh); c.close_path()
    body(); c.set_source_rgb(*body_col); c.fill()
    if fill > 0.02:
        c.save(); body(); c.clip()
        c.set_source_rgba(*water); c.rectangle(-100, -bh * fill * 0.9, 200, bh); c.fill()
        c.restore()
        c.set_source_rgb(*rim); c.rectangle(-bw_t, -bh, 2 * bw_t, 18); c.fill()
    body(); c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
    c.set_line_width(5); c.arc(0, -bh, bw_t, math.pi, 2 * math.pi); c.stroke()
    if label:
        c.select_font_face("Anton"); c.set_font_size(30)
        for i, word in enumerate(label.split()):
            te = c.text_extents(word)
            c.move_to(-te.width / 2 - te.x_bearing, -85 + i * 34)
            c.text_path(word); c.set_source_rgb(0, 0, 0); c.set_line_width(5); c.stroke_preserve()
            c.set_source_rgb(1, 1, 1); c.fill()
    c.restore()

OLD = dict(label="OLD WATER", body_col=(0.45, 0.45, 0.48), water=(0.55, 0.5, 0.3, 0.95), rim=(0.35, 0.35, 0.38))
NEW = dict(label="NEW WATER", body_col=(0.15, 0.45, 0.85), water=(0.6, 0.9, 1, 0.9), rim=(0.12, 0.38, 0.75))

def bottle(c, x, y, ang, label="PRIME", col=(0.2, 0.3, 0.9), sc=1.0):
    c.save(); c.translate(x, y); c.rotate(ang); c.scale(sc, sc)
    rrect(c, -32, -110, 64, 110, 12); c.set_source_rgb(1, 1, 1); c.fill_preserve()
    c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
    c.rectangle(-14, -135, 28, 26); c.set_source_rgb(*col); c.fill_preserve(); c.set_source_rgb(*INK); c.stroke()
    c.rectangle(-32, -80, 64, 42); c.set_source_rgb(*col); c.fill()
    c.select_font_face("Anton"); c.set_font_size(22); c.set_source_rgb(1, 1, 1)
    te = c.text_extents(label); c.move_to(-te.width / 2 - te.x_bearing, -52); c.show_text(label)
    c.restore()

def water_change(c, t):
    s0, s1 = S("siphon"), E("siphon") + 0.6
    p0 = S("pour"); p1 = E("pour") + 0.8
    wt = WT0 + DRAIN * drain_amt(t)
    # stool
    c.set_source_rgb(0.45, 0.3, 0.18); c.rectangle(740, STOOL_Y, 190, 22); c.fill()
    c.set_source_rgb(*INK); c.set_line_width(4); c.rectangle(740, STOOL_Y, 190, 22); c.stroke()
    c.set_source_rgb(0.35, 0.22, 0.12)
    for lx in (755, 905):
        c.rectangle(lx, STOOL_Y + 22, 14, 400); c.fill()
    if s0 + 0.3 < t < min(s1 + 0.3, p0 - 0.75):
        c.set_line_cap(cairo.LINE_CAP_ROUND); c.set_line_join(cairo.LINE_JOIN_ROUND)
        def hose():
            c.move_to(640, BIG[1] + BIG[3] - 60); c.line_to(640, BIG[1] - 20)
            c.curve_to(640, BIG[1] - 70, 760, BIG[1] - 80, 790, BIG[1] - 50); c.line_to(830, BIG[1] - 20); c.line_to(830, STOOL_Y - 110)
        hose(); c.set_source_rgb(*INK); c.set_line_width(26); c.stroke()
        hose(); c.set_source_rgba(0.85, 0.95, 0.85, 1); c.set_line_width(18); c.stroke()
        if s0 + 0.8 < t < s1:
            hose(); c.set_source_rgba(0.55, 0.5, 0.3, 0.95); c.set_line_width(9)
            c.set_dash([30, 22], -t * 300); c.stroke(); c.set_dash([])
        c.rectangle(620, BIG[1] + BIG[3] - 80, 40, 70); c.set_source_rgba(0.85, 0.95, 1, 0.6); c.fill_preserve()
        c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
    swap = ease((t - (p0 - 0.7)) / 0.6)   # old bucket slides out, new slides in
    if swap < 1:
        bucket(c, 830 + 450 * swap, STOOL_Y, 0, drain_amt(t) if t < s1 else 1.0, **OLD)
    if t < p0 + 1.4:
        if swap > 0:
            bucket(c, 830 + 450 * (1 - swap), STOOL_Y, 0, 0.92, **NEW)
        if p0 - 0.1 < t < p0 + 1.4:
            k = ease((t - p0) / 0.3)
            bottle(c, 880, STOOL_Y - 180 - 60 * k, -2.2 * k, "PRIME")
            if t > p0 + 0.35:
                c.set_source_rgb(0.4, 0.55, 1)
                for i in range(5):
                    yy = STOOL_Y - 160 + ((t * 600 + i * 40) % 160)
                    c.arc(830 + 30, yy, 7, 0, 6.28); c.fill()
    else:
        k = ease((t - p0 - 1.4) / 0.9)
        bx = lerp(830, 760, k); by = lerp(STOOL_Y, BIG[1] + (60 if TANK_PHOTO else -60), k); ang = lerp(0, -1.9, k)
        pk = ease((t - p0 - 2.4) / (p1 - p0 - 2.4))
        if t > p0 + 2.3 and pk < 0.98:
            lx = bx + (-80) * math.cos(ang) - (-155) * math.sin(ang)
            ly = by + (-80) * math.sin(ang) + (-155) * math.cos(ang)
            c.set_source_rgba(0.5, 0.85, 1, 0.85)
            c.move_to(lx - 14, ly); c.curve_to(lx - 30, ly + 40, lx - 40, wt - 60, lx - 40, wt + 10)
            c.line_to(lx - 10, wt + 10); c.curve_to(lx - 10, wt - 60, lx, ly + 40, lx + 14, ly); c.close_path(); c.fill()
            c.set_source_rgba(1, 1, 1, 0.7)
            for i in range(8):
                c.arc(lx - 25 + 40 * math.sin(i * 2.3 + t * 9), wt + 5 + 18 * abs(math.sin(i + t * 7)), 6, 0, 6.28); c.fill()
        bucket(c, bx, by, ang, 0.92 * (1 - pk), **NEW)

# --- characters in the room
OX, KX = 330, 770
EXPLAIN = ("mistake", "never", "params", "cyc1", "cyc2", "cyc3", "siphon", "pour", "know")

def room_chars(c, t):
    r_o, r_c = 150, 145
    ox, om = R.walk_x(t, -220, OX, T_SWAP, 1.4)
    kx, km = R.walk_x(t, -520, KX, T_SWAP + 0.15, 1.6)
    oy = 930 + CHAR_DY - (abs(math.sin(t * 13)) * 12 if om else 4 * math.sin(t * 1.8))
    owner_talk = R.talking("own", t)
    nod = 10 * max(0.0, math.sin(t * 5)) if (owner_talk and S("mistake") < t < E("know")) else 0
    ky = 935 + CHAR_DY - (abs(math.sin(t * 13 + 1)) * 12 if km else 4 * math.sin(t * 1.6 + 1)) + nod
    R.draw_fullbody(c, kx, ky, r_c, (0.85, 0.3, 0.35), t + 0.3, km)
    R.draw_fullbody(c, ox, oy, r_o, (0.95, 0.95, 0.92), t, om, apron=True)
    # owner face
    op = dict(t=t, look=0.45, brow=0.15, lid=0.2, pupil=1.0, twitch=0, smile=0.2, mouth=R.mouth_amt("own", t), raise_=0)
    if R.talking("cust", t): op["look"] = 0.7
    if S("know") - 0.2 < t < E("know") + 0.2:
        op.update(look=0.0, brow=1.0, lid=0.0, pupil=0.6, smile=-0.5, mouth=min(1.0, op["mouth"] * 1.4))
    if t > S("buy") + 1.2:
        op.update(look=0.4, brow=-0.3, lid=0.0, pupil=1.35, smile=1.0)
    if t > S("sale1") - 0.2:
        op.update(look=0.1, brow=-0.5, smile=1.0, pupil=1.3)
    if om: op.update(look=0.7, mouth=0)
    op["lid"] = max(op["lid"], R.blink(t, 0.0)); op["raise"] = 0
    cp = dict(t=t, look=-0.6, brow=-0.4, raise_=0.6, lid=0, pupil=1.15, mouth=R.mouth_amt("cust", t), smile=0.8)
    if S("monster") - 0.3 < t < E("monster") + 0.5:
        cp.update(look=-0.2, raise_=1.3, pupil=1.4, smile=0.3)
    confused = S("whatparam") - 0.3 < t < S("params") + 0.6
    if confused:
        cp.update(look=-0.3, look_y=-0.6, tilt=1.0, brow=0.0, smile=-0.2, squiggle=True,
                  mouth=cp["mouth"] * 0.6)
    if km: cp["look"] = 0.3
    cp["lid"] = max(cp["lid"], R.blink(t, 0.7)); cp["raise"] = cp.pop("raise_")
    tilt_k = keyed(t, [(S("whatparam") - 0.3, 0), (S("whatparam"), 1), (S("params") + 0.3, 1), (S("params") + 0.6, 0)])
    c.save(); c.translate(kx, ky + r_c); c.rotate(0.12 * tilt_k); c.translate(-kx, -(ky + r_c))
    R.draw_head(c, kx, ky, r_c, R.CUST_SKIN, cp, "cust")
    c.restore()
    if confused:
        c.select_font_face("Anton")
        for i, (dx, dy, fs, d) in enumerate(((-40, -200, 110, 0.0), (70, -240, 80, 0.25), (130, -170, 64, 0.5))):
            k = ease((t - S("whatparam") - d) / 0.2)
            if k <= 0: continue
            c.save(); c.translate(kx + dx, ky + dy + 8 * math.sin(t * 5 + i)); c.rotate(0.2 * math.sin(t * 3 + i)); c.scale(k, k)
            c.set_font_size(fs); c.move_to(-fs * 0.2, fs * 0.35); c.text_path("?")
            c.set_source_rgb(0, 0, 0); c.set_line_width(10); c.stroke_preserve()
            c.set_source_rgb(1, 0.87, 0.15); c.fill(); c.restore()
    R.draw_head(c, ox, oy, r_o, R.OWN_SKIN, op, "own")
    # owner arms
    explaining = any(S(k) - 0.2 < t < E(k) + 0.3 for k in EXPLAIN)
    starter = S("starter") - 0.3 < t < E("starter") + 0.3
    point = 1.0 if (explaining or starter) else 0.0
    sy = oy + r_o + 75
    sw = math.sin(t * 13) * 30 if om else 0
    R.draw_arm(c, ox - 40, sy, ox - 75 - sw, sy + 110, ox - 70 - sw * 1.5, sy + 220, R.OWN_SKIN)
    shake = 10 * math.sin(t * 30) if S("know") < t < E("know") else 8 * math.sin(t * 4)
    hx = lerp(ox + 70 + sw, ox + 175, point); hy = lerp(sy + 220, sy - 70 + shake, point)
    selling = t > S("sale1") - 0.15
    if selling:
        hx, hy = ox + 250, sy - 10 + 6 * math.sin(t * 3)
    if starter:
        bottle(c, hx + 5, hy + 15, 0.15, "START", (0.1, 0.6, 0.3), 1.0)
    if selling:
        prop = "terminal" if t < S("sale2") - 0.1 else ("cash" if t < S("sale3") - 0.1 else "phone")
        a0 = {"terminal": S("sale1") - 0.15, "cash": S("sale2") - 0.1, "phone": S("sale3") - 0.1}[prop]
        k = 0.6 + 0.4 * ease((t - a0) / 0.18) + 0.08 * math.sin(min(1, (t - a0) / 0.3) * math.pi)
        draw_prop(c, prop, hx + 30, hy - 40, k, t)
    R.draw_arm(c, ox + 40, sy, lerp(ox + 75, ox + 150, point), lerp(sy + 110, sy + 40, point), hx, hy, R.OWN_SKIN,
               finger=point > 0.5 and not starter and not selling)
    # customer arms
    csy = ky + r_c + 75
    bx, by = kx - 175, csy + 10 + 6 * math.sin(t * 2.2)
    if S("buy") + 1.6 < t < E("buy") + 0.3:   # points at the monster
        R.draw_arm(c, kx + 40, csy, kx + 110, csy - 40, kx + 150, csy - 140, R.CUST_SKIN, finger=True)
    else:
        R.draw_arm(c, kx + 40, csy, kx + 70, csy + 110, kx + 70, csy + 220, R.CUST_SKIN)
    R.draw_bag(c, bx, by, t)
    R.draw_arm(c, kx - 40, csy, kx - 110, csy + 70, bx, by, R.CUST_SKIN)

def draw_prop(c, kind, x, y, k, t):
    c.save(); c.translate(x, y); c.scale(k, k); c.rotate(-0.12)
    c.set_line_width(5)
    if kind == "terminal":
        rrect(c, -10, -175, 120, 40, 6); c.set_source_rgb(0.15, 0.45, 0.95); c.fill_preserve(); c.set_source_rgb(*INK); c.stroke()
        c.set_source_rgb(1, 0.85, 0.3); c.rectangle(10, -165, 26, 18); c.fill()
        rrect(c, -65, -150, 130, 210, 18); c.set_source_rgb(0.18, 0.18, 0.22); c.fill_preserve(); c.set_source_rgb(*INK); c.stroke()
        rrect(c, -48, -130, 96, 56, 8); c.set_source_rgb(0.55, 0.9, 0.6); c.fill()
        c.select_font_face("Anton"); c.set_font_size(26); c.set_source_rgb(0.05, 0.3, 0.1)
        te = c.text_extents("SWIPE"); c.move_to(-te.width / 2 - te.x_bearing, -93); c.show_text("SWIPE")
        for i in range(3):
            for j in range(3):
                c.arc(-30 + j * 30, -45 + i * 30, 9, 0, 6.28); c.set_source_rgb(0.85, 0.85, 0.9); c.fill()
    elif kind == "cash":
        for i, a in enumerate((-0.35, 0, 0.35)):
            c.save(); c.rotate(a); c.translate(0, -90)
            rrect(c, -100, -48, 200, 96, 8); c.set_source_rgb(0.35, 0.7, 0.4); c.fill_preserve(); c.set_source_rgb(*INK); c.stroke()
            rrect(c, -86, -36, 172, 72, 6); c.set_source_rgb(0.2, 0.5, 0.28); c.set_line_width(3); c.stroke(); c.set_line_width(5)
            c.arc(0, 0, 24, 0, 6.28); c.set_source_rgb(0.85, 0.95, 0.85); c.fill()
            c.select_font_face("Anton"); c.set_font_size(30); c.set_source_rgb(0.1, 0.35, 0.18)
            te = c.text_extents("1000"); c.move_to(-te.width / 2 - te.x_bearing, 12); c.show_text("1000")
            c.restore()
    else:
        rrect(c, -62, -210, 124, 240, 20); c.set_source_rgb(0.1, 0.1, 0.12); c.fill_preserve(); c.set_source_rgb(*INK); c.stroke()
        rrect(c, -52, -196, 104, 212, 12); c.set_source_rgb(1, 1, 1); c.fill()
        c.select_font_face("Anton"); c.set_font_size(22); c.set_source_rgb(0.1, 0.4, 0.9)
        te = c.text_extents("SCAN TO PAY"); c.move_to(-te.width / 2 - te.x_bearing, -170); c.show_text("SCAN TO PAY")
        rnd = random.Random(9); cell = 8; ox_, oy_ = -44, -150
        c.set_source_rgb(0, 0, 0)
        for i in range(11):
            for j in range(11):
                if rnd.random() < 0.5: c.rectangle(ox_ + i * cell, oy_ + j * cell, cell, cell); c.fill()
        for (fx, fy) in ((0, 0), (8, 0), (0, 8)):
            c.rectangle(ox_ + fx * cell, oy_ + fy * cell, 3 * cell, 3 * cell); c.set_source_rgb(0, 0, 0); c.fill()
            c.rectangle(ox_ + fx * cell + 4, oy_ + fy * cell + 4, 3 * cell - 8, 3 * cell - 8); c.set_source_rgb(1, 1, 1); c.fill()
            c.rectangle(ox_ + fx * cell + 8, oy_ + fy * cell + 8, 3 * cell - 16, 3 * cell - 16); c.set_source_rgb(0, 0, 0); c.fill()
        c.select_font_face("Archivo Black"); c.set_font_size(16); c.set_source_rgb(0.2, 0.2, 0.2)
        te = c.text_extents("RSPetStop"); c.move_to(-te.width / 2 - te.x_bearing, -36); c.show_text("RSPetStop")
    c.restore()

def cutaway(t):
    return S("siphon") - 0.2 <= t < E("pour") + 0.9

ROOM_CY = 1000 if TANK_PHOTO else 1060
CHAR_DY = 150 if TANK_PHOTO else 0
R.FLOOR_Y = 1680 + CHAR_DY

def camera2(t):
    s = 1.2 + 0.06 * ease((t - T_SWAP) / 8); cx, cy = 540, ROOM_CY
    if cutaway(t):
        return (1.3, 700, 760) if TANK_PHOTO else (1.5 + 0.03 * math.sin(t * 0.5), 700, 650)
    z = keyed(t, [(S("know") - 0.15, 0), (S("know") + 0.1, 1), (E("know"), 1), (E("know") + 0.25, 0)])
    z2 = keyed(t, [(S("sale1") - 0.1, 0), (S("sale1") + 0.15, 1)])
    if z2 > z:
        s = lerp(s, 2.0, z2); cx = lerp(cx, OX + 170, z2); cy = lerp(cy, 990, z2)
    else:
        s = lerp(s, 2.3, z); cx = lerp(cx, OX, z); cy = lerp(cy, 940, z)
    for a in (S("know"), S("sale1")):
        if a - 0.1 < t < a + 0.45:
            k = (a + 0.45 - t) / 0.55 * 12
            cx += k * math.sin(t * 97); cy += k * math.cos(t * 83)
    return s, cx, cy

# ------------------------------------------------------------------ screen-space panels
def slide(t, a, b, dur=0.25):
    return ease((t - a) / dur) * (1 - ease((t - b) / dur))

def card(c, t, a, b, header, text, icon="!", col=GREEN, y=320):
    if NO_TEXT: return   # cover frames: no captions/cards
    k = slide(t, a, b)
    if k <= 0.001:
        return
    c.save(); c.translate(540 + 1100 * (1 - ease((t - a) / 0.25)) - 1100 * ease((t - b) / 0.25), 0)
    c.select_font_face("Archivo Black"); fs = 54; c.set_font_size(fs)
    words = text.split(); l1 = []
    while words and c.text_extents(" ".join(l1 + [words[0]])).width < 700:
        l1.append(words.pop(0))
    rows = [r for r in (" ".join(l1), " ".join(words)) if r]
    while max(c.text_extents(r).width for r in rows) > 740:
        fs -= 2; c.set_font_size(fs)
    bw = 960; bx = -bw / 2; bh = 120 + 70 * len(rows)
    rrect(c, bx, y, bw, bh, 30); c.set_source_rgba(1, 1, 1, 0.97); c.fill_preserve()
    c.set_source_rgb(*col); c.set_line_width(9); c.stroke()
    c.arc(bx + 95, y + bh / 2, 62, 0, 6.28); c.set_source_rgb(*col); c.fill()
    c.select_font_face("Anton"); c.set_font_size(84); te2 = c.text_extents(icon)
    c.move_to(bx + 95 - te2.width / 2 - te2.x_bearing, y + bh / 2 - te2.height / 2 - te2.y_bearing)
    c.set_source_rgb(1, 1, 1); c.show_text(icon)
    c.select_font_face("Anton"); c.set_font_size(40)
    c.move_to(bx + 185, y + 62); c.set_source_rgb(*col); c.show_text(header)
    c.select_font_face("Archivo Black"); c.set_font_size(fs); c.set_source_rgb(0.08, 0.08, 0.1)
    for i, r in enumerate(rows):
        c.move_to(bx + 185, y + 135 + i * 70); c.show_text(r)
    c.restore()

PARAMS = [("AMMONIA", "0 ppm", (0.85, 0.2, 0.2)), ("NITRITE", "0 ppm", (0.95, 0.5, 0.1)),
          ("NITRATE", "under 40 ppm", (0.75, 0.7, 0.1)), ("pH", "keep it stable", (0.2, 0.5, 0.9))]

def panel_base(c, y, h, title, col=GREEN):
    rrect(c, 60, y, 960, h, 30); c.set_source_rgba(1, 1, 1, 0.97); c.fill_preserve()
    c.set_source_rgb(*col); c.set_line_width(9); c.stroke()
    c.select_font_face("Anton"); c.set_font_size(54); te = c.text_extents(title)
    c.move_to(540 - te.width / 2 - te.x_bearing, y + 70); c.set_source_rgb(*col); c.show_text(title)

def params_panel(c, t):
    a, b = S("params") - 0.1, S("cyc1") - 0.1
    k = slide(t, a, b)
    if k <= 0.001:
        return
    c.save(); c.translate(540, 470); c.scale(k, k); c.translate(-540, -470)
    panel_base(c, 320, 330, "WATER PARAMETERS")
    dur = E("params") - S("params")
    for i, (nm, val, col) in enumerate(PARAMS):
        ri = ease((t - (S("params") + i * dur / 4)) / 0.2)
        if ri <= 0:
            continue
        x = 95 + (i % 2) * 470; y = 420 + (i // 2) * 110
        c.save(); c.translate(x + 210, y + 45); c.scale(ri, ri); c.translate(-(x + 210), -(y + 45))
        rrect(c, x, y, 420, 92, 20); c.set_source_rgb(*col); c.fill()
        c.select_font_face("Anton"); c.set_font_size(46); c.set_source_rgb(1, 1, 1)
        c.move_to(x + 22, y + 63); c.show_text(nm)
        c.select_font_face("Archivo Black"); c.set_font_size(26); te = c.text_extents(val)
        c.move_to(x + 400 - te.width, y + 58); c.show_text(val)
        c.restore()
    c.restore()

def poop(c, x, y, s=1):
    c.set_source_rgb(0.45, 0.28, 0.12)
    for (dx, dy, r) in ((0, 18, 26), (0, -6, 19), (0, -26, 12)):
        c.save(); c.translate(x + dx * s, y + dy * s); c.scale(1.3, 0.8); c.arc(0, 0, r * s, 0, 6.28); c.restore(); c.fill()

def cycle_panel(c, t):
    a, b = S("cyc1") - 0.1, S("askzero") - 0.1
    k = slide(t, a, b)
    if k <= 0.001:
        return
    c.save(); c.translate(540, 480); c.scale(k, k); c.translate(-540, -480)
    title = "THE NITROGEN CYCLE" if t > S("cyc3") - 0.1 else "WHAT KILLS YOUR FISH"
    panel_base(c, 320, 330, title, (0.8, 0.2, 0.2) if t < S("cyc2") else GREEN)
    d1 = E("cyc1") - S("cyc1"); d2 = E("cyc2") - S("cyc2")
    nodes = [("POOP", "food in = poop out", (0.45, 0.28, 0.12), S("cyc1") + 0.15 * d1),
             ("AMMONIA", "TOXIC", (0.85, 0.2, 0.2), S("cyc1") + 0.5 * d1),
             ("NITRITE", "TOXIC", (0.95, 0.5, 0.1), S("cyc2") + 0.3 * d2),
             ("NITRATE", "safer", (0.2, 0.65, 0.35), S("cyc2") + 0.65 * d2)]
    for i, (nm, sub, col, at) in enumerate(nodes):
        ri = ease((t - at) / 0.2)
        if ri <= 0:
            continue
        x = 85 + i * 237; y = 420
        if i > 0:
            c.set_source_rgb(0.2, 0.2, 0.25); c.set_line_width(7)
            c.move_to(x - 30, y + 80); c.line_to(x - 6, y + 80); c.stroke()
            c.move_to(x - 4, y + 80); c.line_to(x - 18, y + 68); c.line_to(x - 18, y + 92); c.close_path(); c.fill()
            if i >= 2:
                c.select_font_face("Archivo Black"); c.set_font_size(18); c.set_source_rgb(*GREEN)
                c.move_to(x - 48, y + 190); c.show_text("bacteria")
        c.save(); c.translate(x + 100, y + 80); c.scale(ri, ri); c.translate(-(x + 100), -(y + 80))
        rrect(c, x, y, 200, 160, 22); c.set_source_rgb(*col); c.fill()
        if nm == "POOP":
            c.set_source_rgb(1, 1, 1); rrect(c, x + 60, y + 18, 80, 72, 20); c.fill()
            poop(c, x + 100, y + 58, 1.0)
        c.select_font_face("Anton"); c.set_font_size(40 if nm != "POOP" else 34); c.set_source_rgb(1, 1, 1)
        te = c.text_extents(nm); c.move_to(x + 100 - te.width / 2 - te.x_bearing, y + (70 if nm != "POOP" else 125))
        c.show_text(nm)
        if nm != "POOP":
            c.select_font_face("Archivo Black"); c.set_font_size(26); te = c.text_extents(sub)
            c.move_to(x + 100 - te.width / 2 - te.x_bearing, y + 120); c.show_text(sub)
        c.restore()
    c.restore()

def pay_buttons(c, t):
    a = S("sale1")
    if t < a:
        return
    items = [("CARD", (0.2, 0.4, 0.85)), ("CASH", GREEN), ("QR", (0.1, 0.1, 0.12))]
    d = E("sale3") - a
    for i, (nm, col) in enumerate(items):
        k = ease((t - (a + i * d / 3)) / 0.18)
        if k <= 0:
            continue
        x = 220 + i * 320; y = 470
        c.save(); c.translate(x, y); c.scale(k, k)
        rrect(c, -140, -60, 280, 120, 60); c.set_source_rgb(*col); c.fill_preserve()
        c.set_source_rgb(1, 1, 1); c.set_line_width(6); c.stroke()
        c.select_font_face("Anton"); c.set_font_size(72); te = c.text_extents(nm)
        c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.show_text(nm)
        c.restore()

def location_tag(c, t):
    if NO_TEXT: return   # cover frames: no captions/cards
    a0, a1 = T_SWAP + 0.4, E("monster") + 0.2
    if not (a0 < t < a1):
        return
    k = ease((t - a0) / 0.2) * (1 - ease((t - a1 + 0.2) / 0.2))
    c.save(); c.translate(540, 400); c.scale(k, k)
    c.select_font_face("Anton"); c.set_font_size(80); txt = "THE FISH ROOM"
    te = c.text_extents(txt); bw = te.width + 80
    rrect(c, -bw / 2, -65, bw, 130, 65); c.set_source_rgb(*GREEN); c.fill_preserve()
    c.set_source_rgb(1, 1, 1); c.set_line_width(6); c.stroke()
    c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.show_text(txt)
    c.restore()

OUTRO_TOP = "Want more tips like this?"; OUTRO_BOTTOM = "for more fish tips!"

def outro(c, t):
    a = S("outro") - 0.7
    if t < a:
        return False
    k = ease((t - a) / 0.5)
    c.save(); c.translate(0, H * (1 - k))
    g = cairo.LinearGradient(0, 0, 0, H)
    g.add_color_stop_rgb(0, 0.05, 0.35, 0.45); g.add_color_stop_rgb(1, 0.03, 0.18, 0.25)
    c.set_source(g); c.rectangle(0, 0, W, H); c.fill()
    rnd = random.Random(2)
    for i in range(35):
        bx = rnd.random() * W; sp = 80 + rnd.random() * 140
        by = H - ((t * sp + rnd.random() * H) % (H + 100))
        c.arc(bx, by, 6 + rnd.random() * 20, 0, 6.28); c.set_source_rgba(1, 1, 1, 0.25); c.set_line_width(3); c.stroke()
    if R.LOGO is not None:
        lw = 330; sc = lw / R.LOGO.get_width()
        c.save(); c.translate(540, 285 + 8 * math.sin(t * 2)); c.scale(sc, sc)
        c.set_source_surface(R.LOGO, -R.LOGO.get_width() / 2, -R.LOGO.get_height() / 2); c.paint()
        c.restore()
    else:
        small_fish(c, 540, 330, 1, (1, 0.55, 0.1), t, 0, 70)
    c.select_font_face("Anton"); c.set_font_size(150); c.set_source_rgb(1, 1, 1)
    for txt, y, fs in ((OUTRO_TOP, 560, 58), ("FOLLOW", 710, 150), ("RSPetStop", 860, 140), (OUTRO_BOTTOM, 960, 64)):
        c.select_font_face("Anton" if fs > 100 else "Archivo Black"); c.set_font_size(fs)
        te = c.text_extents(txt); c.move_to(540 - te.width / 2 - te.x_bearing, y)
        if txt == "RSPetStop":
            c.text_path(txt); c.set_source_rgb(0, 0, 0); c.set_line_width(14); c.stroke_preserve()
            c.set_source_rgb(1, 0.87, 0.15); c.fill()
        else:
            c.set_source_rgb(1, 1, 1); c.show_text(txt)
    pulse = 1 + 0.06 * math.sin(t * 6)
    c.save(); c.translate(540, 1100); c.scale(pulse, pulse)
    rrect(c, -230, -65, 460, 130, 65); c.set_source_rgb(0.1, 0.45, 0.95); c.fill()
    c.select_font_face("Anton"); c.set_font_size(76); te = c.text_extents("+ FOLLOW")
    c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.set_source_rgb(1, 1, 1); c.show_text("+ FOLLOW")
    c.restore()
    # owner waving
    op = dict(t=t, look=0, brow=-0.3, lid=max(0, R.blink(t, 0)), pupil=1.2, twitch=0, smile=1.0, mouth=R.mouth_amt("own", t), raise_=0)
    op["raise"] = 0
    R.draw_body_torso(c, 540, 1440, 200, (0.95, 0.95, 0.92), 2100, True)
    wv = 0.5 * math.sin(t * 8)
    hx, hy = 780 + 60 * math.sin(wv), 1420 - 60 * math.cos(wv)
    R.draw_arm(c, 600, 1720, 720, 1600, hx, hy, R.OWN_SKIN)
    R.draw_head(c, 540, 1440, 200, R.OWN_SKIN, op, "own")
    c.restore()
    return k >= 1

# ------------------------------------------------------------------ main
def main():
    R.load_logo(ASSETS + "/logo.png")
    bg1 = bg_from_photo(ASSETS + "/shop_cartoon.png")
    room = static_room(); layers = tank_layers()
    proc = subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgra",
                             "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-i", os.environ["AUDIO"],
                             "-shortest", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                             "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", OUT],
                            stdin=subprocess.PIPE)
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    only = os.environ.get("FRAMES")
    frames = [int(x) for x in only.split(",")] if only else range(int(DUR * FPS))
    for f in frames:
        t = f / FPS
        c = cairo.Context(surf)
        c.set_source_rgb(0, 0, 0); c.paint()
        cap_dy = 0
        if t < T_SWAP:
            part1(c, t, bg1)
        else:
            s, cx, cy = camera2(t)
            c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
            c.set_source_surface(room, 0, 0); c.paint()
            room_small_tanks(c, t)
            draw_tank(c, t, layers)
            if cutaway(t):
                water_change(c, t); cap_dy = 330 if TANK_PHOTO else -330
            else:
                room_chars(c, t)
            c.restore()
        rg = cairo.RadialGradient(540, 960, 500, 540, 960, 1250)
        rg.add_color_stop_rgba(0, 0, 0, 0, 0); rg.add_color_stop_rgba(1, 0, 0, 0, 0.4)
        c.set_source(rg); c.paint()
        R.draw_wipe(c, t)
        covered = outro(c, t) if t >= T_SWAP else False
        if not covered:
            R.draw_title(c)
            if t >= T_SWAP and t < S("outro") - 0.7:
                location_tag(c, t)
                card(c, t, S("never") - 0.1, S("whatparam") - 0.15, "MISTAKE #1", "Not testing your water", "!", (0.8, 0.2, 0.2))
                params_panel(c, t); cycle_panel(c, t)
                card(c, t, S("siphon") + 0.5, E("siphon") + 0.7, "WATER CHANGE - STEP 1", "Siphon out about 25% of the water", "1")
                card(c, t, S("pour") - 0.1, E("pour") + 0.8, "WATER CHANGE - STEP 2", "Add conditioner, then pour back slowly", "2")
                card(c, t, S("starter") - 0.1, E("starter") + 0.2, "WATER CHANGE - STEP 3", "Add a bacteria starter like Safe Start", "3")
                card(c, t, S("know") - 0.1, E("know") + 0.5, "REMEMBER", "KNOW YOUR PARAMETERS. Don't guess!", "!", (0.8, 0.2, 0.2))
        if not (t >= S("outro") - 0.2):
            c.save(); c.translate(0, cap_dy); R.draw_caption(c, t); c.restore()
        surf.flush()
        if only:
            Image.frombuffer("RGBA", (W, H), bytes(surf.get_data()), "raw", "BGRA", 0, 1).convert("RGB").resize((1080, 1920) if os.environ.get("FULL_FRAMES") else (360, 640)).save(f"fr_{f}.png")
        else:
            proc.stdin.write(bytes(surf.get_data()))
    proc.stdin.close(); proc.wait()

if __name__ == "__main__":
    main()
