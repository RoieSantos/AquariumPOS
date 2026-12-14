"""Aquarium filters Part 1: AIO, top filter, canister, trickle (wet/dry). One showroom scene (helpers from render_sump.py):
the customer panics ("there are MORE filters?!"), then one big tank per filter slides in with its water flow
animated, tags and cards -> outro that teases Part 2.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_filters1.py OUT.mp4 [frames,csv]"""
import os, sys, math, subprocess
import os as _os
NO_TEXT = bool(_os.environ.get("NO_TEXT"))
ASSETS = _os.environ.get("REEL_ASSETS", _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), "assets"))
OUT = sys.argv[1]; ONLY = sys.argv[2] if len(sys.argv) > 2 else None
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.argv = ["render2.py", OUT]
import cairo
from PIL import Image
import render as R
import render2 as V
from render import keyed, lerp, ease, rrect, INK, W, H, FPS

R.TIPS = []
V.drain_amt = lambda t: 0.0
R.TITLE = R.SYNC.get("title", R.TITLE)
R.CAPTION_Y = 1560
S, E = V.S, V.E
DUR = R.SYNC["dur"]
GREEN = V.GREEN
RED = (0.8, 0.2, 0.2)
BLUE = (0.1, 0.45, 0.85)
WATER = (0.35, 0.72, 0.95)
_o0, _o1 = V.T["outro"]; V.T["outro"] = (_o0 + 0.62 * (_o1 - _o0), _o1)   # outro screen slides in late

# ---------------- stage (screen coordinates): one big tank
X0, X1, TT, TB = 170, 910, 700, 970
DX, DY = 34, -26
SB = 1110
CH = X1 - 190          # AIO: chamber section starts here (side filter)

def quad(c, pts):
    c.move_to(*pts[0]); [c.line_to(*p) for p in pts[1:]]; c.close_path()

def path_pt(pts, u):
    segs = [math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(len(pts) - 1)]
    d = u * sum(segs)
    for i, L in enumerate(segs):
        if d <= L or i == len(segs) - 1:
            f = min(1, d / L) if L else 0
            return lerp(pts[i][0], pts[i + 1][0], f), lerp(pts[i][1], pts[i + 1][1], f)
        d -= L

def pipe(c, pts, w=12, col=(0.85, 0.87, 0.9)):
    c.set_line_cap(cairo.LINE_CAP_ROUND); c.set_line_join(cairo.LINE_JOIN_ROUND)
    c.move_to(*pts[0]); [c.line_to(*p) for p in pts[1:]]
    c.set_source_rgb(*INK); c.set_line_width(w + 6); c.stroke_preserve()
    c.set_source_rgb(*col); c.set_line_width(w); c.stroke()

def flow_dots(c, t, pts, speed, n, strong=True):
    for i in range(n):
        x, y = path_pt(pts, (t * speed + i / n) % 1)
        c.arc(x, y, 7 if strong else 4, 0, 6.28); c.set_source_rgba(0.2, 0.6, 1, 0.95 if strong else 0.5); c.fill()

def fish_school(c, t, x0, x1, y0, y1, n, seed):
    cols = [(1, 0.55, 0.1), (0.95, 0.85, 0.2), (0.9, 0.25, 0.3), (0.3, 0.8, 0.95)]
    for j in range(n):
        ph = j * 1.9 + seed; sp = 0.3 + 0.06 * (j % 3)
        u = (math.sin(t * sp + ph) + 1) / 2; dirn = 1 if math.cos(t * sp + ph) > 0 else -1
        V.small_fish(c, lerp(x0 + 25, x1 - 25, u), lerp(y0 + 20, y1 - 20, (j * 0.41 + seed * 0.13) % 1) + 4 * math.sin(t * 2 + ph),
                     dirn, cols[(j + seed) % 4], t, ph, 14)

def tank_body(c, x1w=X1):
    quad(c, [(X0 + DX, TT + DY), (X1 + DX, TT + DY), (X1 + DX, TB + DY), (X0 + DX, TB + DY)]); c.set_source_rgba(0.75, 0.92, 0.95, 0.18); c.fill()
    wl = TT + 18
    g = cairo.LinearGradient(0, wl, 0, TB); g.add_color_stop_rgba(0, *WATER, 0.65); g.add_color_stop_rgba(1, 0.12, 0.45, 0.75, 0.8)
    quad(c, [(X0, wl), (X1, wl), (X1 + DX, wl + DY), (X1 + DX, TB + DY), (X1, TB), (X0, TB)]); c.set_source(g); c.fill()
    c.set_source_rgb(0.75, 0.65, 0.45); c.rectangle(X0 + 3, TB - 16, x1w - X0 - 6, 14); c.fill()

