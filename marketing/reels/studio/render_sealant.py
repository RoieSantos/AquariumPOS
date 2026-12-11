"""Sealant / rimless reel: counter ("what's a sealant?") -> fish room showroom: clear vs black sealant, rimless vs
braced, glass thickness example (shop rule) -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_sealant.py OUT.mp4 [seconds,csv]"""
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
R.CAPTION_Y = lambda t: 1720 if t >= R.SYNC["t_swap"] else 1330   # room scene: characters sit lower, captions below them
V.drain_amt = lambda t: 0.0
R.TITLE = R.SYNC.get("title", R.TITLE)
S, E = V.S, V.E
DUR = R.SYNC["dur"]; TSW = R.SYNC["t_swap"]
R.T_SWAP = TSW; V.T_SWAP = TSW
GREEN = V.GREEN

# ---------------- shop scene
TANK = (420, 1150, 240, 180)  # small 2ft tank on the counter (x, y, w, h)

def C0(): return -10.0                      # no cutaway in this reel
def C1(): return -10.0
def DUMP(): return -10.0

def fish(c, x, y, sz, col, d=1, t=0, sweat=False, big=False):
    c.save(); c.translate(x, y); c.scale(d, 1)
    c.set_source_rgb(*col); c.save(); c.scale(1, 0.58 if big else 0.5); c.arc(0, 0, sz, 0, 6.28); c.restore(); c.fill()
    wag = 0.25 * math.sin(t * 12)
    c.move_to(-sz * 0.8, 0); c.line_to(-sz * 1.6, -sz * (0.55 + wag)); c.line_to(-sz * 1.6, sz * (0.55 - wag)); c.close_path(); c.fill()
    if big:   # toothy grin + angry brow
        c.set_source_rgb(1, 1, 1); c.move_to(sz * 0.45, sz * 0.1); c.line_to(sz * 0.95, sz * 0.05); c.line_to(sz * 0.7, sz * 0.25); c.close_path(); c.fill()
        c.set_source_rgb(0, 0, 0); c.set_line_width(4); c.move_to(sz * 0.2, -sz * 0.35); c.line_to(sz * 0.6, -sz * 0.22); c.stroke()
    c.set_source_rgb(0, 0, 0); c.arc(sz * 0.45, -sz * 0.12, max(3, sz * 0.09), 0, 6.28); c.fill()
    if sweat:
        c.set_source_rgba(0.6, 0.85, 1, 0.95); c.arc(sz * 0.2, -sz * 0.7 - 5 * ((t * 2) % 1), 6, 0, 6.28); c.fill()
    c.restore()

def bag(c, x, y, s, t, ang=0.0, inside=True):
    c.save(); c.translate(x, y); c.rotate(ang); c.scale(s, s)
    c.move_to(0, -120); c.curve_to(-30, -100, -95, -20, -90, 50); c.curve_to(-85, 130, 85, 130, 90, 50); c.curve_to(95, -20, 30, -100, 0, -120)
    c.close_path(); c.set_source_rgba(0.75, 0.9, 1, 0.55); c.fill_preserve(); c.set_source_rgb(1, 1, 1); c.set_line_width(6); c.stroke()
    c.set_source_rgb(*INK); c.set_line_width(8); c.move_to(-14, -125); c.line_to(14, -125); c.stroke()
    if inside:
        fish(c, -25 + 8 * math.sin(t * 3), 55, 34, (0.45, 0.5, 0.6), 1, t, big=True)
        fish(c, 40 + 6 * math.sin(t * 4), 10, 15, (1, 0.55, 0.15), -1, t, sweat=True)
    c.restore()

def bedroom(c, t):
    """Her tank (cycled, proper stand). She dumps the whole bag in; the big fish chases the little one."""
    c.set_source_rgb(0.96, 0.88, 0.76); c.paint()
    c.set_source_rgb(0.72, 0.52, 0.33); c.rectangle(-50, 1600, W + 100, 400); c.fill()
    c.set_source_rgba(0, 0, 0, 0.18); c.set_line_width(4)
    for x in range(-60, W + 60, 150):
        c.move_to(x, 1600); c.line_to(x - 60, H); c.stroke()
    c.set_source_rgb(0.95, 0.95, 0.93); c.rectangle(-50, 1570, W + 100, 34); c.fill()
    c.set_source_rgb(0.13, 0.13, 0.14); R.rrect(c, 160, 1290, 760, 300, 10); c.fill()
    c.set_source_rgb(0.25, 0.25, 0.27); c.rectangle(190, 1320, 340, 240); c.fill(); c.rectangle(550, 1320, 340, 240); c.fill()
    tx, ty, tw, th = 170, 900, 740, 390
    g = cairo.LinearGradient(0, ty, 0, ty + th)
    g.add_color_stop_rgba(0, 0.6, 0.85, 0.98, 0.8); g.add_color_stop_rgba(1, 0.3, 0.58, 0.85, 0.85)
    c.set_source(g); c.rectangle(tx, ty + 30, tw, th - 30); c.fill()
    c.set_source_rgb(0.82, 0.74, 0.58); c.rectangle(tx, ty + th - 45, tw, 45); c.fill()
    c.set_source_rgb(0.2, 0.6, 0.3)
    for px in (250, 330, 820):
        c.move_to(px, ty + th - 40); c.curve_to(px - 30, ty + 250, px + 30, ty + 200, px, ty + 120); c.set_line_width(14); c.stroke()
    d = t - DUMP()
    if d > 0.3:   # the chase
        k = t - DUMP() - 0.3
        sx = 540 + 280 * math.sin(k * 2.2); sy = 1080 + 80 * math.sin(k * 3.1)
        dx = 1 if math.cos(k * 2.2) > 0 else -1
        fish(c, sx, sy, 22, (1, 0.55, 0.15), dx, t, sweat=True)
        bx = 540 + 280 * math.sin(k * 2.2 - 0.55); by = 1080 + 80 * math.sin(k * 3.1 - 0.55)
        db = 1 if math.cos(k * 2.2 - 0.55) > 0 else -1
        fish(c, bx, by, 62, (0.45, 0.5, 0.6), db, t, big=True)
        # little "!!" over the small fish
        _label(c, "!!", sx, sy - 40, 50, (1, 0.3, 0.3))
    c.set_source_rgba(0.75, 0.92, 0.95, 0.18); c.rectangle(tx, ty, tw, th); c.fill()
    c.set_source_rgb(0.2, 0.45, 0.5); c.set_line_width(7); c.rectangle(tx, ty, tw, th); c.stroke()
    # her hand tipping the bag in
    if C0() < t < DUMP() + 0.9:
        ang = keyed(t, [(C0() + 0.1, 0), (DUMP(), 2.4)])
        bx, by = 600, 780 - 60 * ease((t - C0()) / 0.4)
        R.draw_arm(c, 980, 560, 900, 680, bx + 60, by - 60, R.CUST_SKIN)
        bag(c, bx, by, 1.0, t, ang, inside=d < 0)
        if d > -0.1:   # bag water + fish pouring in, splash
            for i in range(30):
                rnd = random.Random(i)
                vx = rnd.uniform(-500, 500); vy = rnd.uniform(-700, -150); dd = max(0, d + 0.1)
                x = 560 + vx * dd; y = 880 + vy * dd + 1500 * dd * dd
                if y < ty + 40 or dd < 0.05:
                    c.set_source_rgba(0.6, 0.85, 1, 0.9); c.arc(x, y, rnd.uniform(6, 14), 0, 6.28); c.fill()
            if d > 0: _label(c, "SPLASH!", 540, 860, 90 * min(1, d * 5) + 1, (0.6, 0.9, 1))
    txt = "" if NO_TEXT else "MEANWHILE, IN HER BEDROOM..."
    c.select_font_face("Anton"); c.set_font_size(64); te = c.text_extents(txt); bw = te.width + 70
    if txt:
        R.rrect(c, 540 - bw / 2, 300, bw, 110, 55); c.set_source_rgb(0.1, 0.1, 0.1); c.fill()
        c.set_source_rgb(1, 0.87, 0.15); c.move_to(540 - te.width / 2 - te.x_bearing, 355 - te.height / 2 - te.y_bearing); c.show_text(txt)
    for a in (C0(), C1()):
        if a - 0.05 < t < a + 0.15:
            c.set_source_rgba(1, 1, 1, 0.6 * (1 - abs(t - a - 0.05) / 0.1)); c.paint()

