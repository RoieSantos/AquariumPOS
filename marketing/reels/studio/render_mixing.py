"""Mixing reel (based on render_vacation.py): the customer drops tiny guppies in with a big flowerhorn wearing a napkin bib -> GULP -> fish room tips -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_mixing.py OUT.mp4 [frames,csv]"""
import os, sys, math, subprocess
import os as _os
NO_TEXT = bool(_os.environ.get("NO_TEXT"))
ASSETS = _os.environ.get("REEL_ASSETS", _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), "assets"))
OUT = sys.argv[1]; ONLY = sys.argv[2] if len(sys.argv) > 2 else None
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.argv = ["render2.py", OUT]
import cairo, random
from PIL import Image
import render as R
import render2 as V
from render import keyed, lerp, ease, rrect, INK, W, H, FPS

R.TIPS = []
V.drain_amt = lambda t: 0.0
R.TITLE = R.SYNC.get("title", R.TITLE)
S, E = V.S, V.E
DUR = R.SYNC["dur"]; TSW = R.SYNC["t_swap"]
R.T_SWAP = TSW; V.T_SWAP = TSW
GREEN = V.GREEN
RED = (0.8, 0.2, 0.2)
R.CAPTION_Y = lambda t: 1600 if t < TSW else 1330   # counter scene: keep the props clear

def shake(t, a, dur=0.5, amp=12):
    if a < t < a + dur:
        k = (a + dur - t) / dur * amp
        return k * math.sin(t * 97), k * math.cos(t * 83)
    return 0.0, 0.0

def label(c, txt, x, y, fs=30, col=(1, 1, 1), outline=5):
    c.select_font_face("Anton"); c.set_font_size(fs); te = c.text_extents(txt)
    c.move_to(x - te.width / 2 - te.x_bearing, y - te.height / 2 - te.y_bearing)
    c.text_path(txt); c.set_source_rgb(0, 0, 0); c.set_line_width(outline); c.stroke_preserve()
    c.set_source_rgb(*col); c.fill()

# ---------------- little round bowl on the counter (shared by the counter gags)
BOWL = (540, 1225, 120)
_FR = random.Random(8)
CROWD = [dict(dx=_FR.uniform(-80, 80), dy=_FR.uniform(-55, 75), col=_FR.choice([(1, 0.5, 0.1), (1, 0.85, 0.2), (0.3, 0.8, 1),
        (0.95, 0.3, 0.4), (0.6, 0.4, 1), (1, 1, 1)]), ph=_FR.uniform(0, 6.28), sz=_FR.uniform(13, 19)) for _ in range(6)]

def draw_fish_at(c, fx, fy, d, f, scale=1.0, t=0.0, sick=0.0):
    c.save(); c.translate(fx, fy); c.scale(d * scale, scale)
    col = tuple(lerp(ch, 0.6, sick) for ch in f["col"])
    c.set_source_rgba(*col, 0.95)
    c.save(); c.scale(1, 0.55); c.arc(0, 0, f["sz"], 0, 6.28); c.restore(); c.fill()
    wag = 0.3 * math.sin(t * 12 + f["ph"])
    c.move_to(-f["sz"] * 0.8, 0); c.line_to(-f["sz"] * 1.6, -f["sz"] * (0.5 + wag)); c.line_to(-f["sz"] * 1.6, f["sz"] * (0.5 - wag)); c.close_path(); c.fill()
    if sick > 0.5:   # X eyes
        c.set_source_rgb(0, 0, 0); c.set_line_width(2.5); ex, ey = f["sz"] * 0.45, -f["sz"] * 0.12
        c.move_to(ex - 4, ey - 4); c.line_to(ex + 4, ey + 4); c.move_to(ex + 4, ey - 4); c.line_to(ex - 4, ey + 4); c.stroke()
    else:
        c.arc(f["sz"] * 0.45, -f["sz"] * 0.12, 2.5, 0, 6.28); c.set_source_rgb(0, 0, 0); c.fill()
    c.restore()

