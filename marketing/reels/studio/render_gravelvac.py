"""Gravel vacuum reel (New Year): "my tank looks clean!" until the siphon pulls brown gunk out of the gravel -> fish room tips -> "Happy New Year" outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_gravelvac.py OUT.mp4 [frames,csv]"""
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

# ================= gravelvac: "new year, clean tank" ... until the siphon pulls brown gunk out of the gravel
V.outro = outro_with("Happy New Year!")
_CF = random.Random(9)
CONF = [dict(x=_CF.uniform(0, 1080), sp=_CF.uniform(180, 320), ph=_CF.uniform(0, 1), col=_CF.choice([(1, 0.85, 0.2), (0.95, 0.3, 0.4), (0.3, 0.8, 1), (0.4, 0.9, 0.4), (0.8, 0.5, 1)]), rot=_CF.uniform(0, 6)) for _ in range(70)]

def confetti(c, t, a, b, y0=0, y1=1920):
    if not (a < t < b): return
    for f in CONF:
        y = y0 + ((t - a) * f["sp"] + f["ph"] * (y1 - y0)) % (y1 - y0)
        c.save(); c.translate(f["x"] + 20 * math.sin(t * 3 + f["rot"]), y); c.rotate(t * 4 + f["rot"])
        c.set_source_rgb(*f["col"]); c.rectangle(-9, -5, 18, 10); c.fill(); c.restore()

TUBE_X = TK[0] + 95
GBOT = TK[1] + TK[3]
def tube_in(t): return keyed(t, [(S("why") + 0.3, 0), (S("why") + 1.1, 1)]) if t < TSW else 0.0
def suck(t): return keyed(t, [(S("why") + 1.2, 0), (S("why") + 1.6, 1)]) if t < TSW else 0.0
def tube_tip(t): return lerp(TK[1] - 90, GBOT - 12, tube_in(t))
_GK = random.Random(14)
GUNK = [dict(dx=_GK.uniform(-1, 1), ph=_GK.uniform(0, 1), r=_GK.uniform(8, 16), hy=_GK.uniform(40, 130)) for _ in range(75)]

def peek_puff(t):   # early hint: a fish nudges the gravel and a little brown puff comes up
    return keyed(t, [(1.4, 0), (1.7, 1), (3.4, 1), (4.2, 0)])

def inside(c, t):
    x, y, w, h = TK
    # gunk hidden between the pebbles (always there, just hard to see)
    rnd = random.Random(2)
    for i in range(45):
        c.arc(x + rnd.random() * w, GBOT - 4 - rnd.random() * (GRAVEL_H - 6), 2 + rnd.random() * 3, 0, 6.28)
        c.set_source_rgba(0.35, 0.22, 0.08, 0.55); c.fill()
    p = peek_puff(t)
    if p > 0:
        px = x + w * 0.72
        for i in range(8):
            u = ((t - 1.4) * 0.6 + i / 8) % 1
            c.arc(px + 20 * math.sin(i * 2.1 + t), GBOT - GRAVEL_H - u * 70, 7 + 8 * u, 0, 6.28)
            c.set_source_rgba(0.42, 0.28, 0.1, 0.7 * p * (1 - u)); c.fill()
    s = suck(t)
    if s > 0:   # brown cloud stirred up around the tube, pulled into it
        tip = tube_tip(t)
        for g in GUNK:
            u = (t * 0.9 + g["ph"]) % 1
            gx = TUBE_X + g["dx"] * 120 * (1 - u); gy = GBOT - 10 - math.sin(u * math.pi) * g["hy"]
            c.arc(gx, gy, g["r"] * (1 - 0.5 * u), 0, 6.28); c.set_source_rgba(0.4, 0.26, 0.1, 0.8 * s); c.fill()
        c.set_source_rgba(0.4, 0.28, 0.1, 0.45 * s); c.rectangle(x, GBOT - GRAVEL_H - 90, w, GRAVEL_H + 90); c.fill()

def fish_fn(i, f, t):
    fx, fy, d = tank_fish_pos(i, f, t)
    if i == 1:   # the nosy fish that pokes the gravel early on
        k = keyed(t, [(0.6, 0), (1.2, 1), (3.6, 1), (4.3, 0)])
        fx = lerp(fx, TK[0] + TK[2] * 0.72 - 25, k); fy = lerp(fy, GBOT - GRAVEL_H - 14, k); d = 1 if k > 0.5 else d
    s = suck(t)
    if s > 0:   # everyone flees the dirt cloud
        fx = lerp(fx, TK[0] + TK[2] - 40 - i * 10, s * 0.8); fy = lerp(fy, TK[1] + 50 + i * 18, s * 0.8)
    return fx, fy, d