def own1(t):
    p = dict(t=t, look=0.6, brow=0.0, lid=0.0, pupil=1.0, twitch=0, smile=0.4, mouth=R.mouth_amt("own", t))
    if S("howlong") - 0.3 < t < E("howlong") + 0.3: p.update(smile=0.8, brow=-0.3, pupil=1.2)
    if S("forever") + 0.5 < t < S("grow"): p.update(twitch=1.0, brow=0.7, lid=0.5, smile=-0.4)
    if S("grow") - 0.1 < t < E("grow") + 0.2: p.update(look=0.0, brow=0.5, lid=0.55, smile=-0.2)
    if C1() < t < S("follow"): p.update(look=0.4, brow=0.2, lid=0.45, smile=-0.1)
    if t > S("follow") - 0.2: p.update(smile=0.5, lid=0.1, brow=-0.2)
    p["lid"] = max(p["lid"], R.blink(t, 0.0)); p["raise"] = 0
    return p

def cust1(t):
    p = dict(t=t, look=-0.6, brow=-0.4, raise_=0.7, lid=0, pupil=1.25, mouth=R.mouth_amt("cust", t), smile=1.0)
    if S("q1") - 0.1 < t < E("q1") + 0.3: p.update(look=-0.2, look_y=-0.6, raise_=1.0, pupil=1.4)   # dreamy
    if S("forever") - 0.2 < t < S("grow"): p.update(look=0.2, look_y=-0.7, raise_=1.2, brow=0.3, pupil=0.85, smile=0, squiggle=True, tilt=0.6)
    p["lid"] = max(p["lid"], R.blink(t, 0.7)); p["raise"] = p.pop("raise_")
    return p

def camera1(t):
    z = keyed(t, [(S("grow") - 0.2, 0), (S("grow"), 1), (E("grow"), 1), (E("grow") + 0.25, 0)])
    s = 1.2; cx, cy = 540, 1010
    if z > 0:
        s = lerp(1.2, 2.2, z); cx = lerp(540, 300, z); cy = lerp(1010, 1000, z)
    return s, cx, cy

def part1(c, t, bg1):
    s, cx, cy = camera1(t)
    c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
    c.set_source_surface(bg1, 0, 0); c.paint()
    drop = 0
    ob = 4 * math.sin(t * 1.8); cb = 4 * math.sin(t * 1.6 + 1)
    R.draw_body(c, 300, 1000 + ob, 160, (0.95, 0.95, 0.92), apron=True)
    R.draw_body(c, 790, 1010 + cb, 155, (0.85, 0.3, 0.35))
    R.draw_counter(c, t)
    R.draw_head(c, 790, 1010 + cb, 155, R.CUST_SKIN, cust1(t), "cust")
    R.draw_head(c, 300, 1000 + ob, 160, R.OWN_SKIN, own1(t), "own")
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    R.draw_arm(c, 230, 1250, 200, 1300, 170, 1345, R.OWN_SKIN)
    R.draw_arm(c, 370, 1250, 385, 1300, 395, 1345, R.OWN_SKIN)
    if S("forever") - 0.2 < t < C0():
        up = ease((t - S("forever") + 0.2) / 0.3)
        hx, hy = lerp(748, 640, up), lerp(1345, 1130, up)
        bag(c, hx - 10, hy + 120, 0.9, t)
        R.draw_arm(c, 720, 1250, lerp(735, 700, up), lerp(1300, 1210, up), hx, hy, R.CUST_SKIN)
    else:
        R.draw_arm(c, 720, 1250, 735, 1300, 748, 1345 + 4 * math.sin(t * 2), R.CUST_SKIN)
    c.restore()

# ---------------- fish room
OX, KX = 330, 770
EXPLAIN = ("adult", "height", "rule", "custom", "measure", "fit")