def bowl_water(c, t, level=1.0, murk=0.0, fish=4, sick=0.0, speed=1.0, inside=None):
    """level: 1 full .. 0 empty. inside(c, t, wy) draws extra things clipped to the water."""
    cx, cy, r = BOWL
    c.save(); c.arc(cx, cy, r, 0, 6.28); c.clip()
    wy = lerp(cy + r * 0.72, cy - r * 0.6, level)   # water surface
    g = cairo.LinearGradient(0, cy - r, 0, cy + r)
    g.add_color_stop_rgba(0, lerp(0.55, 0.55, murk), lerp(0.88, 0.5, murk), lerp(0.95, 0.25, murk), 0.9)
    g.add_color_stop_rgba(1, lerp(0.1, 0.35, murk), lerp(0.45, 0.25, murk), lerp(0.6, 0.1, murk), 0.95)
    c.set_source(g); c.rectangle(cx - r, wy, 2 * r, 2 * r); c.fill()
    c.set_source_rgb(0.65, 0.55, 0.42); c.rectangle(cx - r, cy + r * 0.72, 2 * r, r); c.fill()
    for i, f in enumerate(CROWD[:fish]):
        if level > 0.25:
            fx = cx + 60 * math.sin(t * 0.8 * speed + f["ph"]); fy = max(wy + 25, cy + 30 * math.sin(t * 0.5 * speed + f["ph"]) - 10)
            d = 1 if math.cos(t * 0.6 * speed + f["ph"]) > 0 else -1
            draw_fish_at(c, fx, fy, d, f, 1.0, t, sick)
        else:   # flopping on the bottom
            fx = cx - 50 + i * 34; fy = cy + r * 0.62 - abs(math.sin(t * 9 + i * 1.3)) * 22
            c.save(); c.translate(fx, fy); c.rotate(0.6 * math.sin(t * 11 + i)); draw_fish_at(c, 0, 0, 1, f, 1.0, t, 0); c.restore()
    if inside: inside(c, t, wy)
    if murk > 0.05:
        rnd = random.Random(4)
        c.set_source_rgba(0.35, 0.22, 0.08, 0.8 * murk)
        for i in range(40):
            c.arc(cx - r + rnd.random() * 2 * r, cy - 40 + rnd.random() * (r + 40) + 6 * math.sin(t * 2 + i), 3 + rnd.random() * 3, 0, 6.28); c.fill()
        c.set_source_rgba(0.42, 0.3, 0.12, 0.55 * murk); c.rectangle(cx - r, wy, 2 * r, 2 * r); c.fill()
    c.restore()
    c.set_source_rgb(*INK); c.set_line_width(6)
    c.arc(cx, cy, r, math.radians(-60), math.radians(240)); c.stroke()
    c.save(); c.translate(cx, cy - r * 0.86); c.scale(1, 0.25); c.arc(0, 0, r * 0.52, 0, 6.28); c.restore()
    c.set_source_rgba(1, 1, 1, 0.35); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
    c.set_source_rgba(1, 1, 1, 0.35); c.set_line_width(10)
    c.arc(cx, cy, r * 0.8, math.radians(200), math.radians(240)); c.stroke()

def stink(c, t, cx, top):
    c.set_source_rgba(0.45, 0.55, 0.2, 0.8); c.set_line_width(5)
    for i in range(3):
        x0 = cx - 40 + i * 40; y0 = top - 10 - 15 * ((t * 1.5 + i * 0.3) % 1)
        c.move_to(x0, y0); c.curve_to(x0 - 15, y0 - 20, x0 + 15, y0 - 40, x0, y0 - 60); c.stroke()

