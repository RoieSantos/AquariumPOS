"""Aquarium lights reel: the customer keeps the light on day and night and the tank glows green with algae -> fish room tips (6-8 hours, darkness to rest, timer and no direct sun) -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_lights.py OUT.mp4 [frames,csv]"""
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


# ---------------- small glass tank on the counter
TK = (375, 1130, 330, 200)   # x, y, w, h (world coords; sits on the counter, between the two heads)
_TF = random.Random(21)
TFISH = [dict(col=col, ph=_TF.uniform(0, 6.28), sz=_TF.uniform(15, 19), y=_TF.uniform(0.2, 0.65)) for col in
         [(1, 0.5, 0.1), (0.3, 0.8, 1), (1, 0.85, 0.2), (0.95, 0.3, 0.4)]]
_PB = random.Random(3)
PEBBLES = [(_PB.uniform(0, 1), _PB.uniform(0, 1), _PB.uniform(4, 8), _PB.choice([(0.78, 0.68, 0.5), (0.6, 0.52, 0.4), (0.88, 0.82, 0.7), (0.5, 0.45, 0.38)])) for _ in range(90)]
GRAVEL_H = 30

def tank_fish_pos(i, f, t, speed=1.0):
    x, y, w, h = TK
    fx = x + w / 2 + (w / 2 - 45) * math.sin(t * 0.7 * speed + f["ph"])
    fy = y + 32 + f["y"] * (h - 80) + 8 * math.sin(t * 1.1 + f["ph"])
    d = 1 if math.cos(t * 0.7 * speed + f["ph"]) > 0 else -1
    return fx, fy, d

def counter_tank(c, t, top=(0.55, 0.88, 0.95), bot=(0.12, 0.5, 0.65), fish=4, fish_fn=None, fish_extra=None,
                 fish_alpha=1.0, gravel=True, inside=None, haze=None):
    """haze=(r,g,b,a): a cloudy layer drawn over the fish."""
    x, y, w, h = TK
    c.save(); c.rectangle(x, y, w, h); c.clip()
    g = cairo.LinearGradient(0, y, 0, y + h)
    g.add_color_stop_rgba(0, *top, 0.92); g.add_color_stop_rgba(1, *bot, 0.95)
    c.set_source(g); c.rectangle(x, y + 14, w, h); c.fill()
    if gravel:
        gy = y + h - GRAVEL_H
        c.set_source_rgb(0.62, 0.55, 0.43); c.rectangle(x, gy, w, GRAVEL_H); c.fill()
        for px, py, r, col in PEBBLES:
            c.arc(x + px * w, gy + 4 + py * (GRAVEL_H - 6), r, 0, 6.28); c.set_source_rgb(*col); c.fill()
    for i, f in enumerate(TFISH[:fish]):
        fx, fy, d = (fish_fn or tank_fish_pos)(i, f, t)
        if fish_alpha < 1: c.push_group()
        draw_fish_at(c, fx, fy, d, f, 1.0, t)
        if fish_extra: fish_extra(c, i, fx, fy, d, t)
        if fish_alpha < 1: c.pop_group_to_source(); c.paint_with_alpha(fish_alpha)
    if inside: inside(c, t)
    if haze:
        c.set_source_rgba(*haze); c.rectangle(x, y + 14, w, h); c.fill()
    c.restore()
    # surface line, glass, top brace, glare
    c.set_source_rgba(1, 1, 1, 0.6); c.set_line_width(3); c.move_to(x + 4, y + 15); c.line_to(x + w - 4, y + 15); c.stroke()
    c.set_source_rgb(*INK); c.set_line_width(6); c.rectangle(x, y, w, h); c.stroke()
    c.rectangle(x - 4, y - 4, w + 8, 12); c.fill()
    c.set_source_rgba(1, 1, 1, 0.3); c.set_line_width(9)
    c.move_to(x + 25, y + h - 20); c.line_to(x + 70, y + 30); c.stroke()
    c.set_line_width(5); c.move_to(x + 48, y + h - 20); c.line_to(x + 88, y + 40); c.stroke()