def room_chars(c, t):
    r_o, r_c = 150, 145
    ox, om = R.walk_x(t, -220, OX, TSW, 1.4)
    kx, km = R.walk_x(t, -520, KX, TSW + 0.15, 1.6)
    oy = 930 + 230 + V.CHAR_DY - (abs(math.sin(t * 13)) * 12 if om else 4 * math.sin(t * 1.8))
    nod = 10 * max(0.0, math.sin(t * 5)) if (R.talking("own", t) and S("height") < t < E("measure")) else 0
    ky = 935 + 230 + V.CHAR_DY - (abs(math.sin(t * 13 + 1)) * 12 if km else 4 * math.sin(t * 1.6 + 1)) + nod
    R.draw_fullbody(c, kx, ky, r_c, (0.85, 0.3, 0.35), t + 0.3, km)
    R.draw_fullbody(c, ox, oy, r_o, (0.95, 0.95, 0.92), t, om, apron=True)
    op = dict(t=t, look=0.45, brow=0.1, lid=0.15, pupil=1.0, twitch=0, smile=0.35, mouth=R.mouth_amt("own", t))
    if R.talking("cust", t): op["look"] = 0.7
    if S("fit") - 0.2 < t < E("fit") + 0.3: op.update(smile=0.9, brow=-0.3, pupil=1.25, look=0.1)
    if t > S("buy"): op.update(smile=1.0, brow=-0.3, pupil=1.35, look=0.6)
    if om: op.update(look=0.7, mouth=0)
    op["lid"] = max(op["lid"], R.blink(t, 0.0)); op["raise"] = 0
    cp = dict(t=t, look=-0.6, brow=-0.4, raise_=0.6, lid=0, pupil=1.15, mouth=R.mouth_amt("cust", t), smile=0.7)
    if S("adult") - 0.3 < t < E("adult") + 0.3: cp.update(look=-0.2, look_y=-0.5, raise_=1.3, pupil=1.4, smile=0.2, mouth=max(cp["mouth"], 0.3))
    if S("space") - 0.2 < t < E("space") + 0.3: cp.update(brow=-0.7, raise_=0.9, smile=-0.5, pupil=1.1)
    if t > S("buy") - 0.2: cp.update(smile=1.0, raise_=1.0, pupil=1.3)
    if km: cp["look"] = 0.3
    cp["lid"] = max(cp["lid"], R.blink(t, 0.7)); cp["raise"] = cp.pop("raise_")
    R.draw_head(c, kx, ky, r_c, R.CUST_SKIN, cp, "cust")
    R.draw_head(c, ox, oy, r_o, R.OWN_SKIN, op, "own")
    explaining = any(S(k) - 0.2 < t < E(k) + 0.3 for k in EXPLAIN)
    point = 1.0 if explaining else 0.0
    sy = oy + r_o + 75; sw = math.sin(t * 13) * 30 if om else 0
    R.draw_arm(c, ox - 40, sy, ox - 75 - sw, sy + 110, ox - 70 - sw * 1.5, sy + 220, R.OWN_SKIN)
    hx = lerp(ox + 70 + sw, ox + 175, point); hy = lerp(sy + 220, sy - 70 + 8 * math.sin(t * 4), point)
    R.draw_arm(c, ox + 40, sy, lerp(ox + 75, ox + 150, point), lerp(sy + 110, sy + 40, point), hx, hy, R.OWN_SKIN, finger=point > 0.5)
    csy = ky + r_c + 75
    if t > S("buy") - 0.1:   # customer cheers with both arms up
        for i in range(3):
            ph = (t * 0.8 + i / 3) % 1
            c.save(); c.translate(kx - 60 + i * 60, ky - r_c - 40 - ph * 160); c.scale(1 - ph * 0.4, 1 - ph * 0.4)
            c.set_source_rgba(0.95, 0.25, 0.4, 1 - ph); c.move_to(0, 18); c.curve_to(-40, -10, -20, -40, 0, -20); c.curve_to(20, -40, 40, -10, 0, 18); c.fill(); c.restore()
        bob = 15 * math.sin(t * 9)
        R.draw_arm(c, kx - 40, csy, kx - 110, csy - 60, kx - 120, csy - 170 + bob, R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 110, csy - 60, kx + 120, csy - 170 - bob, R.CUST_SKIN)
    else:
        R.draw_arm(c, kx - 40, csy, kx - 70, csy + 110, kx - 70, csy + 220, R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 70, csy + 110, kx + 70, csy + 220, R.CUST_SKIN)

def _label(c, txt, x, y, size, col=(1, 0.87, 0.15)):
    c.select_font_face("Anton"); c.set_font_size(size); te = c.text_extents(txt)
    c.move_to(x - te.width / 2 - te.x_bearing, y); c.text_path(txt)
    c.set_source_rgb(0, 0, 0); c.set_line_width(14); c.set_line_join(cairo.LINE_JOIN_ROUND); c.stroke_preserve()
    c.set_source_rgb(*col); c.fill()

def _pill(c, x, y, txt, col, k=1.0):
    if k <= 0.01: return
    c.save(); c.translate(x, y); c.scale(k, k)
    c.select_font_face("Anton"); c.set_font_size(38); te = c.text_extents(txt); bw = te.width + 36
    R.rrect(c, -bw / 2, -32, bw, 64, 32); c.set_source_rgb(*col); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
    c.set_source_rgb(1, 1, 1); c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.show_text(txt)
    c.restore()

def _bacteria(c, x, y, t, s=1.0):
    c.save(); c.translate(x, y); c.scale(s, s); c.rotate(0.3 * math.sin(t * 3 + x))
    c.set_source_rgb(0.35, 0.8, 0.4); R.rrect(c, -22, -12, 44, 24, 12); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(3); c.stroke()
    c.set_source_rgb(1, 1, 1); c.arc(-7, -3, 5, 0, 6.28); c.arc(7, -3, 5, 0, 6.28); c.fill()
    c.set_source_rgb(0, 0, 0); c.arc(-6, -2, 2.5, 0, 6.28); c.arc(8, -2, 2.5, 0, 6.28); c.fill()
    c.arc(0, 5, 4 + 2 * abs(math.sin(t * 8 + x)), 0, math.pi); c.fill()
    c.restore()