def counter_scene(c, t, bg1, cam, own_p, cust_p, props_back=None, props=None, cust_arm=None, own_arms=None):
    s, cx, cy = cam(t)
    c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
    c.set_source_surface(bg1, 0, 0); c.paint()
    ob = 4 * math.sin(t * 1.8); cb = 4 * math.sin(t * 1.6 + 1)
    R.draw_body(c, 300, 1000 + ob, 160, (0.95, 0.95, 0.92), apron=True)
    R.draw_body(c, 790, 1010 + cb, 155, (0.85, 0.3, 0.35))
    if props_back: props_back(c, t)
    R.draw_counter(c, t)
    R.draw_head(c, 790, 1010 + cb, 155, R.CUST_SKIN, cust_p(t), "cust")
    R.draw_head(c, 300, 1000 + ob, 160, R.OWN_SKIN, own_p(t), "own")
    if props: props(c, t)
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    if own_arms: own_arms(c, t)
    else:
        for sx, hx in ((230, 170), (370, 395)):
            R.draw_arm(c, sx, 1250, (sx + hx) / 2, 1300, hx, 1345, R.OWN_SKIN)
    if cust_arm: cust_arm(c, t)
    else: R.draw_arm(c, 720, 1250, 690, 1300, 700, 1340 + 5 * math.sin(t * 2), R.CUST_SKIN)
    c.restore()

def own_face(t, **kw):
    p = dict(t=t, look=0.6, brow=0.0, lid=0.0, pupil=1.0, twitch=0, smile=0.3, mouth=R.mouth_amt("own", t))
    p.update(kw); p["lid"] = max(p["lid"], R.blink(t, 0.0)); p["raise"] = 0
    return p

def cust_face(t, **kw):
    p = dict(t=t, look=-0.6, brow=-0.4, raise_=0.6, lid=0, pupil=1.2, mouth=R.mouth_amt("cust", t), smile=0.9)
    p.update(kw); p["lid"] = max(p["lid"], R.blink(t, 0.7)); p["raise"] = p.pop("raise_")
    return p

# ---------------- fish room
OX, KX = 330, 770
CUST_DX = None   # optional: function of t that shifts the customer sideways in the fish room
TIP_TAGS = [ln[4] for ln in R.SYNC["lines"] if ln[4] and ln[4][0] == "t" and ln[4][1:].isdigit()]