def tank_glass(c):
    c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(5)
    c.rectangle(X0, TT, X1 - X0, TB - TT); c.stroke()
    c.move_to(X0, TT); c.line_to(X0 + DX, TT + DY); c.line_to(X1 + DX, TT + DY); c.line_to(X1, TT); c.stroke()
    c.move_to(X1 + DX, TT + DY); c.line_to(X1 + DX, TB + DY); c.line_to(X1, TB); c.stroke()
    c.set_source_rgba(1, 1, 1, 0.3); c.set_line_width(6); c.move_to(X0 + 20, TT + 16); c.line_to(X0 + 50, TT + 70); c.stroke()

def stand(c):
    c.set_source_rgb(0.12, 0.12, 0.15)
    rrect(c, X0 - 10, TB, X1 - X0 + 20, 22, 4); c.fill()
    for x in (X0 - 10, X1 - 10): c.rectangle(x, TB, 20, SB - TB); c.fill()
    rrect(c, X0 - 10, SB - 24, X1 - X0 + 20, 22, 4); c.fill()

def media(c, x, y, w, h, kind):
    if kind == "sponge":
        c.set_source_rgb(0.95, 0.95, 0.95); rrect(c, x, y, w, h, 6); c.fill()
        c.set_source_rgba(0.7, 0.7, 0.75, 1)
        for i in range(int(w * h / 260)): c.arc(x + 6 + (i * 37) % max(1, w - 12), y + 6 + (i * 53) % max(1, h - 12), 2, 0, 6.28); c.fill()
    elif kind == "bio":
        c.set_source_rgb(0.25, 0.45, 0.9); rrect(c, x, y, w, h, 6); c.fill()
        c.set_source_rgb(0.85, 0.9, 1); c.set_line_width(3)
        for i in range(int(w / 22)):
            for j in range(int(h / 22)): c.arc(x + 11 + i * 22, y + 11 + j * 22, 6, 0, 6.28); c.stroke()
    else:   # carbon
        c.set_source_rgb(0.14, 0.14, 0.16); rrect(c, x, y, w, h, 6); c.fill()

# ---------------- the three filters
def draw_aio(c, t, active):
    tank_body(c)
    fish_school(c, t, X0, CH, TT + 40, TB - 20, 6, 1)
    # chamber section (side filter): divider walls, media, heater, return pump
    c.set_source_rgba(0.1, 0.15, 0.2, 0.35); c.rectangle(CH, TT + 30, X1 - CH, TB - TT - 30); c.fill()
    walls = [(CH, TT + 34, TB), (CH + 70, TT + 18, TB - 40), (CH + 130, TT + 60, TB)]
    c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(5)
    for x, y0, y1 in walls: c.move_to(x, y0); c.line_to(x, y1); c.stroke()
    media(c, CH + 10, TT + 70, 52, 80, "sponge"); media(c, CH + 10, TT + 160, 52, 90, "bio")
    media(c, CH + 78, TT + 110, 46, 120, "carbon")
    c.set_source_rgb(0.85, 0.15, 0.15); rrect(c, CH + 145, TT + 60, 14, 150, 6); c.fill()   # heater
    c.set_source_rgb(0.1, 0.1, 0.1); rrect(c, CH + 142, TT + 50, 20, 22, 4); c.fill()
    c.set_source_rgb(0.15, 0.15, 0.18); rrect(c, CH + 140, TB - 54, 44, 38, 6); c.fill()      # return pump
    ret = [(CH + 162, TB - 54), (CH + 170, TT + 4), (CH - 60, TT + 4), (CH - 60, TT + 40)]
    pipe(c, ret, 10)
    if active:
        path = [(CH - 40, TT + 30), (CH + 30, TT + 24), (CH + 30, TB - 30), (CH + 100, TB - 50), (CH + 100, TT + 70),
                (CH + 150, TT + 50), (CH + 160, TB - 60)]
        flow_dots(c, t, path, 0.35, 9); flow_dots(c, t, ret, 0.5, 6)
    tank_glass(c)