def _check(c, x, y, k, ok=True):
    if k <= 0.01: return
    c.save(); c.translate(x, y); c.scale(k, k)
    c.set_source_rgb(*((0.2, 0.75, 0.3) if ok else (0.85, 0.15, 0.15))); c.arc(0, 0, 46, 0, 6.28); c.fill()
    c.set_source_rgb(1, 1, 1); c.set_line_width(11)
    if ok: c.move_to(-20, 0); c.line_to(-5, 17); c.line_to(23, -16)
    else: c.move_to(-17, -17); c.line_to(17, 17); c.move_to(17, -17); c.line_to(-17, 17)
    c.stroke(); c.restore()

def _clock(c, x, y, r, frac, txt):
    c.set_source_rgb(1, 1, 1); c.arc(x, y, r, 0, 6.28); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
    c.set_source_rgba(0.2, 0.65, 0.35, 0.8); c.move_to(x, y); c.arc(x, y, r - 8, -math.pi / 2, -math.pi / 2 + frac * 2 * math.pi); c.close_path(); c.fill()
    _label(c, txt, x, y + r + 50, 42, (1, 1, 1))

def measure_overlay(c, t):
    """World-space helpers over the monster tank (visible band ~ y 700-950)."""
    c.save(); c.translate(0, 0)
    _overlays(c, t)
    c.restore()

def show_tank(c, x, y, w, h, t, seal="clear", rim=False, glass=6, sparkle=0.0, k=1.0):
    """Little display tank (bottom-centre at x, y). seal: clear/black; rim=True -> rimless (no top brace)."""
    if k <= 0.01: return
    c.save(); c.translate(x, y); c.scale(k, k)
    x0, y0 = -w / 2, -h
    g = cairo.LinearGradient(0, y0, 0, 0); g.add_color_stop_rgba(0, 0.55, 0.85, 0.98, 0.85); g.add_color_stop_rgba(1, 0.25, 0.55, 0.85, 0.9)
    c.set_source(g); c.rectangle(x0, y0 + 14, w, h - 14); c.fill()
    c.set_source_rgb(0.82, 0.74, 0.58); c.rectangle(x0, -24, w, 24); c.fill()
    c.set_source_rgb(0.2, 0.6, 0.3); c.set_line_width(7)
    for px in (x0 + 30, x0 + w - 35):
        c.move_to(px, -20); c.curve_to(px - 12, y0 + h * 0.5, px + 12, y0 + h * 0.4, px, y0 + 40); c.stroke()
    fish(c, w * 0.25 * math.sin(t * 1.3), y0 + h * 0.45, 20, (1, 0.55, 0.15), 1 if math.cos(t * 1.3) > 0 else -1, t)
    # glass edge thickness
    gw = 3 + glass * 0.6
    c.set_source_rgba(0.75, 0.95, 0.95, 0.9); c.set_line_width(gw); c.rectangle(x0, y0, w, h); c.stroke()
    # sealant seams: vertical corners + bottom
    if seal == "black":
        c.set_source_rgb(0.03, 0.03, 0.03); c.set_line_width(15)
    else:
        c.set_source_rgba(0.96, 0.98, 1, 0.55); c.set_line_width(5)
    c.move_to(x0, y0); c.line_to(x0, 0); c.line_to(x0 + w, 0); c.line_to(x0 + w, y0); c.stroke()
    if not rim:   # top brace (glass strip)
        c.set_source_rgba(0.7, 0.9, 0.92, 0.95); c.rectangle(x0, y0 - 2, w, 16); c.fill()
        c.set_source_rgb(0.1, 0.1, 0.1) if seal == "black" else c.set_source_rgba(0.95, 0.97, 1, 0.8)
        c.set_line_width(4); c.rectangle(x0, y0 - 2, w, 16); c.stroke()
    if sparkle > 0:
        for i in range(5):
            ph = (t * 1.3 + i / 5) % 1
            sx = x0 + (i * 0.23 % 1) * w; sy = y0 - 10 - ph * 60
            c.set_source_rgba(1, 0.95, 0.5, sparkle * (1 - ph)); c.save(); c.translate(sx, sy); c.rotate(0.785)
            c.rectangle(-6, -6, 12, 12); c.fill(); c.restore()
    c.restore()