def inset_tank(c, cx, cy, w, h, t, murk=0.0, fish=3):
    """A small tank drawn in the fish-room foreground (world coords), used for the tip demos."""
    c.save(); c.rectangle(cx - w / 2, cy - h / 2, w, h); c.clip()
    g = cairo.LinearGradient(0, cy - h / 2, 0, cy + h / 2)
    g.add_color_stop_rgba(0, 0.55, 0.88, 0.95, 0.95); g.add_color_stop_rgba(1, 0.12, 0.5, 0.65, 0.97)
    c.set_source(g); c.rectangle(cx - w / 2, cy - h / 2 + 12, w, h); c.fill()
    c.set_source_rgb(0.62, 0.55, 0.43); c.rectangle(cx - w / 2, cy + h / 2 - 22, w, 22); c.fill()
    for i, f in enumerate(TFISH[:fish]):
        fx = cx + (w / 2 - 40) * math.sin(t * 0.7 + f["ph"]); fy = cy - h / 4 + f["y"] * h * 0.5
        draw_fish_at(c, fx, fy, 1 if math.cos(t * 0.7 + f["ph"]) > 0 else -1, f, 1.0, t)
    if murk > 0.01:
        c.set_source_rgba(0.88, 0.8, 0.66, 0.85 * murk); c.rectangle(cx - w / 2, cy - h / 2 + 12, w, h); c.fill()
    c.restore()
    c.set_source_rgb(*INK); c.set_line_width(6); c.rectangle(cx - w / 2, cy - h / 2, w, h); c.stroke()
    c.rectangle(cx - w / 2 - 4, cy - h / 2 - 4, w + 8, 12); c.fill()

def pop_k(t, a, b, dur=0.3):
    return ease((t - a) / dur) * (1 - ease((t - b + dur) / dur)) if a < t < b else 0.0

def outro_with(top_line):
    """V.outro with a different first line (e.g. 'Happy New Year!')."""
    import inspect, textwrap
    src = textwrap.dedent(inspect.getsource(V.outro)).replace('"Want more tips like this?"', repr(top_line))
    ns = dict(V.__dict__); exec(src, ns)
    return ns["outro"]

# ================= lights: a neon-green tank with the light blazing day and night
def night(t):
    if t >= TSW: return 0.0
    if S("q2") < t < E("q2") + 0.2:   # day/night flashing by while the light never goes off
        return 0.6 * (0.5 + 0.5 * math.cos(2 * math.pi * (t - S("q2")) / 1.1))
    return 0.6 * (1 - keyed(t, [(TSW - 0.8, 0), (TSW - 0.2, 1)]))

def sunglasses(c, i, fx, fy, d, t):
    f = TFISH[i]; ex = fx + d * f["sz"] * 0.45; ey = fy - f["sz"] * 0.12
    c.set_source_rgb(0.05, 0.05, 0.05); rrect(c, ex - 9, ey - 6, 18, 11, 4); c.fill()
    c.set_line_width(3); c.move_to(ex - d * 9, ey - 3); c.line_to(ex - d * 20, ey - 5); c.stroke()

def algae(c, t):
    x, y, w, h = TK
    rnd = random.Random(12)
    for i in range(26):   # fuzzy green blotches on the glass
        bx = x + rnd.random() * w; by = y + 20 + rnd.random() * (h - 50); r = 10 + rnd.random() * 22
        c.arc(bx, by, r, 0, 6.28); c.set_source_rgba(0.2, 0.55, 0.1, 0.35); c.fill()
    for i in range(9):    # hanging strands
        sx = x + 15 + i * (w - 30) / 8; ln = 30 + (i * 37) % 60
        c.move_to(sx, y + 14); c.curve_to(sx + 8 * math.sin(t * 2 + i), y + 14 + ln * 0.5, sx - 8, y + 14 + ln * 0.8, sx + 5 * math.sin(t * 2 + i), y + 14 + ln)
        c.set_source_rgba(0.15, 0.45, 0.08, 0.8); c.set_line_width(5); c.stroke()
    # light rays from the lamp
    for k in range(5):
        x0 = x + 30 + k * (w - 60) / 4
        c.move_to(x0 - 10, y + 10); c.line_to(x0 + 10, y + 10); c.line_to(x0 + 35, y + h); c.line_to(x0 - 35, y + h); c.close_path()
        c.set_source_rgba(1, 1, 0.6, 0.12 + 0.04 * math.sin(t * 5 + k)); c.fill()