def fish_extra(c, i, fx, fy, d, t):
    if i == 1 and peek_puff(t) > 0.5:
        label(c, "?!", fx, fy - 35, 30, (1, 0.9, 0.2), 5)

def hose_back(c, t):
    """bucket + hose behind the counter and the heads (so nothing covers a face)."""
    if tube_in(t) <= 0 and t < S("why"): return
    s = suck(t); top = tube_tip(t) - 210
    c.save(); c.translate(560, 1335); c.scale(0.9, 0.9)
    V.bucket(c, 0, 0, 0, 0.15 + 0.7 * keyed(t, [(S("why") + 1.6, 0), (TSW, 1)]), label="",
             body_col=(0.45, 0.45, 0.48), water=(0.42, 0.28, 0.1, 0.95), rim=(0.35, 0.35, 0.38))
    c.restore()
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    c.move_to(TUBE_X, top); c.curve_to(TUBE_X, top - 110, 560, top - 110, 560, 1335 - 0.9 * 150)
    c.set_source_rgb(*INK); c.set_line_width(20); c.stroke_preserve()
    c.set_source_rgb(lerp(0.75, 0.45, s), lerp(0.9, 0.3, s), lerp(0.95, 0.12, s)); c.set_line_width(12); c.stroke()

def tube_and_bucket(c, t):
    if tube_in(t) <= 0 and t < S("why"): return
    tip = tube_tip(t); top = tip - 210
    s = suck(t)
    rrect(c, TUBE_X - 16, top, 32, tip - top, 8)
    c.set_source_rgba(lerp(0.8, 0.45, s), lerp(0.95, 0.3, s), lerp(1, 0.12, s), 0.75); c.fill_preserve()
    c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
    if s > 0:   # gunk rushing up the tube
        for i in range(10):
            u = (t * 1.6 + i / 10) % 1
            c.arc(TUBE_X + 5 * math.sin(i * 3), tip - u * (tip - top), 6, 0, 6.28); c.set_source_rgba(0.3, 0.18, 0.05, s); c.fill()

def party_hat(c, t):
    if t > TSW: return
    cb = 4 * math.sin(t * 1.6 + 1)
    c.save(); c.translate(835, 870 + cb); c.rotate(0.35)
    c.move_to(-60, 0); c.line_to(0, -150); c.line_to(60, 0); c.close_path()
    c.set_source_rgb(0.2, 0.5, 0.95); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
    for k, col in enumerate(((1, 0.85, 0.2), (0.95, 0.3, 0.4))):
        c.move_to(-40 + k * 20, -50 - k * 45); c.line_to(40 - k * 20, -50 - k * 45)
    c.set_source_rgb(1, 0.85, 0.2); c.set_line_width(10); c.stroke()
    c.arc(0, -155, 16, 0, 6.28); c.set_source_rgb(0.95, 0.3, 0.4); c.fill()
    c.restore()

def props(c, t):
    counter_tank(c, t, fish_fn=fish_fn, fish_extra=fish_extra, inside=inside)
    tube_and_bucket(c, t)
    party_hat(c, t)
    # sparkles on the "clean" tank while she brags
    if t < S("react"):
        for k, (sx, sy) in enumerate(((TK[0] + 40, TK[1] + 30), (TK[0] + TK[2] - 30, TK[1] + 60), (TK[0] + 170, TK[1] - 20))):
            a = 0.5 + 0.5 * math.sin(t * 6 + k * 2)
            c.save(); c.translate(sx, sy); c.scale(a, a); c.set_source_rgb(1, 1, 0.7)
            c.move_to(0, -22); c.line_to(6, -6); c.line_to(22, 0); c.line_to(6, 6); c.line_to(0, 22); c.line_to(-6, 6); c.line_to(-22, 0); c.line_to(-6, -6); c.close_path(); c.fill()
            c.restore()
    if t > S("gross") - 0.2:
        stink(c, t, TK[0] + TK[2] / 2, TK[1])

def own_arms(c, t):
    R.draw_arm(c, 230, 1250, 200, 1300, 170, 1345, R.OWN_SKIN)
    k = tube_in(t) if t > S("why") else 0.0
    if k > 0 or t > S("why") + 1.1:
        hx, hy = TUBE_X, tube_tip(t) - 170
        R.draw_arm(c, 370, 1250, lerp(395, 410, k), lerp(1300, 1150, k), lerp(395, hx, k), lerp(1345, hy, k), R.OWN_SKIN)
    else:
        R.draw_arm(c, 370, 1250, 382, 1300, 395, 1345, R.OWN_SKIN)