def top_tank(c, x, y, w, d, t, seal="clear", braced=False, k=1.0, label=None):
    """Looking straight down into a tank (centre x, y): water, a fish, the 4 glass panels, sealant, optional brace."""
    if k <= 0.01: return
    c.save(); c.translate(x, y); c.scale(k, k)
    x0, y0 = -w / 2, -d / 2; g = 12
    c.set_source_rgba(0.4, 0.72, 0.95, 0.95); c.rectangle(x0, y0, w, d); c.fill()
    c.set_source_rgba(0.2, 0.6, 0.3, 0.9)
    for px, py in ((x0 + 40, y0 + 35), (x0 + w - 45, y0 + d - 35)):
        c.arc(px, py, 14, 0, 6.28); c.fill()
    fx = 0.3 * w * math.sin(t * 1.2); c.set_source_rgb(1, 0.55, 0.15)
    c.save(); c.translate(fx, 6 * math.sin(t * 2)); c.scale(1 if math.cos(t * 1.2) > 0 else -1, 1)
    c.save(); c.scale(1, 0.45); c.arc(0, 0, 16, 0, 6.28); c.restore(); c.fill()
    c.move_to(-12, 0); c.line_to(-26, -8); c.line_to(-26, 8); c.close_path(); c.fill(); c.restore()
    # the four glass panels seen edge-on (front/back run the full length, sides sit between them)
    c.set_source_rgba(0.8, 0.97, 0.97, 0.95)
    c.rectangle(x0, y0, w, g); c.fill(); c.rectangle(x0, y0 + d - g, w, g); c.fill()
    c.rectangle(x0, y0 + g, g, d - 2 * g); c.fill(); c.rectangle(x0 + w - g, y0 + g, g, d - 2 * g); c.fill()
    c.set_source_rgb(0.2, 0.45, 0.5); c.set_line_width(2.5); c.rectangle(x0, y0, w, d); c.stroke()
    # sealant along every inside joint
    if seal == "black": c.set_source_rgb(0.03, 0.03, 0.03); c.set_line_width(7)
    else: c.set_source_rgba(1, 1, 1, 0.85); c.set_line_width(4)
    c.rectangle(x0 + g, y0 + g, w - 2 * g, d - 2 * g); c.stroke()
    for cx_, cy_ in ((x0 + g, y0 + g), (x0 + w - g, y0 + g), (x0 + g, y0 + d - g), (x0 + w - g, y0 + d - g)):
        c.arc(cx_, cy_, 7 if seal == "black" else 5, 0, 6.28); c.fill()
    if braced:   # glass strip laid flat along the top of all four edges
        b = d * 0.2
        c.set_source_rgba(0.85, 0.98, 1, 0.75)
        c.rectangle(x0, y0, w, b); c.rectangle(x0, y0 + d - b, w, b); c.fill()
        c.rectangle(x0, y0 + b, b, d - 2 * b); c.rectangle(x0 + w - b, y0 + b, b, d - 2 * b); c.fill()
        c.set_source_rgb(0.15, 0.4, 0.45); c.set_line_width(3)
        c.rectangle(x0 + b, y0 + b, w - 2 * b, d - 2 * b); c.stroke()
        # hatching so it reads as a solid glass strip
        c.set_source_rgba(0.15, 0.4, 0.45, 0.35); c.set_line_width(2)
        for i in range(0, int(w), 22):
            c.move_to(x0 + i, y0); c.line_to(x0 + i + b, y0 + b); c.stroke()
            c.move_to(x0 + i, y0 + d - b); c.line_to(x0 + i + b, y0 + d); c.stroke()
    c.restore()
    if label: _label(c, label, x, y + d / 2 * k + 50, 44, (1, 1, 1))

def iso_build(c, x, y, w, h, t0, t, braced=False, seal="black"):
    """3/4-view build: bottom, back, sides, front drop in, sealant runs along the joints, then (braced) the
    brace strips drop onto the top edges as the extra step. x, y = front-bottom centre; t0 = build start."""
    DX, DY = 70, -50
    x0 = x - w / 2; yb = y; yt = y - h
    def drop(i, dur=0.35, gap=0.45):
        p = ease((t - t0 - i * gap) / dur)
        return p, -(1 - p) * 260
    def quad(pts, a, fill=(0.7, 0.92, 0.98), line=(0.85, 0.97, 1.0)):
        c.move_to(*pts[0]); [c.line_to(*q) for q in pts[1:]]; c.close_path()
        c.set_source_rgba(*fill, 0.5 * a); c.fill_preserve(); c.set_source_rgba(*line, a); c.set_line_width(4); c.stroke()
    panels = [
        [(x0, yb), (x0 + w, yb), (x0 + w + DX, yb + DY), (x0 + DX, yb + DY)],                       # bottom
        [(x0 + DX, yt + DY), (x0 + w + DX, yt + DY), (x0 + w + DX, yb + DY), (x0 + DX, yb + DY)],     # back
        [(x0, yt), (x0 + DX, yt + DY), (x0 + DX, yb + DY), (x0, yb)],                                 # left side
        [(x0 + w, yt), (x0 + w + DX, yt + DY), (x0 + w + DX, yb + DY), (x0 + w, yb)],                 # right side
        [(x0, yt), (x0 + w, yt), (x0 + w, yb), (x0, yb)],                                             # front
    ]
    for i, pts in enumerate(panels):
        p, off = drop(i)
        if p <= 0: continue
        quad([(px, py + off) for px, py in pts], p)
    # sealant runs along the joints
    sp = keyed(t, [(t0 + 2.5, 0), (t0 + 3.6, 1)])
    if sp > 0:
        if seal == "black": c.set_source_rgb(0.03, 0.03, 0.03); c.set_line_width(7)
        else: c.set_source_rgba(1, 1, 1, 0.9); c.set_line_width(4)
        segs = [((x0, yt), (x0, yb)), ((x0, yb), (x0 + w, yb)), ((x0 + w, yb), (x0 + w, yt)),
                ((x0 + w, yb), (x0 + w + DX, yb + DY)), ((x0 + w + DX, yb + DY), (x0 + w + DX, yt + DY))]
        n = sp * len(segs)
        for i, (a, b) in enumerate(segs):
            f = max(0, min(1, n - i))
            if f <= 0: break
            c.move_to(*a); c.line_to(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f); c.stroke()
    if braced:   # the extra step: brace glass strips laid on the top edges
        tb = t0 + 4.2; bw = 0.22
        strips = [
            [(x0, yt), (x0 + w, yt), (x0 + w + DX * bw, yt + DY * bw), (x0 + DX * bw, yt + DY * bw)],                  # front strip
            [(x0 + DX * (1 - bw), yt + DY * (1 - bw)), (x0 + w + DX * (1 - bw), yt + DY * (1 - bw)), (x0 + w + DX, yt + DY), (x0 + DX, yt + DY)],  # back strip
            [(x0, yt), (x0 + 0.12 * w, yt), (x0 + 0.12 * w + DX, yt + DY), (x0 + DX, yt + DY)],                       # left strip
            [(x0 + w * 0.88, yt), (x0 + w, yt), (x0 + w + DX, yt + DY), (x0 + w * 0.88 + DX, yt + DY)],               # right strip
        ]
        for i, pts in enumerate(strips):
            p = ease((t - tb - i * 0.3) / 0.35)
            if p <= 0: continue
            off = -(1 - p) * 200
            quad([(px, py + off) for px, py in pts], p, fill=(1, 0.85, 0.3), line=(1, 0.75, 0.1))
        if t > tb - 0.2:
            k = ease((t - tb + 0.2) / 0.3)
            _pill(c, x + DX / 2, yt - 60, "+ BRACE GLASS", (0.85, 0.55, 0.05), k)