def room_chars(c, t, cust_extra=None):
    r_o, r_c = 150, 145
    ox, om = R.walk_x(t, -220, OX, TSW, 1.4)
    kx, km = R.walk_x(t, -520, KX, TSW + 0.15, 1.6)
    if CUST_DX: kx += CUST_DX(t)
    oy = 930 + V.CHAR_DY - (abs(math.sin(t * 13)) * 12 if om else 4 * math.sin(t * 1.8))
    nod = 10 * max(0.0, math.sin(t * 5)) if (R.talking("own", t) and S(TIP_TAGS[0]) < t < E(TIP_TAGS[-1])) else 0
    ky = 935 + V.CHAR_DY - (abs(math.sin(t * 13 + 1)) * 12 if km else 4 * math.sin(t * 1.6 + 1)) + nod
    R.draw_fullbody(c, kx, ky, r_c, (0.85, 0.3, 0.35), t + 0.3, km)
    R.draw_fullbody(c, ox, oy, r_o, (0.95, 0.95, 0.92), t, om, apron=True)
    op = dict(t=t, look=0.45, brow=0.1, lid=0.15, pupil=1.0, twitch=0, smile=0.35, mouth=R.mouth_amt("own", t))
    if R.talking("cust", t): op["look"] = 0.7
    if t > S("recap") - 0.2: op.update(smile=1.0, brow=-0.3, pupil=1.35, look=0.6)
    if om: op.update(look=0.7, mouth=0)
    op["lid"] = max(op["lid"], R.blink(t, 0.0)); op["raise"] = 0
    cp = dict(t=t, look=-0.6, brow=-0.4, raise_=0.6, lid=0, pupil=1.15, mouth=R.mouth_amt("cust", t), smile=0.7)
    if S(TIP_TAGS[0]) - 0.3 < t < E(TIP_TAGS[0]) + 0.3: cp.update(look=-0.2, look_y=-0.5, raise_=1.3, pupil=1.4, smile=0.2)
    if t > S("recap") - 0.2: cp.update(smile=1.0, raise_=1.0, pupil=1.3)
    if cust_extra: cust_extra(t, cp)
    if km: cp["look"] = 0.3
    cp["lid"] = max(cp["lid"], R.blink(t, 0.7)); cp["raise"] = cp.pop("raise_")
    R.draw_head(c, kx, ky, r_c, R.CUST_SKIN, cp, "cust")
    R.draw_head(c, ox, oy, r_o, R.OWN_SKIN, op, "own")
    explaining = any(S(k) - 0.2 < t < E(k) + 0.3 for k in TIP_TAGS)
    point = 1.0 if explaining else 0.0
    sy = oy + r_o + 75; sw = math.sin(t * 13) * 30 if om else 0
    R.draw_arm(c, ox - 40, sy, ox - 75 - sw, sy + 110, ox - 70 - sw * 1.5, sy + 220, R.OWN_SKIN)
    hx = lerp(ox + 70 + sw, ox + 175, point); hy = lerp(sy + 220, sy - 70 + 8 * math.sin(t * 4), point)
    R.draw_arm(c, ox + 40, sy, lerp(ox + 75, ox + 150, point), lerp(sy + 110, sy + 40, point), hx, hy, R.OWN_SKIN, finger=point > 0.5)
    csy = ky + r_c + 75
    if t > S("recap") - 0.1:   # customer cheers with both arms up
        bob = 15 * math.sin(t * 9)
        R.draw_arm(c, kx - 40, csy, kx - 110, csy - 60, kx - 120, csy - 170 + bob, R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 110, csy - 60, kx + 120, csy - 170 - bob, R.CUST_SKIN)
    else:
        R.draw_arm(c, kx - 40, csy, kx - 70, csy + 110, kx - 70, csy + 220, R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 70, csy + 110, kx + 70, csy + 220, R.CUST_SKIN)

def camera2(t):
    s = 1.2 + 0.06 * ease((t - TSW) / 8); cx, cy = 540, V.ROOM_CY
    return s, cx, cy

def location_tag(c, t):
    if NO_TEXT: return
    a0, a1 = TSW + 0.4, S(TIP_TAGS[0]) + 0.1
    if not (a0 < t < a1): return
    k = ease((t - a0) / 0.2) * (1 - ease((t - a1 + 0.2) / 0.2))
    c.save(); c.translate(540, 400); c.scale(k, k)
    c.select_font_face("Anton"); c.set_font_size(80); txt = "THE FISH ROOM"
    te = c.text_extents(txt); bw = te.width + 80
    rrect(c, -bw / 2, -65, bw, 130, 65); c.set_source_rgb(*GREEN); c.fill_preserve()
    c.set_source_rgb(1, 1, 1); c.set_line_width(6); c.stroke()
    c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.show_text(txt)
    c.restore()

def tip_cards(c, t, cards):
    """cards: list of (header, text, icon) for each tip tag in order, plus the recap card last."""
    tags = TIP_TAGS + ["recap"]
    for i, (hdr, txt, icon) in enumerate(cards):
        a = S(tags[i]) + 0.2
        b = (S(tags[i + 1]) - 0.1) if i + 1 < len(tags) else S("outro") - 0.6
        V.card(c, t, a, b, hdr, txt, icon)