def canister_parts():
    cx0, cx1, cy0, cy1 = 470, 610, 1000, 1098
    intake = [(X1 - 70, TB - 40), (X1 - 70, TT - 30), (X1 + 50, TT - 30), (X1 + 50, 1030), (cx1, 1030)]
    out = [(cx0, 1015), (X0 - 40, 1015), (X0 - 40, TT - 30), (X0 + 60, TT - 30), (X0 + 60, TT + 40)]
    return (cx0, cx1, cy0, cy1), intake, out

def draw_canister(c, t, active):
    stand(c)
    (cx0, cx1, cy0, cy1), intake, out = canister_parts()
    tank_body(c)
    fish_school(c, t, X0, X1, TT + 40, TB - 20, 8, 2)
    # canister: sealed cylinder with media layers
    c.set_source_rgb(0.18, 0.18, 0.22); rrect(c, cx0, cy0 - 14, cx1 - cx0, 24, 8); c.fill()
    rrect(c, cx0, cy0, cx1 - cx0, cy1 - cy0, 14); c.set_source_rgba(0.6, 0.75, 0.85, 0.35); c.fill()
    for i, k in enumerate(("sponge", "bio", "carbon")):
        media(c, cx0 + 10, cy0 + 8 + i * 30, cx1 - cx0 - 20, 24, k)
    c.set_source_rgb(0.18, 0.18, 0.22); c.set_line_width(5); rrect(c, cx0, cy0, cx1 - cx0, cy1 - cy0, 14); c.stroke()
    pipe(c, intake, 10, (0.55, 0.75, 0.6)); pipe(c, out, 10, (0.55, 0.75, 0.6))
    c.set_source_rgb(0.3, 0.3, 0.33); rrect(c, X1 - 82, TB - 70, 24, 40, 5); c.fill()   # strainer
    if active:
        flow_dots(c, t, intake, 0.35, 10); flow_dots(c, t, out, 0.35, 10)
        for i in range(6):   # outlet spray
            ph = (t * 2 + i / 6) % 1
            c.arc(X0 + 60 + ph * 90, TT + 40 + 20 * math.sin(i), 5, 0, 6.28); c.set_source_rgba(0.3, 0.65, 1, 0.8); c.fill()
    tank_glass(c)

TRAYS = [(260, 640, 512), (260, 640, 578), (260, 640, 644)]   # x0, x1, top y of each trickle tray (h 44)

def draw_trickle(c, t, active):
    tank_body(c)
    fish_school(c, t, X0, X1, TT + 40, TB - 20, 7, 3)
    # pump + pipe up to the top tray
    pts = [(X1 - 60, TB - 30), (X1 - 60, 486), (520, 486)]
    c.set_source_rgb(0.15, 0.15, 0.18); rrect(c, X1 - 84, TB - 54, 48, 38, 6); c.fill()
    pipe(c, pts, 10)
    # trays with bio balls, open air between them, on legs on the tank
    c.set_source_rgb(0.12, 0.12, 0.15)
    for x in (TRAYS[0][0] + 6, TRAYS[0][1] - 14): c.rectangle(x, TRAYS[0][2], 8, TT - TRAYS[0][2]); c.fill()
    for i, (x0, x1, y) in enumerate(TRAYS):
        rrect(c, x0, y, x1 - x0, 44, 6); c.set_source_rgba(0.75, 0.92, 0.95, 0.35); c.fill()
        c.set_source_rgb(0.9, 0.9, 0.95)
        for j in range(int((x1 - x0 - 20) / 26)): c.arc(x0 + 20 + j * 26, y + 26, 10, 0, 6.28); c.fill()
        c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(4); rrect(c, x0, y, x1 - x0, 44, 6); c.stroke()
    if active:
        flow_dots(c, t, pts, 0.5, 6)
        for i, (x0, x1, y) in enumerate(TRAYS):   # drips through the holes into the next tray / the tank
            y_end = TRAYS[i + 1][2] + 6 if i < 2 else TT + 20
            for j in range(9):
                ph = (t * 1.8 + j * 0.31 + i * 0.17) % 1
                c.arc(x0 + 24 + j * (x1 - x0 - 48) / 8, y + 46 + ph * (y_end - y - 46), 5, 0, 6.28)
                c.set_source_rgba(0.3, 0.65, 1, 0.9); c.fill()
    tank_glass(c)