def _arrow(c, x0, y0, x1, y1, col=(1, 0.87, 0.15)):
    c.set_source_rgb(*col); c.set_line_width(7); c.move_to(x0, y0); c.line_to(x1, y1); c.stroke()
    a = math.atan2(y1 - y0, x1 - x0)
    c.move_to(x1, y1); c.line_to(x1 - 22 * math.cos(a - 0.45), y1 - 22 * math.sin(a - 0.45))
    c.line_to(x1 - 22 * math.cos(a + 0.45), y1 - 22 * math.sin(a + 0.45)); c.close_path(); c.fill()

def _overlays(c, t):
    L, Rx, Y, TW, TH = 305, 775, 1065, 360, 270
    a = S("adult") + 0.2
    if a < t < E("adult") + 0.3:   # one tank, its seams glowing
        k = ease((t - a) / 0.4)
        show_tank(c, 540, Y, 560, TH, t, "clear", k=k)
        glow = 0.5 + 0.5 * math.sin(t * 6)
        c.set_source_rgba(1, 0.87, 0.15, 0.95 * glow); c.set_line_width(14)
        c.move_to(260, Y - TH); c.line_to(260, Y); c.line_to(820, Y); c.line_to(820, Y - TH); c.stroke()
        _label(c, "SEALANT", 540, Y - 55, 56)
    a = S("topseal") + 0.1
    if a < t < E("topseal") + 0.3:
        _label(c, "TOP VIEW", 540, 810, 54)
        top_tank(c, L, 950, TW, 170, t, "clear", k=ease((t - a) / 0.4), label="CLEAR")
        top_tank(c, Rx, 950, TW, 170, t, "black", k=ease((t - a - 0.4) / 0.4), label="BLACK")
        if t > a + 1.6:
            _arrow(c, 540, 900, Rx - TW / 2 + 20, 880)
    a = S("height") + 0.2
    if a < t < S("topseal"):
        k = ease((t - a) / 0.4)
        show_tank(c, L, Y, TW, TH, t, "clear", k=k); show_tank(c, Rx, Y, TW, TH, t, "black", k=ease((t - a - 0.5) / 0.4))
        _label(c, "CLEAR", L, Y - 50, 54, (1, 1, 1)); _label(c, "BLACK", Rx, Y - 50, 54, (1, 0.87, 0.15))
        _label(c, "VS", 540, Y - TH / 2 + 20, 56, (1, 0.4, 0.4))
    a = S("bottombrace") + 0.1
    if a < t < E("space") + 0.3:   # bottom brace slides in under a big tank
        c.set_source_rgba(0.05, 0.08, 0.12, 0.72); R.rrect(c, 70, 770, 940, 360, 26); c.fill()
        show_tank(c, 540, 1040, 620, 220, t, "black", rim=False, glass=10)
        k = ease((t - a - 0.8) / 0.5)
        if k > 0:
            yy = 1040 + 6 + 60 * (1 - k)
            c.set_source_rgba(1, 0.85, 0.3, 0.9 * k); c.rectangle(230, yy, 620, 22); c.fill()
            c.set_source_rgba(1, 0.75, 0.1, k); c.set_line_width(4); c.rectangle(230, yy, 620, 22); c.stroke()
            _label(c, "BOTTOM BRACE", 540, 1110, 46, (1, 0.87, 0.15))
        if t > a + 1.6: _label(c, "BIGGER TANKS", 540, 805, 46, (1, 1, 1))
    a = S("topbrace") + 0.1
    if a < t < S("bottombrace"):
        _label(c, "TOP VIEW", 540, 810, 54)
        top_tank(c, L, 950, TW, 170, t, "black", braced=False, k=ease((t - a) / 0.4), label="RIMLESS")
        top_tank(c, Rx, 950, TW, 170, t, "black", braced=True, k=ease((t - a - 0.4) / 0.4), label="BRACED")
        dur = E("topbrace") - S("topbrace")
        if t > a + 1.2:
            _label(c, "BRACE", Rx, 1005, 40, (1, 0.87, 0.15))
            _arrow(c, Rx + 40, 985, Rx + 130, 885)
        if t > S("topbrace") + dur * 0.55:   # long panels want to bow out: show it on the rimless one
            bw = 22 + 12 * math.sin(t * 6)
            c.set_source_rgba(0.95, 0.3, 0.3, 0.9); c.set_line_width(5)
            for yy, sg in ((950 - 85, -1), (950 + 85, 1)):
                c.move_to(L - TW / 2 + 20, yy); c.curve_to(L - 60, yy + sg * bw, L + 60, yy + sg * bw, L + TW / 2 - 20, yy); c.stroke()
            _label(c, "BOWS OUT", L, 800 + 0 * bw, 40, (1, 0.45, 0.45))
    a = S("rule") + 0.2
    if a < t < S("topbrace"):
        c.set_source_rgba(0.05, 0.08, 0.12, 0.72 * ease((t - a) / 0.3)); R.rrect(c, 70, 770, 940, 330, 26); c.fill()
        iso_build(c, L - 15, Y, 260, 200, a, t, braced=False)
        iso_build(c, Rx - 80, Y, 260, 200, a, t, braced=True)
        _label(c, "RIMLESS", L, Y + 45, 50, (1, 1, 1)); _label(c, "BRACED", Rx, Y + 45, 50, (1, 0.87, 0.15))
        if t > a + 4.0: _label(c, "EXTRA STEP", Rx - 40, 815, 46, (1, 0.87, 0.15))
    a = S("custom") + 0.2
    if a < t < E("custom") + 0.3:
        show_tank(c, L, Y, TW, TH, t, "black", rim=True, glass=10); show_tank(c, Rx, Y, TW, TH, t, "black", rim=False, glass=6)
        k = ease((t - a - 1.0) / 0.4)
        if k > 0:
            _pill(c, L, Y - TH / 2, "10mm", (0.85, 0.2, 0.2), k); _pill(c, Rx, Y - TH / 2, "6mm", (0.15, 0.6, 0.35), k)
        _label(c, "48 x 18 x 20 IN", 540, Y + 60, 44, (1, 1, 1))
    a = S("measure") + 0.2
    if a < t < E("measure") + 0.3:
        show_tank(c, L, Y, TW, TH, t, "clear", rim=False); show_tank(c, Rx, Y, TW, TH, t, "black", rim=True, glass=10)
        _check(c, L, Y - TH / 2, ease((t - a - 0.4) / 0.3)); _check(c, Rx, Y - TH / 2, ease((t - a - 0.7) / 0.3))
    a = S("fit") + 0.1
    if a < t < S("outro"):
        show_tank(c, 540, Y, 600, TH, t, "black", rim=True, glass=10, sparkle=1.0 if t > S("buy") else 0.4, k=ease((t - a) / 0.4))