def lamp(c, t):
    x, y, w, h = TK
    g = cairo.RadialGradient(x + w / 2, y + h / 2, 30, x + w / 2, y + h / 2, 330)
    g.add_color_stop_rgba(0, 0.75, 1, 0.4, 0.45); g.add_color_stop_rgba(1, 0.75, 1, 0.4, 0)
    c.set_source(g); c.arc(x + w / 2, y + h / 2, 330, 0, 6.28); c.fill()
    rrect(c, x - 8, y - 30, w + 16, 24, 8); c.set_source_rgb(0.2, 0.2, 0.22); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
    c.set_source_rgb(1, 1, 0.75); c.rectangle(x + 4, y - 10, w - 8, 7); c.fill()
    for k in range(7):   # blazing rays above the hood
        a = math.pi * (1.15 + k * 0.7 / 6); r0, r1 = 40, 75 + 10 * math.sin(t * 8 + k)
        cx, cy = x + w / 2, y - 20
        c.move_to(cx + r0 * 2.2 * math.cos(a), cy + r0 * math.sin(a)); c.line_to(cx + r1 * 2.2 * math.cos(a), cy + r1 * math.sin(a))
        c.set_source_rgba(1, 0.95, 0.4, 0.9); c.set_line_width(6); c.stroke()

def bright_tank(c, t):
    counter_tank(c, t, top=(0.55, 0.9, 0.35), bot=(0.2, 0.55, 0.15), fish_extra=sunglasses, inside=algae)
    lamp(c, t)

def sky(c, t, n):
    """little window with the sun or the moon"""
    c.save(); c.translate(540, 745)
    rrect(c, -70, -70, 140, 140, 14)
    c.set_source_rgb(lerp(0.55, 0.05, n / 0.6), lerp(0.8, 0.08, n / 0.6), lerp(1, 0.25, n / 0.6)); c.fill_preserve()
    c.set_source_rgb(*INK); c.set_line_width(7); c.stroke()
    c.move_to(0, -70); c.line_to(0, 70); c.move_to(-70, 0); c.line_to(70, 0); c.set_line_width(5); c.stroke()
    if n > 0.3:
        c.arc(-25, -25, 26, 0, 6.28); c.set_source_rgb(1, 0.95, 0.7); c.fill()
        c.arc(-14, -32, 22, 0, 6.28); c.set_source_rgb(0.05, 0.08, 0.25); c.fill()
    else:
        c.arc(-25, -25, 24, 0, 6.28); c.set_source_rgb(1, 0.85, 0.15); c.fill()
    c.restore()

def own_p(t):
    kw = {}
    if S("react") - 0.1 < t < E("react") + 0.2: kw = dict(look=0.5, brow=0.3, lid=0.2, smile=0.0)
    if S("q2") < t < S("why"): kw = dict(look=0.6, brow=0.5, lid=0.35, smile=-0.3)
    if t > S("why"): kw = dict(look=0.5, brow=-0.3, smile=1.0, pupil=1.2)
    return own_face(t, **kw)

def cust_p(t):
    kw = dict(smile=-0.6, raise_=0.4, brow=0.8, look=-0.5, pupil=0.9)
    if S("q2") - 0.1 < t < S("why"): kw = dict(look=-0.6, brow=-0.5, raise_=1.0, pupil=1.3, smile=1.0)
    if t > S("why"): kw = dict(look=-0.7, brow=-0.5, raise_=0.8, smile=-0.2, pupil=0.9)
    return cust_face(t, **kw)

def cam(t):
    z = keyed(t, [(S("react") - 0.3, 0), (S("react"), 1), (E("react") + 0.1, 1), (E("react") + 0.4, 0)])
    zb = keyed(t, [(S("why") + 0.2, 0), (S("why") + 0.6, 1), (S("follow") - 0.2, 1), (S("follow") + 0.1, 0)])
    zz = max(0.6 * z, zb)
    s = lerp(1.2, 1.7, zz); cx = lerp(540, 540, zz); cy = lerp(1010, 1130, zz)
    return s, cx, cy

def part1(c, t, bg1):
    counter_scene(c, t, bg1, cam, own_p, cust_p, props=bright_tank)
    n = night(t)
    c.set_source_rgba(0.02, 0.04, 0.18, n); c.paint()
    s, cx, cy = cam(t)
    c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
    sky(c, t, n)
    bright_tank(c, t)   # the tank keeps glowing in the dark
    c.restore()