def own_p(t):
    kw = {}
    if S("react") - 0.1 < t < E("react") + 0.2: kw = dict(look=0.4, look_y=0.6, brow=0.4, lid=0.45, smile=-0.1)
    if S("q2") < t < S("why"): kw = dict(look=0.6, brow=0.3, lid=0.3, smile=0.2)
    if S("why") - 0.1 < t < S("gross"): kw = dict(look=0.3, look_y=0.6, brow=-0.2, lid=0.2, smile=0.6)
    if t > S("gross"): kw = dict(look=0.6, brow=0.2, smile=0.2)
    return own_face(t, **kw)

def cust_p(t):
    kw = dict(smile=1.0, raise_=1.0, look=-0.5, pupil=1.3)
    if S("react") < t < S("why"): kw = dict(look=-0.7, brow=-0.6, raise_=0.8, pupil=1.1, smile=0.0)
    if S("why") < t < S("gross"): kw = dict(look=-0.6, look_y=0.6, raise_=0.9, pupil=1.0, smile=-0.1)
    if t > S("gross") - 0.1: kw = dict(look=-0.6, look_y=0.6, raise_=1.1, brow=-0.6, pupil=0.7, smile=-0.8, mouth=max(R.mouth_amt("cust", t), 0.3))
    return cust_face(t, **kw)

def cam(t):
    z = keyed(t, [(S("why") + 0.6, 0), (S("why") + 1.0, 1), (E("gross") + 0.2, 1), (E("gross") + 0.6, 0)])
    s = lerp(1.2, 1.75, z); cx = lerp(540, 480, z); cy = lerp(1010, 1150, z)
    dx, dy = shake(t, S("gross"), 0.5, 12)
    return s, cx + dx, cy + dy

def part1(c, t, bg1):
    counter_scene(c, t, bg1, cam, own_p, cust_p, props_back=hose_back, props=props, own_arms=own_arms)
    confetti(c, t, 0, S("react") - 0.3)

# fish room: a little demo tank with a siphon in the gravel; tip 3 marks one section of gravel
IT = (590, 1560, 330, 210)
def room_front(c, t):
    a = S("t1") + 0.2; b = S("recap") - 0.1
    if not (a < t < b): return
    k = ease((t - a) / 0.4) * (1 - ease((t - b + 0.3) / 0.3))
    cx, cy, w, h = IT
    c.save(); c.translate(cx, cy); c.scale(k, k); c.translate(-cx, -cy)
    inset_tank(c, cx, cy, w, h, t)
    gb = cy + h / 2
    if t > S("t3") - 0.1:   # this week's section
        c.set_source_rgba(1, 0.9, 0.2, 0.9); c.set_line_width(6); c.set_dash([14, 10])
        c.rectangle(cx - w / 2 + 6, gb - 30, w / 3, 28); c.stroke(); c.set_dash([])
    # siphon pushing in and out of the gravel
    tx = cx - w / 2 + 6 + w / 6
    push = 0.5 + 0.5 * math.sin(t * 3)
    tip = gb - 6 - 22 * (1 - push)
    rrect(c, tx - 13, tip - 230, 26, 230, 7); c.set_source_rgba(0.5, 0.35, 0.15, 0.75); c.fill_preserve()
    c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
    for i in range(8):
        u = (t * 1.5 + i / 8) % 1
        c.arc(tx + 3 * math.sin(i * 3), tip - u * 230, 5, 0, 6.28); c.set_source_rgb(0.3, 0.18, 0.05); c.fill()
    c.restore()

def room_confetti(c, t):
    room_front(c, t)
    if t > S("recap") - 0.1:
        c.save(); c.identity_matrix(); confetti(c, t, S("recap") - 0.1, 99); c.restore()

if __name__ == "__main__":
    run(part1, ("gross", "HIDDEN DIRT", "Old food and fish waste hide in the gravel"), [
        ("GRAVEL VACUUM", "A siphon tube, when you do your water change", "1"),
        ("HOW IT WORKS", "Dirt gets sucked out, gravel falls back", "2"),
        ("ONE SECTION A WEEK", "So you don't disturb everything at once", "3"),
        ("PLANTED TANK?", "Stay shallow around roots", "4"),
        ("START IT SAFELY", "Use a bulb, not your mouth", "5"),
        ("TOO MUCH GUNK?", "You may be overfeeding", "6"),
        ("NEW YEAR", "Clean gravel, happy fish!", "+"),
    ], room_front=room_confetti)