def how_long_panel(c, t):
    """Screen-space 3-row card for the 'how long?' answer, rows appear with the voice."""
    a, b = S("custom") - 0.1, E("custom") + 0.4
    if not (a < t < b) or NO_TEXT: return
    k = ease((t - a) / 0.3) * (1 - ease((t - b + 0.3) / 0.3))
    dur = E("custom") - S("custom")
    rows = (("From scratch", "4-6 WEEKS", 0.15, 0.0), ("Used filter wool (healthy tank)", "ABOUT 1 WEEK", 0.55, 0.36), ("Safe Start", "1-3 DAYS", 0.95, 0.68))
    c.save(); c.translate(540, 330); c.scale(1, k)
    R.rrect(c, -500, 0, 1000, 470, 28); c.set_source_rgb(1, 1, 1); c.fill_preserve(); c.set_source_rgb(*GREEN); c.set_line_width(6); c.stroke()
    c.select_font_face("Anton"); c.set_font_size(54); c.set_source_rgb(*GREEN); c.move_to(-460, 70); c.show_text("HOW LONG TO CYCLE?")
    for i, (lab, val, speed, at) in enumerate(rows):
        if t < S("custom") + at * dur: continue
        y = 135 + i * 108
        c.set_source_rgb(0.95, 0.96, 0.95); R.rrect(c, -470, y - 40, 940, 92, 18); c.fill()
        # speedometer
        c.set_source_rgb(*INK); c.set_line_width(6); c.arc(-405, y + 22, 34, math.pi, 2 * math.pi); c.stroke()
        ang = math.pi + speed * math.pi * min(1, (t - S("custom") - at * dur) / 0.4)
        c.set_line_width(5); c.move_to(-405, y + 22); c.line_to(-405 + 30 * math.cos(ang), y + 22 + 30 * math.sin(ang)); c.stroke()
        c.select_font_face("Sans", 0, 1); c.set_font_size(36); c.move_to(-350, y + 20); c.show_text(lab)
        c.select_font_face("Anton"); c.set_font_size(44); te = c.text_extents(val)
        c.set_source_rgb(0.85, 0.15, 0.15) if i == 0 else c.set_source_rgb(0.95, 0.55, 0.1) if i == 1 else c.set_source_rgb(0.15, 0.6, 0.3)
        c.move_to(450 - te.width - te.x_bearing, y + 24); c.show_text(val)
    c.restore()

def camera2(t):
    s = 1.2 + 0.06 * ease((t - TSW) / 8); cx, cy = 540, V.ROOM_CY
    if S("adult") < t < E("adult") + 0.2:
        k = ease((t - S("adult")) / 0.6); s = lerp(s, 1.1, k); cy = lerp(V.ROOM_CY, V.ROOM_CY - 50, k)
    return s, cx, cy

