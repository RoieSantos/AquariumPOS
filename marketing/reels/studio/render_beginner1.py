"""Beginner fishkeeping Part 1 (setting up): counter -> bedroom cutaway (nightstand by a sunny window: algae, heat,
bending table) -> fish room with 5 setup steps -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_beginner1.py OUT.mp4 [seconds,csv]"""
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
def TC(): return E("shock") + 0.1           # table gives way

def sun_p(t): return ease((t - C0()) / 1.2)
def green_p(t): return keyed(t, [(C0() + 1.0, 0), (S("shock"), 0.7), (S("shock") + 1.2, 1)])
def bend_p(t): return keyed(t, [(S("shock") + 0.6, 0), (TC(), 0.6)])

def bedroom(c, t):
    d = t - TC()
    c.save()
    if 0 < d < 0.7:
        k = (0.7 - d) / 0.7 * 26; c.translate(k * math.sin(t * 97), k * math.cos(t * 83))
    # wall + floor
    c.set_source_rgb(0.96, 0.88, 0.76); c.paint()
    c.set_source_rgb(0.72, 0.52, 0.33); c.rectangle(-50, 1600, W + 100, 400); c.fill()
    c.set_source_rgba(0, 0, 0, 0.18); c.set_line_width(4)
    for x in range(-60, W + 60, 150):
        c.move_to(x, 1600); c.line_to(x - 60, H); c.stroke()
    c.set_source_rgb(0.95, 0.95, 0.93); c.rectangle(-50, 1570, W + 100, 34); c.fill()
    # window with the sun
    wx0, wy0, wx1, wy1 = 80, 300, 560, 900
    g = cairo.LinearGradient(0, wy0, 0, wy1); g.add_color_stop_rgb(0, 0.45, 0.75, 1); g.add_color_stop_rgb(1, 0.75, 0.9, 1)
    c.set_source(g); c.rectangle(wx0, wy0, wx1 - wx0, wy1 - wy0); c.fill()
    sp = sun_p(t)
    rg = cairo.RadialGradient(230, 440, 40, 230, 440, 200 + 60 * sp)
    rg.add_color_stop_rgba(0, 1, 0.95, 0.4, 1); rg.add_color_stop_rgba(1, 1, 0.9, 0.3, 0)
    c.set_source(rg); c.rectangle(wx0, wy0, wx1 - wx0, wy1 - wy0); c.fill()
    c.set_source_rgb(1, 0.85, 0.2); c.arc(230, 440, 70, 0, 6.28); c.fill()
    c.set_source_rgb(0.98, 0.98, 0.98); c.set_line_width(22); c.rectangle(wx0, wy0, wx1 - wx0, wy1 - wy0); c.stroke()
    c.set_line_width(12); c.move_to((wx0 + wx1) / 2, wy0); c.line_to((wx0 + wx1) / 2, wy1); c.move_to(wx0, (wy0 + wy1) / 2); c.line_to(wx1, (wy0 + wy1) / 2); c.stroke()
    c.set_source_rgb(0.92, 0.5, 0.55)
    for x in (wx0 - 70, wx1 + 10):
        c.move_to(x, wy0 - 40); c.curve_to(x + 30, wy0 + 250, x - 20, wy1 - 100, x + 20, wy1 + 60); c.line_to(x + 80, wy1 + 60)
        c.curve_to(x + 40, wy1 - 150, x + 90, wy0 + 200, x + 60, wy0 - 40); c.close_path(); c.fill()
    # table + tank geometry (drops and tilts when the legs give way)
    drop = 95 * ease(d / 0.25) if d > 0 else 0
    tilt = 0.09 * ease(d / 0.3) if d > 0 else 0
    b = bend_p(t) + (1.0 * ease(d / 0.25) if d > 0 else 0)
    wob = (5 * b * math.sin(t * 40)) if 0 < b < 0.9 else 0
    top = 1290 + drop
    # sunbeams onto the tank
    c.save(); c.set_source_rgba(1, 0.95, 0.5, 0.22 * sp)
    for i in range(3):
        sh = 10 * math.sin(t * 2 + i)
        c.move_to(170 + i * 120, 360); c.line_to(250 + i * 120, 360)
        c.line_to(620 + i * 140 + sh, top - 10); c.line_to(420 + i * 140 + sh, top - 10); c.close_path(); c.fill()
    c.restore()
    # legs
    c.set_source_rgb(0.55, 0.35, 0.2); c.set_line_width(26); c.set_line_cap(cairo.LINE_CAP_ROUND)
    for lx, dirn in ((430, -1), (730, 1)):
        c.move_to(lx + wob, top + 130); c.curve_to(lx + dirn * 70 * b, top + 210, lx + dirn * 90 * b, 1540, lx + dirn * 60 * b, 1595); c.stroke()
    if 0.15 < b < 1.0:
        c.set_source_rgba(0.9, 0.2, 0.2, 0.9); c.set_line_width(7)
        for lx, dirn in ((430, -1), (730, 1)):
            for k in range(3):
                yy = 1440 + k * 40
                c.move_to(lx + dirn * 110, yy); c.line_to(lx + dirn * 140, yy - 12); c.stroke()
    c.save(); c.translate(580 + wob, top); c.rotate(tilt)
    # drawer box + top board
    c.set_source_rgb(0.66, 0.44, 0.26); R.rrect(c, -180, 30, 360, 110, 10); c.fill_preserve()
    c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
    c.set_source_rgb(0.85, 0.7, 0.3); c.arc(0, 85, 12, 0, 6.28); c.fill()
    c.set_source_rgb(0.72, 0.5, 0.3); R.rrect(c, -205, 0, 410, 32, 8); c.fill_preserve(); c.set_source_rgb(*INK); c.stroke()
    # the tank (much wider than the table)
    tw, th = 600, 300; tx = -tw / 2; ty = -th
    gp = green_p(t)
    wg = cairo.LinearGradient(0, ty, 0, 0)
    wg.add_color_stop_rgba(0, lerp(0.55, 0.45, gp), lerp(0.85, 0.75, gp), lerp(0.98, 0.25, gp), 0.75)
    wg.add_color_stop_rgba(1, lerp(0.2, 0.2, gp), lerp(0.5, 0.45, gp), lerp(0.8, 0.12, gp), 0.85)
    c.set_source(wg); c.rectangle(tx, ty + 30, tw, th - 30); c.fill()
    c.set_source_rgb(0.8, 0.72, 0.55); c.rectangle(tx, -40, tw, 40); c.fill()
    rnd = random.Random(3)
    for i in range(int(70 * gp)):     # algae on the glass
        c.set_source_rgba(0.2, 0.55, 0.15, 0.75)
        c.arc(tx + rnd.random() * tw, ty + 30 + rnd.random() * (th - 70), 6 + rnd.random() * 10, 0, 6.28); c.fill()
    heat = keyed(t, [(C0() + 1.2, 0), (S("shock") + 0.5, 1)])
    for i, (fx, fy, col) in enumerate(((-150, -170, (1, 0.5, 0.1)), (60, -110, (1, 0.85, 0.2)), (180, -200, (0.95, 0.3, 0.4)))):
        x = fx + 40 * math.sin(t * 1.3 + i); y = fy + 10 * math.sin(t * 2 + i)
        c.save(); c.translate(x, y); c.scale(1 if math.cos(t * 1.3 + i) > 0 else -1, 1)
        c.set_source_rgb(*col); c.save(); c.scale(1, 0.55); c.arc(0, 0, 26, 0, 6.28); c.restore(); c.fill()
        c.move_to(-20, 0); c.line_to(-44, -16); c.line_to(-44, 16); c.close_path(); c.fill()
        c.set_source_rgb(0, 0, 0); c.arc(10, -4, 4, 0, 6.28); c.fill()
        if heat > 0.5:   # sweating fish
            c.set_source_rgba(0.6, 0.85, 1, 0.9); c.arc(22, -22 - 6 * ((t * 2 + i) % 1), 6, 0, 6.28); c.fill()
        c.restore()
    c.set_source_rgba(0.75, 0.92, 0.95, 0.2); c.rectangle(tx, ty, tw, th); c.fill()
    c.set_source_rgb(0.2, 0.45, 0.5); c.set_line_width(6); c.rectangle(tx, ty, tw, th); c.stroke()
    # thermometer
    c.set_source_rgb(1, 1, 1); R.rrect(c, tx + tw - 60, ty + 50, 26, 150, 13); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
    c.set_source_rgb(0.9, 0.15, 0.15); lvl = lerp(40, 135, heat)
    c.rectangle(tx + tw - 53, ty + 195 - lvl, 12, lvl); c.fill(); c.arc(tx + tw - 47, ty + 205, 18, 0, 6.28); c.fill()
    c.restore()
    # steam
    if heat > 0.4:
        c.set_source_rgba(1, 1, 1, 0.75 * min(1, (heat - 0.4) * 3)); c.set_line_width(8)
        for i in range(4):
            x0 = 380 + i * 120; y0 = top - 300 - 20 * ((t * 1.2 + i * 0.3) % 1)
            c.move_to(x0, y0); c.curve_to(x0 - 25, y0 - 40, x0 + 25, y0 - 80, x0, y0 - 120); c.stroke()
    # splash when it gives way
    if 0 < d < 1.4:
        rnd = random.Random(9)
        for i in range(40):
            vx = rnd.uniform(-700, 700); vy = rnd.uniform(-900, -250)
            x = 580 + vx * d; y = top - 150 + vy * d + 1300 * d * d
            if y < 1620:
                c.set_source_rgba(0.35, 0.65, 0.4, 0.85); c.arc(x, y, rnd.uniform(6, 14), 0, 6.28); c.fill()
    # banner
    txt = "" if NO_TEXT else "MEANWHILE, IN HER BEDROOM..."
    c.select_font_face("Anton"); c.set_font_size(64)
    te = c.text_extents(txt); bw = te.width + 70
    if txt: R.rrect(c, 540 - bw / 2, 300, bw, 110, 55); c.set_source_rgb(0.1, 0.1, 0.1); c.fill()
    c.set_source_rgb(1, 0.87, 0.15); c.move_to(540 - te.width / 2 - te.x_bearing, 355 - te.height / 2 - te.y_bearing); c.show_text(txt)
    c.restore()
    # quick white flash on the cuts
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

