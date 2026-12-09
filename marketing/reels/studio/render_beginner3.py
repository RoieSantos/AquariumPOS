"""Beginner fishkeeping Part 3 (adding fish): counter (one bag, big + small fish) -> bedroom cutaway (bag dumped in,
big fish chases small) -> fish room: choose, acclimate, few at a time, feed lightly, water changes -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_beginner3.py OUT.mp4 [seconds,csv]"""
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

# ---------------- shop scene
TANK = (420, 1150, 240, 180)  # small 2ft tank on the counter (x, y, w, h)

def C0(): return E("grow") + 0.25          # cut to the bedroom
def C1(): return S("wontfit") - 0.15        # back to the shop
def DUMP(): return C0() + 0.7               # bag tipped in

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
    if S("forever") - 0.1 < t < E("forever") + 0.4: p.update(look=-0.2, look_y=-0.6, raise_=1.0, pupil=1.4)   # dreamy
    if C1() < t < S("follow"): p.update(look=-0.5, raise_=1.2, brow=0.1, pupil=0.75, smile=-0.6, mouth=max(p["mouth"], 0.15))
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
    oy = 930 + V.CHAR_DY - (abs(math.sin(t * 13)) * 12 if om else 4 * math.sin(t * 1.8))
    nod = 10 * max(0.0, math.sin(t * 5)) if (R.talking("own", t) and S("height") < t < E("measure")) else 0
    ky = 935 + V.CHAR_DY - (abs(math.sin(t * 13 + 1)) * 12 if km else 4 * math.sin(t * 1.6 + 1)) + nod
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
    c.save(); c.translate(0, 45)
    _overlays(c, t)
    c.restore()