def workshop_room():
    """Static glass workshop backdrop (same size/world coords as V.static_room)."""
    sf_ = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H); c = cairo.Context(sf_)
    g = cairo.LinearGradient(0, 0, 0, 1250)
    g.add_color_stop_rgb(0, 0.5, 0.52, 0.55); g.add_color_stop_rgb(1, 0.36, 0.38, 0.41)
    c.set_source(g); c.rectangle(0, 0, W, 1250); c.fill()
    # ceiling lights
    for x in (180, 540, 900):
        c.set_source_rgb(0.95, 0.97, 1); R.rrect(c, x - 110, 40, 220, 26, 10); c.fill()
        lg = cairo.RadialGradient(x, 60, 10, x, 60, 420); lg.add_color_stop_rgba(0, 1, 1, 0.95, 0.25); lg.add_color_stop_rgba(1, 1, 1, 0.95, 0)
        c.set_source(lg); c.paint()
    # sign
    c.set_source_rgb(0.12, 0.45, 0.3); R.rrect(c, 300, 120, 480, 110, 18); c.fill()
    c.select_font_face("Anton"); c.set_font_size(64); txt = "CUSTOM TANK SHOP"; te = c.text_extents(txt)
    c.set_source_rgb(1, 1, 1); c.move_to(540 - te.width / 2 - te.x_bearing, 175 - te.height / 2 - te.y_bearing); c.show_text(txt)
    # pegboard with tools (left)
    c.set_source_rgb(0.72, 0.58, 0.4); c.rectangle(30, 280, 420, 420); c.fill()
    c.set_source_rgba(0, 0, 0, 0.25)
    for yy in range(300, 690, 30):
        for xx in range(50, 440, 30):
            c.arc(xx, yy, 3, 0, 6.28); c.fill()
    for i in range(3):   # silicone guns
        c.save(); c.translate(90 + i * 85, 360); c.rotate(0.15)
        c.set_source_rgb(0.85, 0.2, 0.2); R.rrect(c, -18, 0, 36, 140, 8); c.fill()
        c.set_source_rgb(0.95, 0.95, 0.95); c.move_to(-8, 0); c.line_to(0, -40); c.line_to(8, 0); c.close_path(); c.fill()
        c.set_source_rgb(0.2, 0.2, 0.2); c.set_line_width(6); c.move_to(18, 90); c.line_to(45, 130); c.stroke()
        c.restore()
    for i in range(2):   # suction-cup lifters
        x = 140 + i * 150; y = 590
        c.set_source_rgb(0.2, 0.2, 0.25); R.rrect(c, x - 60, y - 12, 120, 24, 10); c.fill()
        c.set_source_rgb(0.95, 0.75, 0.1); c.arc(x - 45, y + 30, 28, 0, 6.28); c.fill(); c.arc(x + 45, y + 30, 28, 0, 6.28); c.fill()
    c.set_source_rgb(0.95, 0.8, 0.1); c.arc(370, 470, 36, 0, 6.28); c.fill()   # tape measure
    c.set_source_rgb(0.1, 0.1, 0.1); c.arc(370, 470, 12, 0, 6.28); c.fill()
    # glass sheets leaning on a rack (right)
    c.set_source_rgb(0.25, 0.25, 0.28); c.rectangle(600, 690, 440, 30); c.fill()
    for i in range(5):
        x = 640 + i * 70
        c.save(); c.translate(x, 700); c.rotate(-0.12)
        c.set_source_rgba(0.75, 0.93, 0.97, 0.55); c.rectangle(0, -420, 230, 420); c.fill()
        c.set_source_rgba(0.35, 0.6, 0.65, 0.9); c.set_line_width(3); c.rectangle(0, -420, 230, 420); c.stroke()
        c.set_source_rgba(1, 1, 1, 0.5); c.set_line_width(6); c.move_to(30, -380); c.line_to(80, -300); c.stroke()
        c.restore()
    # workbench with a half-built tank and clamps
    c.set_source_rgb(0.55, 0.38, 0.22); c.rectangle(0, 1120, W, 40); c.fill()
    c.set_source_rgb(0.4, 0.27, 0.15)
    for x in (60, 1000):
        c.rectangle(x, 1160, 30, 120); c.fill()
    c.set_source_rgba(0.75, 0.93, 0.97, 0.6); c.rectangle(380, 960, 320, 160); c.fill()
    c.set_source_rgba(0.3, 0.55, 0.6, 0.9); c.set_line_width(3); c.rectangle(380, 960, 320, 160); c.stroke()
    c.set_source_rgb(0.1, 0.1, 0.1); c.set_line_width(5); c.move_to(380, 960); c.line_to(380, 1120); c.line_to(700, 1120); c.stroke()
    for x in (420, 660):   # clamps
        c.set_source_rgb(0.9, 0.55, 0.1); c.rectangle(x - 12, 930, 24, 60); c.fill()
        c.set_source_rgb(0.3, 0.3, 0.3); c.rectangle(x - 22, 925, 44, 12); c.fill()
    # floor
    g = cairo.LinearGradient(0, 1250, 0, H)
    g.add_color_stop_rgb(0, 0.5, 0.5, 0.52); g.add_color_stop_rgb(1, 0.32, 0.33, 0.36)
    c.set_source(g); c.rectangle(0, 1250, W, H - 1250); c.fill()
    c.set_source_rgba(0, 0, 0, 0.12)
    for i in range(8):
        c.rectangle(0, 1300 + i * 80, W, 3); c.fill()
    return sf_

def location_tag(c, t):
    if NO_TEXT: return   # cover frames: no captions/cards
    a0, a1 = TSW + 0.4, S("adult") - 0.1
    if not (a0 < t < a1): return
    k = ease((t - a0) / 0.2) * (1 - ease((t - a1 + 0.2) / 0.2))
    c.save(); c.translate(540, 400); c.scale(k, k)
    c.select_font_face("Anton"); c.set_font_size(80); txt = "THE WORKSHOP"
    te = c.text_extents(txt); bw = te.width + 80
    rrect(c, -bw / 2, -65, bw, 130, 65); c.set_source_rgb(*GREEN); c.fill_preserve()
    c.set_source_rgb(1, 1, 1); c.set_line_width(6); c.stroke()
    c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.show_text(txt)
    c.restore()

def main():
    R.load_logo(ASSETS + "/logo.png")
    bg1 = V.bg_from_photo(ASSETS + "/shop_cartoon.png")
    room = workshop_room(); layers = None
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
        if C0() < t < C1():
            bedroom(c, t)
        elif t < TSW:
            part1(c, t, bg1)
        else:
            s, cx, cy = camera2(t)
            c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
            c.set_source_surface(room, 0, 0); c.paint()
            measure_overlay(c, t)
            room_chars(c, t)
            c.restore()
        rg = cairo.RadialGradient(540, 960, 500, 540, 960, 1250)
        rg.add_color_stop_rgba(0, 0, 0, 0, 0); rg.add_color_stop_rgba(1, 0, 0, 0, 0.4)
        c.set_source(rg); c.paint()
        R.draw_wipe(c, t)
        covered = V.outro(c, t) if t >= TSW else False
        if not covered:
            R.draw_title(c)
            if t >= TSW and t < S("outro") - 0.7:
                location_tag(c, t)
                V.card(c, t, S("adult") - 0.1, E("adult") + 0.3, "WHAT'S SEALANT?", "Silicone that holds the glass panels together", "1")
                V.card(c, t, S("height") - 0.1, E("topseal") + 0.3, "CLEAR vs BLACK SEALANT", "Clear = classic & clean. Black = framed & modern", "2")
                V.card(c, t, S("rule") - 0.1, S("topbrace"), "RIMLESS vs BRACED", "Rimless = sleek, thicker glass. Braced = top strip", "3")
                V.card(c, t, S("topbrace"), S("bottombrace"), "THE BRACE (TOP VIEW)", "Glass strip on the top edges stops bowing", "3")
                V.card(c, t, S("bottombrace"), E("space") + 0.2, "BOTTOM BRACE", "A must on bigger tanks, depending on size", "!")
                V.card(c, t, S("custom") - 0.1, E("custom") + 0.3, "EXAMPLE: 48 x 18 x 20 IN", "Braced: 6mm glass. Rimless: 10mm glass", "!")
                V.card(c, t, S("measure") - 0.1, E("measure") + 0.3, "NO WRONG ANSWER", "Choose your size, we advise the safe glass", "+")
                V.card(c, t, S("fit") - 0.1, E("buy") + 0.3, "WE BUILD THEM ALL", "Black or clear, rimless or braced", "+")
        if not (t >= S("outro") - 0.2):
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