# fish room: simple icon panel in the foreground for each tip
def room_front(c, t):
    a = S("t1") + 0.2; b = S("recap") - 0.1
    if not (a < t < b): return
    k = ease((t - a) / 0.4) * (1 - ease((t - b + 0.3) / 0.3))
    c.save(); c.translate(590, 1560); c.scale(k, k)
    rrect(c, -150, -110, 300, 220, 30); c.set_source_rgba(1, 1, 1, 0.95); c.fill_preserve()
    c.set_source_rgb(*GREEN); c.set_line_width(8); c.stroke()
    if t < S("t2") - 0.1:   # clock with the 6-8 hour slice lit
        c.arc(0, 0, 80, 0, 6.28); c.set_source_rgb(1, 1, 1); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(6); c.stroke()
        c.move_to(0, 0); c.arc(0, 0, 74, -math.pi / 2, -math.pi / 2 + 2 * math.pi * 8 / 12 * min(1, (t - S("t1")) / 1.5)); c.close_path()
        c.set_source_rgba(1, 0.85, 0.15, 0.85); c.fill()
        c.set_source_rgb(*INK); c.move_to(0, 0); c.line_to(0, -55); c.set_line_width(6); c.stroke()
    elif t < S("t3") - 0.1:   # moon, sleeping fish, Zzz
        c.set_source_rgb(0.05, 0.08, 0.25); rrect(c, -140, -100, 280, 200, 24); c.fill()
        c.arc(-80, -45, 30, 0, 6.28); c.set_source_rgb(1, 0.95, 0.7); c.fill()
        c.arc(-66, -54, 26, 0, 6.28); c.set_source_rgb(0.05, 0.08, 0.25); c.fill()
        f = dict(col=(1, 0.5, 0.1), ph=0, sz=40)
        c.save(); c.translate(20, 30); c.scale(1, 0.55); c.arc(0, 0, 40, 0, 6.28); c.restore(); c.set_source_rgb(*f["col"]); c.fill()
        c.move_to(-30, 30); c.line_to(-65, 5); c.line_to(-65, 55); c.close_path(); c.fill()
        c.set_source_rgb(0, 0, 0); c.set_line_width(3); c.arc(38, 24, 6, 0.2, 2.9); c.stroke()
        for j in range(3):
            label(c, "Z", 70 + j * 22, -20 - j * 28 - 6 * math.sin(t * 3 + j), 26 + j * 6, (1, 1, 1), 4)
    else:   # plug-in timer + no direct sun
        rrect(c, -125, -60, 110, 130, 14); c.set_source_rgb(0.92, 0.92, 0.95); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
        c.arc(-70, 5, 38, 0, 6.28); c.set_source_rgb(1, 1, 1); c.fill_preserve(); c.set_source_rgb(*INK); c.stroke()
        a_ = (t - S("t3")) * 1.5; c.move_to(-70, 5); c.line_to(-70 + 28 * math.sin(a_), 5 - 28 * math.cos(a_)); c.stroke()
        c.arc(70, 0, 34, 0, 6.28); c.set_source_rgb(1, 0.85, 0.15); c.fill()
        for j in range(8):
            a = j * math.pi / 4; c.move_to(70 + 44 * math.cos(a), 52 * math.sin(a) * 0.85); c.line_to(70 + 58 * math.cos(a), 58 * math.sin(a) * 0.85)
        c.set_line_width(6); c.stroke()
        c.set_source_rgb(0.85, 0.15, 0.15); c.set_line_width(10); c.arc(70, 0, 62, 0, 6.28); c.stroke()
        c.move_to(70 - 44, -44); c.line_to(70 + 44, 44); c.stroke()
    c.restore()

if __name__ == "__main__":
    run(part1, ("why", "ALGAE LOVES LIGHT", "Light on day and night = a green tank"), [
        ("LIGHT TIME", "About 6 to 8 hours a day", "1"),
        ("LET THEM REST", "Fish need darkness, just like us", "2"),
        ("USE A TIMER", "And keep the tank out of direct sunlight", "3"),
        ("CLEAN IT OFF", "Algae scraper, no soap", "4"),
        ("FEED LESS", "Extra food feeds algae too", "5"),
        ("ADD PLANTS", "They compete with algae", "6"),
        ("REMEMBER", "Lights off at night. Less algae!", "+"),
    ], room_front=room_front)