def _overlays(c, t):
    a = S("adult") + 0.5
    if a < t < E("adult") + 0.3:   # good pair vs bad pair
        k = ease((t - a) / 0.4)
        fish(c, 260, 720, 55, (0.45, 0.5, 0.6), 1, t, big=True); fish(c, 380, 735, 16, (1, 0.55, 0.15), 1, t, sweat=True)
        _check(c, 320, 800, k * 0.85, ok=False)
        if t > a + 1.2:
            k2 = ease((t - a - 1.2) / 0.4)
            fish(c, 720, 720, 22, (1, 0.55, 0.15), 1, t); fish(c, 830, 745, 22, (0.3, 0.75, 1), -1, t)
            _check(c, 775, 800, k2 * 0.85, ok=True)
    a = S("height") + 0.3
    if a < t < E("height") + 0.3:   # floating bag + timer, then cups
        dur = E("height") - S("height")
        bag(c, 330, 760 + 8 * math.sin(t * 2), 0.75, t)
        frac = min(1, (t - a) / (dur * 0.45))
        _clock(c, 600, 730, 70, frac, "15-20 MIN")
        if t > S("height") + dur * 0.5:
            n = min(4, 1 + int((t - S("height") - dur * 0.5) / (dur * 0.12)))
            c.save(); c.translate(840, 720); c.rotate(-0.5)
            c.set_source_rgb(1, 1, 1); c.move_to(-35, -40); c.line_to(35, -40); c.line_to(25, 40); c.line_to(-25, 40); c.close_path(); c.fill_preserve()
            c.set_source_rgb(*INK); c.set_line_width(4); c.stroke(); c.restore()
            _label(c, f"CUP x{n}", 840, 810, 48, (1, 0.87, 0.15)); _label(c, "EVERY 5 MIN", 840, 850, 34, (1, 1, 1))
    a = S("rule") + 0.2
    if a < t < E("rule") + 0.3:   # net the fish in, bag water X, lights off
        dur = E("rule") - S("rule"); k = min(1, (t - a) / (dur * 0.45))
        nx = lerp(330, 640, ease(k)); ny = 720 - 90 * math.sin(k * math.pi)
        bag(c, 300, 760, 0.7, t, inside=False)
        c.set_source_rgb(0.4, 0.3, 0.2); c.set_line_width(8); c.move_to(nx, ny); c.line_to(nx + 120, ny - 150); c.stroke()
        c.set_source_rgba(0.2, 0.6, 0.3, 0.8); c.arc(nx, ny, 45, 0, math.pi); c.close_path(); c.fill()
        fish(c, nx, ny + 8, 16, (1, 0.55, 0.15), 1, t)
        _label(c, "NO BAG WATER", 300, 845, 40, (1, 0.4, 0.4))
        if t > S("rule") + dur * 0.6:
            kk = ease((t - S("rule") - dur * 0.6) / 0.5)
            c.set_source_rgba(0.02, 0.03, 0.1, 0.45 * kk); c.rectangle(-300, 400, 1700, 700); c.fill()
            c.set_source_rgb(1, 0.95, 0.6); c.arc(820, 700, 50, 0, 6.28); c.fill()
            c.set_source_rgba(0.02, 0.03, 0.1, 1); c.arc(845, 685, 45, 0, 6.28); c.fill()
            _label(c, "LIGHTS OFF", 820, 820, 50, (1, 0.95, 0.6))
    a = S("custom") + 0.2
    if a < t < E("custom") + 0.3:   # fish arrive a few at a time + calendar
        dur = E("custom") - S("custom")
        cols = ((1, 0.55, 0.15), (0.3, 0.75, 1), (1, 0.85, 0.2))
        for i in range(3):
            if t > a + i * 0.5:
                fish(c, 230 + i * 110, 730 + 20 * math.sin(t * 2 + i), 22, cols[i], 1, t)
        if t > S("custom") + dur * 0.45:
            kk = ease((t - S("custom") - dur * 0.45) / 0.4)
            c.save(); c.translate(780, 740); c.scale(kk, kk)
            c.set_source_rgb(1, 1, 1); R.rrect(c, -110, -90, 220, 190, 16); c.fill()
            c.set_source_rgb(0.85, 0.15, 0.15); R.rrect(c, -110, -90, 220, 50, 16); c.fill()
            c.set_source_rgb(*INK); c.set_line_width(5); R.rrect(c, -110, -90, 220, 190, 16); c.stroke()
            c.select_font_face("Anton"); c.set_font_size(60); te = c.text_extents("1-2"); c.move_to(-te.width / 2 - te.x_bearing, 40); c.show_text("1-2")
            c.set_font_size(34); te = c.text_extents("WEEKS"); c.move_to(-te.width / 2 - te.x_bearing, 85); c.show_text("WEEKS")
            c.restore()
            _label(c, "THEN ADD MORE", 560, 760, 40, (1, 1, 1))
    a = S("measure") + 0.2
    if a < t < E("measure") + 0.3:   # pinch vs whole can, 2-minute timer
        dur = E("measure") - S("measure")
        c.set_source_rgb(0.85, 0.55, 0.25)
        for i in range(5):
            c.arc(250 + (i % 3) * 18, 700 + ((t * 1.2 + i * 0.2) % 1) * 120, 6, 0, 6.28); c.fill()
        _check(c, 270, 830, 0.85, ok=True)
        if t > S("measure") + dur * 0.3:
            c.save(); c.translate(500, 730); c.rotate(0.4)
            c.set_source_rgb(0.9, 0.3, 0.2); R.rrect(c, -50, -70, 100, 140, 12); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
            c.restore()
            c.set_source_rgb(0.85, 0.55, 0.25)
            for i in range(25):
                c.arc(470 + (i % 6) * 18, 790 + ((t * 0.8 + i * 0.13) % 1) * 80, 6, 0, 6.28); c.fill()
            _check(c, 500, 830, 0.85, ok=False)
        if t > S("measure") + dur * 0.55:
            _clock(c, 800, 730, 70, min(1, (t - S("measure") - dur * 0.55) / 1.5), "2 MINUTES")
    a = S("fit") + 0.2
    if a < t < E("fit") + 0.3:   # weekly calendar ticks + gravel vacuum
        dur = E("fit") - S("fit")
        c.set_source_rgb(1, 1, 1); R.rrect(c, 160, 650, 420, 200, 16); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
        c.select_font_face("Anton"); c.set_font_size(36); c.set_source_rgb(0.85, 0.15, 0.15); c.move_to(185, 695); c.show_text("EVERY WEEK: 25%")
        for i in range(4):
            if t > a + 0.4 + i * 0.4: _check(c, 215 + i * 105, 780, 0.7, ok=True)
        if t > S("fit") + dur * 0.4:   # siphon tube into the gravel
            c.set_source_rgba(0.85, 0.95, 1, 0.9); c.set_line_width(26); c.move_to(780, 600); c.line_to(820, 880); c.stroke()
            c.set_source_rgb(0.2, 0.2, 0.2); c.set_line_width(10); c.move_to(780, 600); c.curve_to(760, 520, 900, 500, 960, 560); c.stroke()
            for i in range(5):
                ph = (t * 1.5 + i / 5) % 1
                c.set_source_rgb(0.5, 0.35, 0.2); c.arc(815 - 30 * ph, 870 - 250 * ph, 6, 0, 6.28); c.fill()
            _label(c, "VACUUM GRAVEL", 700, 630, 40, (1, 1, 1))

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