def draw_top(c, t, active):
    """Top filter: a ready-made filter box sitting on top of the tank, pump below it (like a small overhead)."""
    tank_body(c)
    fish_school(c, t, X0, X1, TT + 40, TB - 20, 7, 4)
    bx0, bx1, by0, by1 = 300, 780, TT - 76, TT - 6
    pts = [(bx0 + 40, TB - 30), (bx0 + 40, by0 + 10), (bx0 + 80, by0 + 10)]
    c.set_source_rgb(0.15, 0.15, 0.18); rrect(c, bx0 + 16, TB - 54, 48, 38, 6); c.fill()
    pipe(c, pts, 10)
    rrect(c, bx0, by0, bx1 - bx0, by1 - by0, 10); c.set_source_rgb(0.2, 0.22, 0.26); c.fill()
    for i, k in enumerate(("sponge", "bio", "carbon", "sponge", "bio")):
        media(c, bx0 + 16 + i * 92, by0 + 12, 80, by1 - by0 - 22, k)
    c.set_source_rgb(0.1, 0.1, 0.12); c.set_line_width(5); rrect(c, bx0, by0, bx1 - bx0, by1 - by0, 10); c.stroke()
    if active:
        flow_dots(c, t, pts, 0.6, 6)
        for i in range(12):
            ph = (t * 1.7 + i * 0.29) % 1
            c.arc(bx0 + 30 + i * (bx1 - bx0 - 60) / 11, by1 + 4 + ph * 34, 5, 0, 6.28); c.set_source_rgba(0.3, 0.65, 1, 0.9); c.fill()
    tank_glass(c)

SECTIONS = [("aio", draw_aio, "aio1", "aio3"), ("top", draw_top, "top1", "top2"), ("canister", draw_canister, "can1", "can3"), ("trickle", draw_trickle, "tri1", "tri3")]

def stage(c, t):
    """Current filter; the next one slides in from the right at its first line."""
    starts = [0] + [S(s[2]) - 0.4 for s in SECTIONS[1:]]
    for i, (name, fn, a, b) in enumerate(SECTIONS):
        start = starts[i]; end = starts[i + 1] if i + 1 < len(starts) else 1e9
        k_in = ease((t - start) / 0.5) if i else 1
        k_out = ease((t - end) / 0.5)
        if k_in <= 0 or k_out >= 1: continue
        c.save(); c.translate((1 - k_in) * 1100 - k_out * 1100, 0)
        fn(c, t, t > S(a) - 0.2)
        c.restore()

# ---------------- tags, cards
def tag(c, t, at, end, x, y, txt, col=GREEN):
    if NO_TEXT: return
    k = ease((t - at) / 0.2) * (1 - ease((t - end) / 0.2))
    if k <= 0: return
    c.save(); c.translate(x, y); c.scale(k, k)
    c.select_font_face("Anton"); c.set_font_size(44); te = c.text_extents(txt); bw = te.width + 44
    rrect(c, -bw / 2, -36, bw, 72, 36); c.set_source_rgb(*col); c.fill_preserve()
    c.set_source_rgb(1, 1, 1); c.set_line_width(4); c.stroke()
    c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.show_text(txt)
    c.restore()

def tags(c, t):
    d = E("aio2") - S("aio2")
    tag(c, t, S("aio2") + 0.35 * d, S("top1") - 0.4, 420, 790, "BUILT-IN FILTER")
    tag(c, t, S("aio2") + 0.8 * d, S("top1") - 0.4, 420, 880, "NO SUMP NEEDED")
    a = S("aio3"); d = E("aio3") - a
    tag(c, t, a + 0.45 * d, S("top1") - 0.4, 300, 640, "BACK", BLUE)
    tag(c, t, a + 0.75 * d, S("top1") - 0.4, X1 - 90, 640, "SIDE", BLUE)
    d = E("top2") - S("top2")
    tag(c, t, S("top2") + 0.3 * d, S("can1") - 0.4, 540, 800, "SITS ON TOP")
    tag(c, t, S("top2") + 0.75 * d, S("can1") - 0.4, 540, 880, "LIKE A SMALL OVERHEAD", BLUE)
    d = E("can2") - S("can2")
    for i, txt in enumerate(("LOTS OF MEDIA", "QUIET", "HIDDEN")):
        tag(c, t, S("can2") + (0.4 + i * 0.2) * d, S("tri1") - 0.4, 540, 760 + i * 78, txt)
    d = E("tri2") - S("tri2")
    tag(c, t, S("tri2") + 0.45 * d, _o0, 560, 770, "OPEN TO THE AIR", BLUE)
    tag(c, t, S("tri2") + 0.75 * d, _o0, 560, 860, "GREAT BIO FILTRATION")

