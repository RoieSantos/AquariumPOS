"""Aquarium filters Part 2: sponge, hang-on-back, internal, undergravel, box/corner (based on render_filters1.py). One showroom scene (helpers from render_sump.py):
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

# ---------------- the five filters
def air_line(c, x_dev, y_dev):
    """Air pump on the stand + airline over the rim down to a device."""
    c.set_source_rgb(0.15, 0.15, 0.18); rrect(c, X0 + 10, TB + 28, 70, 40, 8); c.fill()
    c.set_source_rgb(0.3, 0.3, 0.33); c.set_line_width(5)
    c.move_to(X0 + 45, TB + 28); c.line_to(X0 - 20, TB + 10); c.line_to(X0 - 20, TT - 30); c.line_to(x_dev, TT - 30); c.line_to(x_dev, y_dev); c.stroke()

def bubbles_up(c, t, x, y0, y1, n=8, r=6, spread=6):
    for i in range(n):
        u = (t * 0.9 + i / n) % 1
        c.arc(x + spread * math.sin(t * 7 + i), lerp(y0, y1, u), r, 0, 6.28)
        c.set_source_rgba(1, 1, 1, 0.85); c.set_line_width(2.5); c.stroke()

def converge(c, t, cx, cy, n=10, rad=110):
    for i in range(n):
        u = (t * 0.6 + i / n) % 1; a = i * 2.39
        c.arc(cx + rad * (1 - u) * math.cos(a), cy + rad * 0.6 * (1 - u) * math.sin(a), 5, 0, 6.28)
        c.set_source_rgba(0.2, 0.6, 1, 0.9); c.fill()

def draw_sponge(c, t, active):
    stand(c); tank_body(c); fish_school(c, t, X0, X1, TT + 40, TB - 20, 7, 1)
    sx0, sx1, sy0, sy1 = 300, 400, TB - 150, TB - 16
    air_line(c, 350, sy0 - 60)
    c.set_source_rgb(0.2, 0.2, 0.22); c.rectangle(340, sy0 - 90, 20, 90); c.fill()      # lift tube
    media(c, sx0, sy0, sx1 - sx0, sy1 - sy0, "sponge")
    c.set_source_rgb(0.15, 0.15, 0.18); c.set_line_width(4); rrect(c, sx0, sy0, sx1 - sx0, sy1 - sy0, 6); c.stroke()
    if active:
        bubbles_up(c, t, 350, sy0, TT + 20, 10, 7, 4); converge(c, t, 350, (sy0 + sy1) / 2)
    tank_glass(c)

def draw_hob(c, t, active):
    stand(c); tank_body(c); fish_school(c, t, X0, X1, TT + 40, TB - 20, 7, 2)
    bx0, bx1, by0, by1 = 560, 820, TT - 70, TT + 70
    pipe(c, [(bx0 + 40, TB - 40), (bx0 + 40, by0 + 20)], 10)
    c.set_source_rgba(0.85, 0.87, 0.9, 0.9); rrect(c, bx0, by0, bx1 - bx0, by1 - by0, 8); c.fill()
    media(c, bx0 + 70, by0 + 20, 60, by1 - by0 - 34, "sponge"); media(c, bx0 + 140, by0 + 20, 60, by1 - by0 - 34, "bio")
    c.set_source_rgb(0.2, 0.2, 0.25); c.set_line_width(5); rrect(c, bx0, by0, bx1 - bx0, by1 - by0, 8); c.stroke()
    c.move_to(bx1 - 40, by1 - 6); c.line_to(bx1 + 20, by1 - 6); c.stroke()   # spillway lip
    if active:
        flow_dots(c, t, [(bx0 + 40, TB - 40), (bx0 + 40, by0 + 30), (bx1 - 30, by0 + 30), (bx1 + 10, by1 - 10)], 0.45, 9)
        for i in range(12):   # waterfall back into the tank
            u = (t * 1.6 + i / 12) % 1
            c.arc(bx1 + 10 + 6 * math.sin(i), by1 + u * 90, 6, 0, 6.28); c.set_source_rgba(0.3, 0.65, 1, 0.9); c.fill()
    tank_glass(c)

def draw_internal(c, t, active):
    stand(c); tank_body(c); fish_school(c, t, X0 + 200, X1, TT + 40, TB - 20, 6, 3)
    ix0, ix1, iy0, iy1 = 230, 320, TT + 50, TT + 230
    media(c, ix0, iy0 + 60, ix1 - ix0, iy1 - iy0 - 60, "sponge")
    c.set_source_rgb(0.15, 0.15, 0.18); rrect(c, ix0, iy0, ix1 - ix0, 64, 8); c.fill()           # pump head
    c.set_source_rgb(0.15, 0.15, 0.18); c.set_line_width(4); rrect(c, ix0, iy0, ix1 - ix0, iy1 - iy0, 8); c.stroke()
    for y in (iy0 + 30, iy1 - 30):   # suction cups
        c.arc(ix0 - 8, y, 12, 0, 6.28); c.set_source_rgba(0.85, 0.9, 0.95, 0.9); c.fill()
    if active:
        converge(c, t, (ix0 + ix1) / 2, iy0 + 120, 8, 90)
        for i in range(8):
            u = (t * 1.5 + i / 8) % 1
            c.arc(ix1 + 10 + u * 220, iy0 + 30 + 10 * math.sin(i + t * 3), 6, 0, 6.28); c.set_source_rgba(0.3, 0.65, 1, 0.9); c.fill()
    tank_glass(c)

def draw_undergravel(c, t, active):
    stand(c)
    tank_body(c)
    gy = TB - 70
    c.set_source_rgb(0.75, 0.65, 0.45); c.rectangle(X0 + 3, gy, X1 - X0 - 6, TB - gy - 2); c.fill()   # deep gravel
    c.set_source_rgba(0.55, 0.45, 0.3, 1)
    for i in range(60): c.arc(X0 + 12 + (i * 47) % (X1 - X0 - 24), gy + 10 + (i * 23) % 50, 4, 0, 6.28); c.fill()
    c.set_source_rgb(0.92, 0.92, 0.95); c.rectangle(X0 + 3, TB - 16, X1 - X0 - 6, 12); c.fill()         # plate
    c.set_source_rgb(0.5, 0.5, 0.55)
    for i in range(40): c.arc(X0 + 14 + i * 18, TB - 10, 2.5, 0, 6.28); c.fill()
    fish_school(c, t, X0, X1, TT + 40, gy - 10, 7, 4)
    for ux in (X0 + 40, X1 - 40):   # uplift tubes in the back corners
        c.set_source_rgba(0.85, 0.9, 0.95, 0.9); c.rectangle(ux - 10, TT + 20, 20, TB - TT - 30); c.fill()
    air_line(c, X0 + 40, TT + 30)
    if active:
        for i in range(16):   # water pulled DOWN through the gravel
            u = (t * 0.7 + i / 16) % 1
            c.arc(X0 + 90 + (i * 41) % (X1 - X0 - 180), lerp(gy - 60, TB - 18, u), 5, 0, 6.28); c.set_source_rgba(0.2, 0.6, 1, 0.9); c.fill()
        for ux in (X0 + 40, X1 - 40): bubbles_up(c, t, ux, TB - 30, TT + 25, 8, 6, 3)
    tank_glass(c)

def draw_box(c, t, active):
    stand(c); tank_body(c); fish_school(c, t, X0, X1 - 200, TT + 40, TB - 20, 6, 5)
    bx0, bx1, by0, by1 = X1 - 170, X1 - 40, TB - 170, TB - 16
    air_line(c, (bx0 + bx1) / 2, by0 - 20)
    rrect(c, bx0, by0, bx1 - bx0, by1 - by0, 8); c.set_source_rgba(0.75, 0.92, 0.95, 0.55); c.fill()
    media(c, bx0 + 10, by0 + 30, bx1 - bx0 - 20, 50, "sponge"); media(c, bx0 + 10, by0 + 88, bx1 - bx0 - 20, 54, "bio")
    c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(4); rrect(c, bx0, by0, bx1 - bx0, by1 - by0, 8); c.stroke()
    c.set_source_rgb(0.2, 0.2, 0.22); c.rectangle((bx0 + bx1) / 2 - 8, by0 - 40, 16, 50); c.fill()
    if active:
        bubbles_up(c, t, (bx0 + bx1) / 2, by0 - 10, TT + 20, 8, 6, 4); converge(c, t, (bx0 + bx1) / 2, by0 + 40, 8, 100)
    tank_glass(c)

SECTIONS = [(draw_sponge, "sp1"), (draw_hob, "hob1"), (draw_internal, "int1"), (draw_undergravel, "ug1"), (draw_box, "box1")]

def stage(c, t):
    """Current filter; the next one slides in from the right at its first line."""
    starts = [0] + [S(tg) - 0.4 for _, tg in SECTIONS[1:]]
    for i, (fn, tg) in enumerate(SECTIONS):
        start = starts[i]; end = starts[i + 1] if i + 1 < len(starts) else 1e9
        k_in = ease((t - start) / 0.5) if i else 1
        k_out = ease((t - end) / 0.5)
        if k_in <= 0 or k_out >= 1: continue
        c.save(); c.translate((1 - k_in) * 1100 - k_out * 1100, 0)
        fn(c, t, t > S(tg) - 0.2)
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
    def at(tag_, f): return S(tag_) + f * (E(tag_) - S(tag_))
    nx = lambda tg: S(tg) - 0.4
    for i, txt in enumerate(("CHEAP", "GENTLE", "SAFE FOR FRY + SHRIMP")):
        tag(c, t, at("sp2", 0.05 + i * 0.2), nx("hob1"), 640, 760 + i * 76, txt)
    tag(c, t, at("hob2", 0.1), nx("int1"), 360, 800, "EASY TO CLEAN")
    tag(c, t, at("hob2", 0.55), nx("int1"), 470, 890, "RIMLESS = THICKER GLASS", RED)
    tag(c, t, at("int1", 0.7), nx("ug1"), 640, 800, "CHEAP + SIMPLE")
    tag(c, t, at("int1", 0.85), nx("ug1"), 640, 880, "SMALL TANKS", BLUE)
    tag(c, t, at("ug1", 0.75), nx("box1"), 540, 770, "GRAVEL = THE FILTER")
    tag(c, t, at("ug2", 0.5), nx("box1"), 540, 860, "VACUUM THE GRAVEL OFTEN", RED)
    tag(c, t, at("box1", 0.6), _o0, 450, 780, "GENTLE")
    tag(c, t, at("box1", 0.75), _o0, 450, 860, "FRY + BREEDING", BLUE)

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
    explaining = S("sp1") - 0.2 < t < E("box1") + 0.3 and R.talking("own", t + 0.2)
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
    s = keyed(t, [(S("sp1") - 0.4, 1.0), (S("sp1") + 0.3, ZOOM), (E("box1") + 0.1, ZOOM), (E("box1") + 0.6, 1.0)])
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
                V.card(c, t, S("sp1") + 0.2, S("sp2") - 0.05, "SPONGE FILTER", "Air pump + sponge", "1")
                V.card(c, t, S("sp2") - 0.05, S("hob1") - 0.4, "SPONGE: BEST FOR", "Fry, shrimp, backup", "1")
                V.card(c, t, S("hob1") - 0.1, S("hob2") - 0.05, "HANG-ON-BACK (HOB)", "Hangs on the back rim", "2")
                V.card(c, t, S("hob2") - 0.05, S("int1") - 0.4, "HOB: GOOD TO KNOW", "Needs a rimless tank", "2", RED)
                V.card(c, t, S("int1") - 0.1, S("ug1") - 0.4, "INTERNAL FILTER", "Inside, on suction cups", "3")
                V.card(c, t, S("ug1") - 0.1, S("box1") - 0.4, "UNDERGRAVEL", "A plate under the gravel", "4")
                V.card(c, t, S("box1") - 0.1, E("wow") + 0.3, "BOX / CORNER FILTER", "Air-driven, in a corner", "5")
                V.card(c, t, _o0 + 0.1, V.S("outro") - 0.75, "NOT SURE? SEND US", "Tank size + fish", "?")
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