def run(part1, alert, cards, room_props=None, room_front=None):
    R.load_logo(ASSETS + "/logo.png")
    bg1 = V.bg_from_photo(ASSETS + "/shop_cartoon.png")
    room = V.static_room(); layers = V.tank_layers()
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
        if t < TSW:
            part1(c, t, bg1)
        else:
            s, cx, cy = camera2(t)
            c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
            c.set_source_surface(room, 0, 0); c.paint()
            V.room_small_tanks(c, t); V.draw_tank(c, t, layers)
            if room_props: room_props(c, t)
            room_chars(c, t)
            if room_front: room_front(c, t)
            c.restore()
        rg = cairo.RadialGradient(540, 960, 500, 540, 960, 1250)
        rg.add_color_stop_rgba(0, 0, 0, 0, 0); rg.add_color_stop_rgba(1, 0, 0, 0, 0.4)
        c.set_source(rg); c.paint()
        R.draw_wipe(c, t)
        covered = V.outro(c, t) if t >= TSW else False
        if not covered:
            R.draw_title(c)
            a_tag, hdr, txt = alert
            V.card(c, t, S(a_tag) + 0.1, TSW - 0.3, hdr, txt, "!", RED)
            if t >= TSW and t < S("outro") - 0.7:
                location_tag(c, t)
                tip_cards(c, t, cards)
        if not (t >= S("outro") - 0.2):
            R.draw_caption(c, t)
        surf.flush()
        if ONLY:
            Image.frombuffer("RGBA", (W, H), bytes(surf.get_data()), "raw", "BGRA", 0, 1).convert("RGB").resize((1080, 1920) if os.environ.get("FULL_FRAMES") else (360, 640)).save(f"fr_{f}.png")
        else:
            proc.stdin.write(bytes(surf.get_data()))
    if proc:
        proc.stdin.close(); proc.wait()


# ---------------- extra counter-scene helpers (gasping / mixing / heater / stressed / lid / pickfish)
def heart(c, x, y, s, col=(0.95, 0.25, 0.4), a=1.0):
    c.save(); c.translate(x, y); c.scale(s, s)
    c.move_to(0, 12); c.curve_to(-30, -8, -18, -34, 0, -18); c.curve_to(18, -34, 30, -8, 0, 12); c.close_path()
    c.set_source_rgba(*col, a); c.fill_preserve(); c.set_source_rgba(0, 0, 0, a); c.set_line_width(3 / max(s, 0.3)); c.stroke()
    c.restore()

def pop_label(c, t, a, b, txt, x, y, fs=70, col=(1, 0.87, 0.15), rot=-0.08):
    if NO_TEXT or not (a < t < b): return
    k = ease((t - a) / 0.15) * (1 - ease((t - b + 0.2) / 0.2)); k = k * (1 + 0.15 * math.sin(min(1, (t - a) / 0.3) * 3.14))
    c.save(); c.translate(x, y); c.rotate(rot); c.scale(k, k); label(c, txt, 0, 0, fs, col, 10); c.restore()

def rect_tank(c, t, x, y, w, h, inside=None, murk=0.0, lid=0.0):
    """open-top glass tank on the counter; inside(c, t, wy) draws the fish clipped to the water"""
    wy = y + 22
    c.save(); c.rectangle(x, y, w, h); c.clip()
    g = cairo.LinearGradient(0, y, 0, y + h)
    g.add_color_stop_rgba(0, 0.6, 0.88, 0.96, 0.9); g.add_color_stop_rgba(1, 0.15, 0.5, 0.65, 0.95)
    c.set_source(g); c.rectangle(x, wy, w, h); c.fill()
    c.set_source_rgb(0.65, 0.55, 0.42); c.rectangle(x, y + h - 30, w, 30); c.fill()
    rnd = random.Random(2)
    for i in range(18):
        c.set_source_rgb(*rnd.choice([(0.55, 0.45, 0.35), (0.75, 0.65, 0.5), (0.45, 0.4, 0.38)]))
        c.arc(x + rnd.random() * w, y + h - 24 + rnd.random() * 14, 6 + rnd.random() * 5, 0, 6.28); c.fill()
    if inside: inside(c, t, wy)
    c.restore()
    c.set_source_rgba(1, 1, 1, 0.3); c.set_line_width(10)
    c.move_to(x + 22, y + 40); c.line_to(x + 22, y + h - 50); c.stroke()
    c.set_source_rgb(*INK); c.set_line_width(7); c.rectangle(x, y, w, h); c.stroke()
    c.set_source_rgb(0.15, 0.15, 0.18); c.rectangle(x - 6, y + h - 8, w + 12, 14); c.fill()
    if lid > 0:   # glass lid dropping onto the top
        ly = y - 12 - 260 * (1 - lid)
        c.set_source_rgba(0.75, 0.9, 1, 0.85); c.rectangle(x - 10, ly, w + 20, 14); c.fill_preserve()
        c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
        c.set_source_rgb(0.2, 0.2, 0.22); rrect(c, x + w / 2 - 30, ly - 12, 60, 14, 5); c.fill()

