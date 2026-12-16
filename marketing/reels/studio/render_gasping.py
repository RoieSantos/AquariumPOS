"""Gasping reel (based on render_vacation.py): the fish crowd the surface with open mouths, the customer thinks they want kisses -> fish room tips -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_gasping.py OUT.mp4 [frames,csv]"""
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

# ================= gasping: fish crowd the surface with open mouths; the customer thinks they want kisses
G_FISH = [dict(col=(1, 0.5, 0.1), ph=0.0, sz=24, x=-68), dict(col=(0.3, 0.8, 1), ph=1.3, sz=22, x=-23),
          dict(col=(1, 0.85, 0.2), ph=2.1, sz=23, x=23), dict(col=(0.95, 0.3, 0.4), ph=3.0, sz=22, x=68)]

def mouth_open(t, f): return 0.5 + 0.5 * math.sin(t * 7 + f["ph"] * 2)

def gasp_inside(c, t, wy):
    cx = BOWL[0]
    for f in G_FISH:
        fx = cx + f["x"] + 4 * math.sin(t * 2 + f["ph"]); fy = wy + 40 + 5 * math.sin(t * 5 + f["ph"])
        c.save(); c.translate(fx, fy); c.rotate(-1.35 if f["x"] < 0 else -1.79)
        s = f["sz"]
        c.set_source_rgba(*f["col"], 0.97)
        c.save(); c.scale(1, 0.55); c.arc(0, 0, s, 0, 6.28); c.restore(); c.fill()
        wag = 0.3 * math.sin(t * 12 + f["ph"])
        c.move_to(-s * 0.8, 0); c.line_to(-s * 1.6, -s * (0.5 + wag)); c.line_to(-s * 1.6, s * (0.5 - wag)); c.close_path(); c.fill()
        c.arc(s * 0.4, -s * 0.18, 3, 0, 6.28); c.set_source_rgb(0, 0, 0); c.fill()
        m = mouth_open(t, f)   # open "O" mouth at the nose
        c.save(); c.translate(s * 0.98, 0); c.scale(0.6, 1); c.arc(0, 0, 3 + 4 * m, 0, 6.28); c.restore()
        c.set_source_rgb(0.25, 0.05, 0.05); c.fill()
        c.restore()

def gasp_bubbles(c, t):
    cx, cy, r = BOWL; wy = cy - r * 0.6
    for i, f in enumerate(G_FISH):
        for j in range(2):
            u = (t * 1.2 + j * 0.5 + f["ph"]) % 1
            bx = cx + f["x"] + 6 * math.sin(t * 3 + j); by = wy - 8 - u * 70
            c.set_source_rgba(1, 1, 1, 0.9 * (1 - u)); c.set_line_width(3); c.arc(bx, by, 5 + 4 * u, 0, 6.28); c.stroke()

def hearts_k(t): return keyed(t, [(0.2, 0), (0.6, 1), (S("react") + 0.3, 1), (S("react") + 0.8, 0)])

def hearts(c, t):
    k = hearts_k(t)
    if k <= 0: return
    for i in range(5):
        u = (t * 0.45 + i / 5) % 1
        x = 690 - 150 * u + 35 * math.sin(t * 3 + i); y = 1000 - 200 * u + i * 6
        heart(c, x, y, (1.5 + 0.5 * math.sin(t * 6 + i)) * k * (1 - 0.3 * u), a=k * (1 - 0.7 * u))

def props(c, t):
    bowl_water(c, t, fish=0, inside=gasp_inside)
    gasp_bubbles(c, t)
    hearts(c, t)
    pop_label(c, t, S("react") + 0.1, S("q2") + 0.4, "GASP! GASP!", 505, 1070, 50, (1, 1, 1))

def cust_arm(c, t):
    if t < S("react"):   # hand on cheek, swooning
        R.draw_arm(c, 720, 1250, 640, 1180, 690, 1080 + 5 * math.sin(t * 3), R.CUST_SKIN)
    elif t < E("q2"):     # both hands up in panic
        R.draw_arm(c, 720, 1250, 640, 1150, 650, 1010 + 8 * math.sin(t * 14), R.CUST_SKIN)
    else:
        R.draw_arm(c, 720, 1250, 690, 1300, 700, 1340 + 5 * math.sin(t * 2), R.CUST_SKIN)

def own_p(t):
    kw = {}
    if 0.8 < t < S("react"): kw = dict(look=0.0, look_y=0.4, brow=0.6, pupil=0.7, smile=-0.4)
    if S("react") - 0.1 < t < E("react") + 0.2: kw = dict(look=0.5, brow=0.8, pupil=0.8, smile=-0.6)
    if S("q2") < t: kw = dict(look=0.5, brow=0.3, lid=0.2, smile=0.1)
    return own_face(t, **kw)

def cust_p(t):
    kw = dict(smile=1.0, raise_=1.0, look=-0.8, look_y=0.5, pupil=1.4)
    if S("react") + 0.3 < t < S("q2"): kw = dict(look=-0.7, raise_=1.0, pupil=0.8, smile=-0.2)
    if S("q2") - 0.1 < t: kw = dict(look=-0.6, raise_=1.2, brow=-0.6, pupil=0.7, smile=-0.7)
    return cust_face(t, **kw)

def cam(t):
    z0 = keyed(t, [(0, 1), (1.6, 1), (2.3, 0)])   # open close on the "kissing" fish
    z = keyed(t, [(S("react") - 0.3, 0), (S("react"), 1), (E("react") + 0.1, 1), (E("react") + 0.4, 0)])
    k = max(z0, z)
    s = lerp(1.2, 2.0, k); cy = lerp(1010, 1120, k)
    dx, dy = shake(t, S("q2"), 0.5, 12)
    return s, 540 + dx, cy + dy

def part1(c, t, bg1):
    counter_scene(c, t, bg1, cam, own_p, cust_p, props=props, cust_arm=cust_arm)

def room_front(c, t):
    # an air stone with a column of bubbles for tip 2
    a = S("t2") + 0.2
    if t < a or t > S("outro"): return
    k = ease((t - a) / 0.3); x, y = 540, 1540
    c.save(); c.translate(x, y); c.scale(k, k)
    rrect(c, -50, -20, 100, 40, 14); c.set_source_rgb(0.55, 0.6, 0.65); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
    label(c, "AIR STONE", 0, 55, 30)
    c.restore()
    for i in range(14):
        u = (t * 0.8 + i / 14) % 1
        c.set_source_rgba(1, 1, 1, 0.85 * k * (1 - u)); c.set_line_width(3)
        c.arc(x + 25 * math.sin(i * 2.1 + t * 3), y - 30 - u * 300, 6 + 8 * u, 0, 6.28); c.stroke()

if __name__ == "__main__":
    run(part1, ("react", "NOT KISSING: GASPING!", "They're gasping for air"), [
        ("AT THE SURFACE?", "Mouths open at the top usually = low oxygen", "1"),
        ("MORE AIR", "Add an air stone, keep the filter moving water", "2"),
        ("WHAT LOWERS OXYGEN", "Warm water, too many fish, dirty water", "3"),
        ("FIX IT", "Do a water change, and don't overfeed", "4"),
        ("SURFACE MOVEMENT", "That's where oxygen gets in", "5"),
        ("HOT DAYS", "Warm water holds less oxygen", "6"),
        ("STILL GASPING?", "Message us", "7"),
        ("REMEMBER", "More bubbles, cleaner water", "+"),
    ], room_front=room_front)