def measure_overlay(c, t):
    """World-space helpers on the monster tank: measuring arrow, spirit level, no-sun sign, filter."""
    y = 740
    a = S("adult") + 1.5
    if a < t < E("adult") + 0.4:
        k = ease((t - a) / 0.5)
        x0, x1 = 110, 970
        xm = lerp(540, x1, k); xl = lerp(540, x0, k)
        c.set_source_rgb(1, 0.87, 0.15); c.set_line_width(8)
        c.move_to(xl, y); c.line_to(xm, y); c.stroke()
        for xx, dd in ((xl, 1), (xm, -1)):
            c.move_to(xx, y); c.line_to(xx + 26 * dd, y - 18); c.line_to(xx + 26 * dd, y + 18); c.close_path(); c.fill()
        _label(c, "MEASURE FIRST", 540, y - 30, 84 * k + 1)
    a = S("rule") + 0.8
    if a < t < E("rule") + 0.4:   # spirit level on top of the tank, bubble settles in the middle
        k = ease((t - a) / 0.4); ly = 790 - 200 * (1 - k)
        c.save(); c.translate(450, ly)
        c.set_source_rgb(0.95, 0.75, 0.1); R.rrect(c, -230, -30, 460, 60, 12); c.fill_preserve()
        c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
        c.set_source_rgb(0.75, 0.95, 0.6); R.rrect(c, -70, -18, 140, 36, 18); c.fill_preserve(); c.stroke()
        bx = 45 * math.cos((t - a) * 6) * math.exp(-(t - a) * 1.6)
        c.set_source_rgb(1, 1, 1); c.arc(bx, 0, 13, 0, 6.28); c.fill()
        c.move_to(-25, -18); c.line_to(-25, 18); c.move_to(25, -18); c.line_to(25, 18); c.set_source_rgb(*INK); c.set_line_width(3); c.stroke()
        c.restore()
        if t > a + 1.6: _label(c, "LEVEL!", 820, ly + 25, 58, (0.4, 1, 0.5))
    a = S("custom") + 0.5
    if a < t < lerp(S("custom"), E("custom"), 0.52):   # sun with a red "no" sign
        k = ease((t - a) / 0.4)
        c.save(); c.translate(850, 720); c.scale(k * 0.8, k * 0.8)
        c.set_source_rgb(1, 0.82, 0.15)
        for i in range(12):
            ang = i * math.pi / 6 + t * 0.5
            c.move_to(70 * math.cos(ang), 70 * math.sin(ang)); c.line_to(105 * math.cos(ang), 105 * math.sin(ang))
        c.set_line_width(12); c.stroke(); c.arc(0, 0, 58, 0, 6.28); c.fill()
        c.set_source_rgb(0.9, 0.15, 0.15); c.set_line_width(16); c.arc(0, 0, 120, 0, 6.28); c.stroke()
        c.move_to(-85, -85); c.line_to(85, 85); c.stroke()
        c.restore()
    a = S("measure") + 0.4
    if a < t < E("measure") + 0.3:   # hang-on-back filter on the tank rim with water flowing back in
        k = ease((t - a) / 0.4); fx, fy = 830, 760 - 250 * (1 - k)
        c.save(); c.translate(fx, fy)
        c.set_source_rgb(0.15, 0.15, 0.17); R.rrect(c, -70, -60, 140, 210, 16); c.fill_preserve()
        c.set_source_rgb(0.6, 0.6, 0.6); c.set_line_width(5); c.stroke()
        c.set_source_rgb(0.3, 0.75, 0.95); R.rrect(c, -55, -50, 110, 30, 8); c.fill()
        c.set_source_rgb(0.1, 0.1, 0.1); c.rectangle(-120, -40, 60, 18); c.fill()
        for i in range(6):   # outflow
            ph = (t * 2 + i / 6) % 1
            c.set_source_rgba(0.6, 0.9, 1, 0.9 * (1 - ph)); c.arc(-125 - 10 * ph, -15 + ph * 120, 9, 0, 6.28); c.fill()
        c.restore()
        if t > a + 0.5: _label(c, "FILTER", fx - 260, fy + 40, 76)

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
                V.card(c, t, C1() + 0.4, E("wontfit") + 0.3, "BEDSIDE TABLE + SUNNY WINDOW", "Algae, hot water, and a table that can't hold the weight", "!", (0.8, 0.2, 0.2))
            if t >= TSW and t < S("outro") - 0.7:
                location_tag(c, t)
                V.card(c, t, S("adult") + 0.3, E("adult") + 0.3, "STEP 1: KNOW YOUR SPACE", "Measure L x W x H before you buy", "1")
                V.card(c, t, S("height") - 0.1, E("height") + 0.3, "STEP 2: USE A REAL STAND", "1 liter = about 1 kg. 75 gal = about 280 kg!", "2")
                V.card(c, t, S("rule") - 0.1, E("rule") + 0.3, "STEP 3: MAKE SURE IT'S LEVEL", "Check stand AND tank. Uneven = glass stress", "3")
                pm = lerp(S("custom"), E("custom"), 0.52)
                V.card(c, t, S("custom") - 0.1, pm, "STEP 4: PLACEMENT (BEGINNERS)", "No direct sun (algae + heat). Near an outlet", "4")
                V.card(c, t, pm, E("custom") + 0.3, "PRO NOTE", "Sun-tanning arowanas? That's advanced", "i", (0.2, 0.4, 0.75))
                V.card(c, t, S("measure") - 0.1, E("measure") + 0.3, "STEP 5: GET A GOOD FILTER", "It holds the good bacteria that keep fish alive", "5")
                V.card(c, t, S("fit") - 0.1, E("buy") + 0.3, "TRICKY SPACE?", "We build custom tanks and stands to fit", "+")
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