# ================= mixing: tiny guppies dropped in with a big flowerhorn (wearing a napkin bib) -> GULP
GUP = [dict(col=(1, 0.5, 0.1), tail=(0.3, 0.6, 1), ph=0.4, land=0.9), dict(col=(1, 0.85, 0.2), tail=(1, 0.3, 0.5), ph=2.2, land=1.1),
       dict(col=(0.6, 0.9, 1), tail=(1, 0.6, 0.1), ph=4.0, land=1.3)]
GULP_T = None
def gulp_t(): return E("react") + 0.05

def gup_pos(t, i):
    cx, cy, r = BOWL; g = GUP[i]
    x = cx + 70 * math.sin(t * 1.3 + g["ph"]); y = cy - 30 + 28 * math.sin(t * 0.9 + g["ph"])
    if t < g["land"]: return cx + 20 + i * 15, keyed(t, [(0.3, cy - r - 120), (g["land"], y)])
    if t > gulp_t() - 1.2 and i != 0:   # the other two flee to the far side
        k = ease((t - gulp_t() + 1.2) / 0.5); x = lerp(x, cx + 75 * (1 if i == 1 else 0.8), k); y = lerp(y, cy - 40 + i * 30, k)
    return x, y

def fh_base(t):
    cx, cy, r = BOWL
    return cx - 25 + 30 * math.sin(t * 0.6), cy + 25 + 6 * math.sin(t * 1.1)

def fh_pos(t):
    g = gulp_t(); bx, by = fh_base(t)
    if g - 0.5 < t < g + 0.8:
        tx, ty = gup_pos(g, 0)
        k = ease((t - g + 0.5) / 0.5) if t < g else 1 - ease((t - g) / 0.8)
        return lerp(bx, tx - 40, k), lerp(by, ty, k)
    return bx, by

def guppy(c, x, y, d, g, t):
    c.save(); c.translate(x, y); c.scale(d, 1)
    wag = 0.35 * math.sin(t * 16 + g["ph"])
    c.set_source_rgb(*g["tail"]); c.move_to(-8, 0); c.line_to(-26, -12 - 6 * wag); c.line_to(-26, 12 - 6 * wag); c.close_path(); c.fill()
    c.set_source_rgb(*g["col"]); c.save(); c.scale(1, 0.5); c.arc(0, 0, 11, 0, 6.28); c.restore(); c.fill()
    c.arc(5, -2, 2, 0, 6.28); c.set_source_rgb(0, 0, 0); c.fill()
    c.restore()

