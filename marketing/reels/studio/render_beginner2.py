"""Beginner fishkeeping Part 2 (cycling): counter -> day-3 bedroom cutaway (crowded new tank, ammonia meter,
gasping fish) -> fish room: conditioner, filter 24/7, nitrogen cycle, how long to cycle, testing -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_beginner2.py OUT.mp4 [seconds,csv]"""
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

def C0(): return E("grow") + 0.25          # cut to the bedroom, day 3
def C1(): return S("wontfit") - 0.15        # back to the shop

def amm_p(t): return keyed(t, [(C0() + 0.4, 0.15), (S("shock") + 0.3, 1.0)])

def bedroom(c, t):
    """Day 3: tank on a proper stand (she learned Part 1!), packed with fish, cloudy, ammonia meter in the red."""
    c.set_source_rgb(0.96, 0.88, 0.76); c.paint()
    c.set_source_rgb(0.72, 0.52, 0.33); c.rectangle(-50, 1600, W + 100, 400); c.fill()
    c.set_source_rgba(0, 0, 0, 0.18); c.set_line_width(4)
    for x in range(-60, W + 60, 150):
        c.move_to(x, 1600); c.line_to(x - 60, H); c.stroke()
    c.set_source_rgb(0.95, 0.95, 0.93); c.rectangle(-50, 1570, W + 100, 34); c.fill()
    # window far away on the right, curtain closed a bit (no direct sun this time)
    c.set_source_rgb(0.6, 0.82, 1); c.rectangle(820, 330, 220, 420); c.fill()
    c.set_source_rgb(0.98, 0.98, 0.98); c.set_line_width(18); c.rectangle(820, 330, 220, 420); c.stroke()
    c.set_source_rgb(0.92, 0.5, 0.55); c.rectangle(800, 300, 120, 480); c.fill()
    # proper black stand
    c.set_source_rgb(0.13, 0.13, 0.14); R.rrect(c, 160, 1290, 760, 300, 10); c.fill()
    c.set_source_rgb(0.25, 0.25, 0.27); c.rectangle(190, 1320, 340, 240); c.fill(); c.rectangle(550, 1320, 340, 240); c.fill()
    c.set_source_rgb(0.6, 0.6, 0.6); c.arc(510, 1440, 9, 0, 6.28); c.fill(); c.arc(570, 1440, 9, 0, 6.28); c.fill()
    # tank
    tx, ty, tw, th = 170, 900, 740, 390
    am = amm_p(t)
    g = cairo.LinearGradient(0, ty, 0, ty + th)
    g.add_color_stop_rgba(0, 0.6, 0.82, 0.95, 0.8); g.add_color_stop_rgba(1, 0.3, 0.55, 0.8, 0.85)
    c.set_source(g); c.rectangle(tx, ty + 30, tw, th - 30); c.fill()
    c.set_source_rgb(0.82, 0.74, 0.58); c.rectangle(tx, ty + th - 45, tw, 45); c.fill()
    # 20 crowded fish, rising to the surface and gasping as ammonia climbs
    rnd = random.Random(21)
    cols = [(1, 0.5, 0.1), (1, 0.85, 0.2), (0.3, 0.8, 1), (0.95, 0.3, 0.4), (0.6, 0.4, 1), (1, 1, 1)]
    for i in range(20):
        bx = tx + 50 + rnd.random() * (tw - 100); by = ty + 90 + rnd.random() * (th - 170)
        ph = rnd.random() * 6.28; col = rnd.choice(cols); sz = rnd.uniform(18, 26)
        up = ease(keyed(t, [(C0() + 0.8 + i * 0.05, 0), (S("shock") - 0.2, 1)]))
        fx = bx + 25 * math.sin(t * 1.5 + ph); fy = lerp(by, ty + 62 + (i % 3) * 6, up) + 4 * math.sin(t * 5 + ph)
        d = 1 if math.cos(t * 1.5 + ph) > 0 else -1
        c.save(); c.translate(fx, fy); c.scale(d, 1); c.rotate(-0.6 * up)
        c.set_source_rgb(*col); c.save(); c.scale(1, 0.55); c.arc(0, 0, sz, 0, 6.28); c.restore(); c.fill()
        c.move_to(-sz * 0.8, 0); c.line_to(-sz * 1.6, -sz * 0.55); c.line_to(-sz * 1.6, sz * 0.55); c.close_path(); c.fill()
        c.set_source_rgb(0, 0, 0); c.arc(sz * 0.4, -sz * 0.15, 3, 0, 6.28); c.fill()
        if up > 0.6:   # gasping mouth
            c.set_source_rgb(0.3, 0.05, 0.05); c.arc(sz * 0.95, -sz * 0.05, 4 + 2 * abs(math.sin(t * 9 + ph)), 0, 6.28); c.fill()
        c.restore()
    # cloudy haze
    c.set_source_rgba(0.95, 0.95, 0.9, 0.45 * am); c.rectangle(tx, ty + 30, tw, th - 75); c.fill()
    c.set_source_rgba(0.75, 0.92, 0.95, 0.18); c.rectangle(tx, ty, tw, th); c.fill()
    c.set_source_rgb(0.2, 0.45, 0.5); c.set_line_width(7); c.rectangle(tx, ty, tw, th); c.stroke()
    # little filter (it's on, but brand new: no bacteria yet)
    c.set_source_rgb(0.15, 0.15, 0.17); R.rrect(c, tx + tw - 120, ty - 40, 100, 150, 12); c.fill()
    # ammonia meter
    mx, my, mr = 540, 650, 150
    c.set_source_rgb(1, 1, 1); c.arc(mx, my, mr, math.pi, 2 * math.pi); c.close_path(); c.fill_preserve()
    c.set_source_rgb(*INK); c.set_line_width(6); c.stroke()
    for k, col in enumerate(((0.3, 0.75, 0.35), (0.95, 0.8, 0.2), (0.9, 0.2, 0.2))):
        c.set_source_rgb(*col); c.set_line_width(26)
        c.arc(mx, my, mr - 24, math.pi + k * math.pi / 3, math.pi + (k + 1) * math.pi / 3); c.stroke()
    ang = math.pi + am * math.pi * 0.95 + 0.04 * math.sin(t * 30) * am
    c.set_source_rgb(*INK); c.set_line_width(9); c.move_to(mx, my); c.line_to(mx + (mr - 30) * math.cos(ang), my + (mr - 30) * math.sin(ang)); c.stroke()
    c.arc(mx, my, 14, 0, 6.28); c.fill()
    c.select_font_face("Anton"); c.set_font_size(54); tx2 = "AMMONIA"; te = c.text_extents(tx2)
    c.move_to(mx - te.width / 2 - te.x_bearing, my + 70); c.text_path(tx2)
    c.set_source_rgb(0, 0, 0); c.set_line_width(10); c.stroke_preserve(); c.set_source_rgb(0.95, 0.25, 0.25) if am > 0.66 else c.set_source_rgb(1, 1, 1); c.fill()
    # banner
    txt = "" if NO_TEXT else "DAY 3, IN HER BEDROOM..."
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