def brain(c, t, kx, ky):
    """Hook: swirls and question marks around the customer's head."""
    if t > S("follow") + 0.3: return
    hx, hy = to_screen(kx, ky)
    k = ease((t - 0.3) / 0.3)
    if k <= 0.01: return
    c.set_source_rgba(1, 0.87, 0.15, k); c.set_line_width(8)
    for i in range(3):
        a0 = t * 6 + i * 2.1; r0 = 200 + 20 * i
        c.arc(hx, hy, r0, a0, a0 + 1.2); c.stroke()
    c.select_font_face("Anton"); c.set_font_size(110)
    for qx, qy, ph in ((-230, -190, 0), (200, -230, 1.3), (250, -40, 2.6)):
        sc = k * (1 + 0.15 * math.sin(t * 8 + ph))
        c.save(); c.translate(hx + qx, hy + qy); c.scale(sc, sc); c.move_to(-25, 40); c.text_path("?")
        c.set_source_rgb(0, 0, 0); c.set_line_width(10); c.stroke_preserve(); c.set_source_rgb(1, 0.87, 0.15); c.fill(); c.restore()

# ---------------- characters (world coords, camera like render_sump)
CAM = (1.2, 540, V.ROOM_CY)
OX, KX = 260, 820

def to_screen(x, y):
    s, cx, cy = CAM
    return W / 2 + (x - cx) * s, H / 2 + (y - cy) * s

def room_chars(c, t):
    r_o, r_c = 132, 128
    base = 1105 + V.CHAR_DY
    ox, om = R.walk_x(t, -240, OX, S("follow") + 0.2, 1.3)
    kx, km = R.walk_x(t, 540, KX, S("follow") + 0.5, 1.1)
    oy = base - (abs(math.sin(t * 13)) * 12 if om else 4 * math.sin(t * 1.8))
    ky = base + 5 - (abs(math.sin(t * 13 + 1)) * 12 if km else 4 * math.sin(t * 1.6 + 1))
    if t < S("follow"): ky -= 10 * abs(math.sin(t * 6))
    if S("wow") - 0.1 < t < E("wow") + 0.3: ky -= 25 * abs(math.sin((t - S("wow")) * 9))
    R.draw_fullbody(c, kx, ky, r_c, (0.85, 0.3, 0.35), t + 0.3, km)
    if ox > -150: R.draw_fullbody(c, ox, oy, r_o, (0.95, 0.95, 0.92), t, om, apron=True)
    op = dict(t=t, look=0.45, brow=0.1, lid=0.15, pupil=1.0, twitch=0, smile=0.45, mouth=R.mouth_amt("own", t))
    if R.talking("cust", t): op["look"] = 0.7
    if S("aio1") - 0.1 < t < E("aio1") + 0.3: op.update(smile=0.9, brow=-0.3, pupil=1.25)
    if om: op.update(look=0.7, mouth=0)
    op["lid"] = max(op["lid"], R.blink(t, 0.0)); op["raise"] = 0
    cp = dict(t=t, look=-0.4, look_y=-0.4, brow=-0.4, raise_=0.6, lid=0, pupil=1.15, mouth=R.mouth_amt("cust", t), smile=0.6)
    if t < S("follow"): cp.update(look=0.0, look_y=-0.2, brow=0.6, raise_=1.4, pupil=0.7, smile=-0.7, mouth=max(cp["mouth"], 0.4), twitch=0.5)
    if S("wow") - 0.1 < t: cp.update(smile=1.0, raise_=1.1, pupil=1.35)
    if km: cp.update(look=0.3, look_y=0)
    cp["lid"] = max(cp["lid"], R.blink(t, 0.7)); cp["raise"] = cp.pop("raise_")
    R.draw_head(c, kx, ky, r_c, R.CUST_SKIN, cp, "cust")
    if ox > -150: R.draw_head(c, ox, oy, r_o, R.OWN_SKIN, op, "own")
    sy = oy + r_o + 75; sw = math.sin(t * 13) * 30 if om else 0
    R.draw_arm(c, ox - 40, sy, ox - 75 - sw, sy + 110, ox - 70 - sw * 1.5, sy + 220, R.OWN_SKIN)
    explaining = S("aio1") - 0.2 < t < E("tri3") + 0.3 and R.talking("own", t + 0.2)
    if explaining: hx, hy, ex, ey, fg = ox + 170, sy - 150 + 8 * math.sin(t * 4), ox + 130, sy + 10, True
    else: hx, hy, ex, ey, fg = ox + 70 + sw, sy + 220, ox + 75, sy + 110, False
    R.draw_arm(c, ox + 40, sy, ex, ey, hx, hy, R.OWN_SKIN, finger=fg)
    csy = ky + r_c + 75
    if t < S("follow") or t > S("wow") - 0.1:   # hands on head (panic) / arms up (wow)
        up = t > S("wow") - 0.1
        bob = 12 * math.sin(t * 9)
        R.draw_arm(c, kx - 40, csy, kx - 120, csy - 60, (kx - 120) if up else (kx - 95), (csy - 180 + bob) if up else (ky - 20), R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 120, csy - 60, (kx + 120) if up else (kx + 95), (csy - 180 - bob) if up else (ky - 20), R.CUST_SKIN)
    else:
        R.draw_arm(c, kx - 40, csy, kx - 70, csy + 110, kx - 70, csy + 220, R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 70, csy + 110, kx + 70, csy + 220, R.CUST_SKIN)
    return kx, ky