def flowerhorn(c, x, y, d, t, mouth=0.0, bib=0.0, cheeks=0.0):
    c.save(); c.translate(x, y); c.scale(d * 1.15, 1.15)
    wag = 0.25 * math.sin(t * 6)
    c.set_source_rgb(0.85, 0.25, 0.3)
    c.move_to(-40, 0); c.line_to(-68, -24 - 8 * wag); c.line_to(-68, 24 - 8 * wag); c.close_path(); c.fill()
    c.save(); c.scale(1, 0.62); c.arc(0, 0, 46 + 6 * cheeks, 0, 6.28); c.restore()
    g = cairo.LinearGradient(0, -30, 0, 30); g.add_color_stop_rgb(0, 0.95, 0.35, 0.35); g.add_color_stop_rgb(1, 0.75, 0.2, 0.45)
    c.set_source(g); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(3); c.stroke()
    c.arc(18, -30, 20, 3.4, 6.4); c.set_source_rgb(0.95, 0.4, 0.45); c.fill_preserve(); c.set_source_rgb(*INK); c.stroke()   # nuchal hump
    c.set_source_rgb(0.1, 0.1, 0.1)
    for i in range(4): c.arc(-22 + i * 11, 2 + (i % 2) * 4, 3.5, 0, 6.28); c.fill()
    c.arc(26, -8, 7, 0, 6.28); c.set_source_rgb(1, 1, 1); c.fill(); c.arc(28, -8, 4, 0, 6.28); c.set_source_rgb(0, 0, 0); c.fill()
    c.set_line_width(4); c.move_to(17, -20); c.line_to(35, -13); c.stroke()   # angry brow
    if mouth > 0.05:
        c.save(); c.translate(44, 6); c.scale(0.7, 1); c.arc(0, 0, 4 + 12 * mouth, 0, 6.28); c.restore(); c.set_source_rgb(0.3, 0.02, 0.05); c.fill()
    else:
        c.move_to(36, 8); c.curve_to(40, 12, 44, 10, 46, 6); c.set_line_width(3); c.stroke()
        tongue = max(0, math.sin(t * 5)) if bib > 0.5 else 0   # licking lips
        if tongue > 0.3: c.arc(44, 10, 4 * tongue, 0, 3.14); c.set_source_rgb(0.95, 0.4, 0.5); c.fill()
    if bib > 0:   # napkin bib
        c.save(); c.translate(30, 14); c.scale(bib, bib)
        c.move_to(-14, 0); c.line_to(14, 0); c.line_to(0, 26); c.close_path()
        c.set_source_rgb(1, 1, 1); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(2.5); c.stroke()
        c.set_source_rgb(0.85, 0.2, 0.2); c.rectangle(-5, 6, 10, 3); c.fill()
        c.restore()
    c.restore()

def mix_inside(c, t, wy):
    g = gulp_t()
    for i in range(3):
        if i == 0 and t > g: continue
        x, y = gup_pos(t, i); d = 1 if math.cos(t * 1.3 + GUP[i]["ph"]) > 0 else -1
        if t > g - 1.2 and i != 0: d = 1
        guppy(c, x, y, d, GUP[i], t)
    x, y = fh_pos(t)
    tx, _ = gup_pos(g, 0)
    d = (1 if tx > x else -1) if g - 0.6 < t < g + 0.1 else (1 if math.cos(t * 0.6) > 0 else -1)
    mouth = keyed(t, [(g - 0.35, 0), (g - 0.1, 1), (g + 0.05, 0)])
    cheeks = keyed(t, [(g, 0), (g + 0.1, 1), (g + 1.5, 1), (g + 2.0, 0)])
    bib = keyed(t, [(1.4, 0), (1.8, 1)])
    flowerhorn(c, x, y, d, t, mouth, bib, cheeks)

def splash_drops(c, t):
    cx, cy, r = BOWL; wy = cy - r * 0.6
    for g in GUP:
        dt = t - g["land"]
        if 0 < dt < 0.5:
            for j in range(5):
                a = -2.6 + j * 0.45; d = 60 * dt / 0.5
                c.set_source_rgba(0.6, 0.88, 1, 1 - dt / 0.5); c.arc(cx + 20 + math.cos(a) * d, wy - 10 + math.sin(a) * d * 1.2 + 80 * dt * dt, 6, 0, 6.28); c.fill()

def bag(c, t):
    if t > 1.6: return
    k = keyed(t, [(0.2, 0), (0.6, 1)])
    c.save(); c.translate(600, 990); c.rotate(-1.2 * k)
    c.move_to(-35, -60); c.line_to(35, -60); c.curve_to(45, 10, 30, 50, 0, 55); c.curve_to(-30, 50, -45, 10, -35, -60); c.close_path()
    c.set_source_rgba(0.75, 0.92, 1, 0.75); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
    c.set_source_rgb(0.95, 0.75, 0.15); c.rectangle(-36, -70, 72, 12); c.fill()
    c.restore()