def measure_overlay(c, t):
    """World-space helpers over the monster tank (visible band ~ y 640-880)."""
    # step 1: conditioner bottle pours, chlorine bubbles pop
    a = S("adult") + 0.6
    if a < t < E("adult") + 0.3:
        k = ease((t - a) / 0.4)
        c.save(); c.translate(300, 700 - 200 * (1 - k)); c.rotate(-0.9 * k)
        c.set_source_rgb(0.2, 0.5, 0.9); R.rrect(c, -40, -80, 80, 150, 14); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
        c.set_source_rgb(1, 1, 1); R.rrect(c, -30, -30, 60, 50, 6); c.fill(); c.set_source_rgb(0.2, 0.5, 0.9); c.rectangle(-14, -110, 28, 30); c.fill()
        c.restore()
        for i in range(6):   # drops
            ph = (t * 1.6 + i / 6) % 1
            c.set_source_rgba(0.3, 0.6, 1, 0.9 * (1 - ph)); c.arc(240 + 6 * math.sin(i), 640 + ph * 200, 8, 0, 6.28); c.fill()
        for i in range(5):   # Cl bubbles that pop over time
            pt = a + 1.0 + i * 0.6
            if t < pt + 0.25:
                x, y = 430 + i * 110, 780 - 15 * math.sin(t * 3 + i)
                rr = 34 if t < pt else 34 * (1 + (t - pt) * 4)
                al = 1 if t < pt else max(0, 1 - (t - pt) * 4)
                c.set_source_rgba(0.9, 0.95, 0.5, 0.85 * al); c.arc(x, y, rr, 0, 6.28); c.fill()
                c.set_source_rgba(0, 0, 0, al); c.select_font_face("Anton"); c.set_font_size(30); c.move_to(x - 14, y + 11); c.show_text("Cl")
    # step 2: filter running with a 24/7 badge and bacteria inside
    a = S("height") + 0.4
    if a < t < E("height") + 0.3:
        k = ease((t - a) / 0.4); fx, fy = 830, 760 - 250 * (1 - k)
        c.save(); c.translate(fx, fy)
        c.set_source_rgb(0.15, 0.15, 0.17); R.rrect(c, -80, -70, 160, 220, 16); c.fill_preserve()
        c.set_source_rgb(0.6, 0.6, 0.6); c.set_line_width(5); c.stroke()
        c.set_source_rgb(0.1, 0.1, 0.1); c.rectangle(-140, -50, 62, 18); c.fill()
        for i in range(6):
            ph = (t * 2 + i / 6) % 1
            c.set_source_rgba(0.6, 0.9, 1, 0.9 * (1 - ph)); c.arc(-145 - 10 * ph, -25 + ph * 120, 9, 0, 6.28); c.fill()
        c.restore()
        for i in range(4): _bacteria(c, fx - 40 + (i % 2) * 70, fy - 20 + (i // 2) * 60, t, 1.0)
        _pill(c, fx - 330, fy, "ON 24/7", (0.15, 0.6, 0.35), k)
    # step 3: ammonia -> nitrite -> nitrate with munching bacteria
    a = S("rule") + 0.3
    if a < t < E("rule") + 0.3:
        dur = E("rule") - S("rule")
        items = (("AMMONIA", (0.85, 0.2, 0.2), 285), ("NITRITE", (0.95, 0.55, 0.1), 540), ("NITRATE", (0.3, 0.65, 0.3), 795))
        for i, (txt, col, x) in enumerate(items):
            ti = a + i * dur * 0.3
            if t > ti:
                _pill(c, x, 760, txt, col, ease((t - ti) / 0.3))
                if i:
                    k = ease((t - ti + 0.2) / 0.3)
                    x0 = items[i - 1][2] + 92; x1 = lerp(x0, x - 92, k)
                    c.set_source_rgb(1, 1, 1); c.set_line_width(8); c.move_to(x0, 760); c.line_to(x1, 760); c.stroke()
                    c.move_to(x1 + 6, 760); c.line_to(x1 - 16, 746); c.line_to(x1 - 16, 774); c.close_path(); c.fill()
                    _bacteria(c, (x0 + x - 92) / 2, 715, t, 1.0)
        if t > a + dur * 0.75: _label(c, "MUCH SAFER!", 795, 845, 50, (0.5, 1, 0.55))
    # step 4: test tubes changing to the right colours, then a big check
    a = S("measure") + 0.3
    if a < t < E("measure") + 0.3:
        k = ease((t - a) / 0.4)
        tubes = (("NH3", (0.95, 0.95, 0.4), "0"), ("NO2", (0.6, 0.8, 1), "0"), ("NO3", (1, 0.75, 0.45), "<20"))
        for i, (nm, col, val) in enumerate(tubes):
            x = 330 + i * 210; y = 760 - 260 * (1 - k)
            fill = ease((t - a - 0.5 - i * 0.5) / 0.5)
            c.set_source_rgba(1, 1, 1, 0.9); R.rrect(c, x - 26, y - 90, 52, 170, 26); c.fill()
            c.set_source_rgb(*[lerp(0.85, cc, fill) for cc in col]); R.rrect(c, x - 20, y - 20, 40, 94, 20); c.fill()
            c.set_source_rgb(*INK); c.set_line_width(4); R.rrect(c, x - 26, y - 90, 52, 170, 26); c.stroke()
            _label(c, f"{nm} {val}", x, y + 130, 40, (1, 1, 1))
        if t > a + 2.2:
            kk = ease((t - a - 2.2) / 0.3)
            c.save(); c.translate(870, 760); c.scale(kk, kk)
            c.set_source_rgb(0.2, 0.75, 0.3); c.arc(0, 0, 70, 0, 6.28); c.fill()
            c.set_source_rgb(1, 1, 1); c.set_line_width(16); c.move_to(-30, 0); c.line_to(-8, 25); c.line_to(35, -25); c.stroke()
            c.restore()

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
                V.card(c, t, C1() + 0.4, E("wontfit") + 0.3, "NEW TANK SYNDROME", "Too many fish + no bacteria = ammonia spike", "!", (0.8, 0.2, 0.2))
            if t >= TSW and t < S("outro") - 0.7:
                location_tag(c, t)
                V.card(c, t, S("adult") + 0.3, E("adult") + 0.3, "STEP 1: WATER CONDITIONER", "Every time you add tap water", "1")
                V.card(c, t, S("height") - 0.1, E("height") + 0.3, "STEP 2: FILTER ON, 24/7", "Bacteria live here. Never rinse it in tap water", "2")
                V.card(c, t, S("rule") - 0.1, E("space") + 0.2, "STEP 3: THE NITROGEN CYCLE", "Bacteria: ammonia > nitrite > nitrate", "3")
                how_long_panel(c, t)
                V.card(c, t, S("measure") - 0.1, E("measure") + 0.3, "STEP 4: TEST YOUR WATER", "Ammonia 0, nitrite 0, nitrate under 40 (aim under 20)", "4")
                V.card(c, t, S("fit") - 0.1, E("buy") + 0.3, "WE'VE GOT YOU", "Test kits, Safe Start, filter wool at both branches", "+")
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