ZOOM, FY, TY = 1.35, 830, 1010   # close-up on the filter being explained

def focus_cam(c, t):
    s = keyed(t, [(S("aio1") - 0.4, 1.0), (S("aio1") + 0.3, ZOOM), (E("tri3") + 0.1, ZOOM), (E("tri3") + 0.6, 1.0)])
    if s <= 1.0001: return
    k = (s - 1) / (ZOOM - 1)
    c.translate(540, lerp(FY, TY, k)); c.scale(s, s); c.translate(-540, -FY)

def main():
    R.load_logo(ASSETS + "/logo.png")
    room = V.static_room()
    proc = None
    if not ONLY:
        proc = subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgra", "-s", f"{W}x{H}",
                                 "-r", str(FPS), "-i", "-", "-i", os.environ["AUDIO"], "-shortest", "-c:v", "libx264",
                                 "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k",
                                 "-movflags", "+faststart", OUT], stdin=subprocess.PIPE)
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    frames = [int(float(x) * FPS) for x in ONLY.split(",")] if ONLY else range(int(DUR * FPS))
    s, cx, cy = CAM
    for f in frames:
        t = f / FPS
        c = cairo.Context(surf); c.set_source_rgb(0, 0, 0); c.paint()
        c.save(); focus_cam(c, t)
        c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
        c.set_source_surface(room, 0, 0); c.paint(); c.restore()
        stage(c, t)
        c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
        kx, ky = room_chars(c, t)
        c.restore()
        brain(c, t, kx, ky)
        tags(c, t)
        c.restore()
        rg = cairo.RadialGradient(540, 960, 500, 540, 960, 1250)
        rg.add_color_stop_rgba(0, 0, 0, 0, 0); rg.add_color_stop_rgba(1, 0, 0, 0, 0.4)
        c.set_source(rg); c.paint()
        covered = V.outro(c, t)
        if not covered:
            R.draw_title(c)
            if t < V.S("outro") - 0.7:
                V.card(c, t, S("aio1") + 0.2, S("aio2") - 0.05, "WE BUILD THESE", "AIO = all-in-one tank", "1")
                V.card(c, t, S("aio2") - 0.05, S("top1") - 0.4, "AIO TANK", "Filter built into the tank", "1")
                V.card(c, t, S("top1") - 0.1, S("can1") - 0.4, "TOP FILTER", "Filter box on top", "2")
                V.card(c, t, S("can1") - 0.1, S("can3") - 0.05, "CANISTER FILTER", "Sealed, in the stand", "3")
                V.card(c, t, S("can3") - 0.05, S("tri1") - 0.4, "CANISTER: BEST FOR", "Medium-large, planted", "3")
                V.card(c, t, S("tri1") - 0.1, S("tri3") - 0.05, "TRICKLE FILTER", "Also called wet-dry", "4")
                V.card(c, t, S("tri3") - 0.05, E("wow") + 0.3, "TRICKLE", "Stacked trays or sump", "4")
                V.card(c, t, _o0 + 0.1, V.S("outro") - 0.75, "PART 2 NEXT", "Sponge, HOB, internal...", "?")
            if t < V.S("outro") - 0.2:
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