def hearts_k(t): return keyed(t, [(1.0, 0), (1.4, 1), (S("react"), 1), (S("react") + 0.4, 0)])

def props(c, t):
    bowl_water(c, t, fish=0, inside=mix_inside)
    splash_drops(c, t)
    k = hearts_k(t)
    if k > 0:
        for i, (hx, hy) in enumerate(((430, 1080), (650, 1070), (540, 1045))):
            heart(c, hx, hy + 6 * math.sin(t * 4 + i), 2.0 * k, a=k)
    g = gulp_t()
    pop_label(c, t, g - 0.05, g + 1.4, "GULP!", 540, 1020, 90, (1, 0.87, 0.15))
    pop_label(c, t, 1.5, S("react") - 0.2, "FRIENDS!", 540, 1000, 56, (1, 1, 1), 0.05)

def cust_arm(c, t):
    if t < 1.6:
        R.draw_arm(c, 720, 1250, 680, 1080, 625, 1000, R.CUST_SKIN); bag(c, t)
    elif S("gulp") - 0.1 < t < E("gulp") + 0.5:   # hands on cheeks
        R.draw_arm(c, 720, 1250, 650, 1170, 700, 1090 + 4 * math.sin(t * 14), R.CUST_SKIN)
    else:
        R.draw_arm(c, 720, 1250, 690, 1300, 700, 1340 + 5 * math.sin(t * 2), R.CUST_SKIN)

def own_p(t):
    kw = {}
    if 1.5 < t < S("react"): kw = dict(look=0.0, look_y=0.4, brow=-0.6, lid=0.4, smile=-0.3)
    if S("react") - 0.1 < t < E("react") + 0.2: kw = dict(look=0.6, brow=0.5, lid=0.55, smile=-0.2)
    if gulp_t() < t < S("follow"): kw = dict(look=0.0, look_y=0.4, brow=0.9, lid=0.0, pupil=0.6, smile=-0.6)
    if t > S("follow"): kw = dict(look=0.5, brow=0.3, lid=0.3, smile=-0.1)
    return own_face(t, **kw)

def cust_p(t):
    kw = dict(smile=1.0, raise_=0.9, look=-0.8, look_y=0.5)
    if S("react") < t < gulp_t(): kw = dict(smile=0.4, raise_=0.8, look=-0.6)
    if gulp_t() < t: kw = dict(look=-0.8, look_y=0.6, raise_=1.2, brow=-0.6, pupil=0.6, smile=-0.8)
    return cust_face(t, **kw)

def cam(t):
    g = gulp_t()
    z = keyed(t, [(0.0, 0.6), (1.2, 0.6), (1.8, 0), (g - 0.8, 0), (g - 0.4, 1), (g + 1.4, 1), (g + 1.8, 0)])
    s = lerp(1.2, 2.2, z); cy = lerp(1010, 1170, z)
    dx, dy = shake(t, g, 0.5, 14)
    return s, 540 + dx, cy + dy

def part1(c, t, bg1):
    counter_scene(c, t, bg1, cam, own_p, cust_p, props=props, cust_arm=cust_arm)

if __name__ == "__main__":
    run(part1, ("gulp", "FRIENDS... OR LUNCH?", "Big fish eat small fish"), [
        ("BIG EATS SMALL", "If it fits in the mouth, it's food", "1"),
        ("TEMPER", "Keep aggressive fish away from calm, slow fish", "2"),
        ("ADULT SIZE", "Check how big every fish will grow, not just today", "3"),
        ("NOT SURE?", "Ask us before you mix them", "4"),
        ("ORDER MATTERS", "Peaceful first, bossy last", "5"),
        ("WATCH THEM", "Chasing or torn fins = trouble", "6"),
        ("BACKUP PLAN", "A spare tank to separate them", "7"),
        ("REMEMBER", "Similar size, similar temper", "+"),
    ])