def location_tag(c, t):
    if NO_TEXT: return   # cover frames: no captions/cards
    a0, a1 = TSW + 0.4, S("adult") - 0.1
    if not (a0 < t < a1): return
    k = ease((t - a0) / 0.2) * (1 - ease((t - a1 + 0.2) / 0.2))
    c.save(); c.translate(540, 400); c.scale(k, k)
    c.select_font_face("Anton"); c.set_font_size(80); txt = "THE FISH ROOM"
    te = c.text_extents(txt); bw = te.width + 80
    rrect(c, -bw / 2, -65, bw, 130, 65); c.set_source_rgb(*GREEN); c.fill_preserve()
    c.set_source_rgb(1, 1, 1); c.set_line_width(6); c.stroke()
    c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.show_text(txt)
    c.restore()

def main():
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
        if C0() < t < C1():
            bedroom(c, t)
        elif t < TSW:
            part1(c, t, bg1)
        else:
            s, cx, cy = camera2(t)
            c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
            c.set_source_surface(room, 0, 0); c.paint()
            V.room_small_tanks(c, t); V.draw_tank(c, t, layers)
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
            if t < TSW and not (C0() < t < C1()):
                V.card(c, t, C1() + 0.4, E("wontfit") + 0.3, "BIG FISH EAT SMALL FISH", "And never dump the bag water in", "!", (0.8, 0.2, 0.2))
            if t >= TSW and t < S("outro") - 0.7:
                location_tag(c, t)
                V.card(c, t, S("adult") + 0.2, E("adult") + 0.3, "STEP 1: CHOOSE WISELY", "Healthy, gets along, check adult size", "1")
                V.card(c, t, S("height") - 0.1, E("height") + 0.3, "STEP 2: ACCLIMATE", "Float 15-20 min, add a cup every 5 min (3-4x)", "2")
                V.card(c, t, S("rule") - 0.1, E("rule") + 0.3, "THEN...", "Net them in, no bag water, lights off a few hours", "2")
                V.card(c, t, S("custom") - 0.1, E("custom") + 0.3, "STEP 3: A FEW AT A TIME", "Wait 1-2 weeks before adding more", "3")
                V.card(c, t, S("measure") - 0.1, E("measure") + 0.3, "STEP 4: FEED LIGHTLY", "What they finish in 2 min, 1-2x a day", "4")
                V.card(c, t, S("fit") - 0.1, E("fit") + 0.3, "STEP 5: WATER CHANGES", "About 25% weekly, vacuum gravel, conditioner", "5")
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
