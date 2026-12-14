"""Turtle tanks and enclosures (helpers from render_filters1.py): gecko in a water tank gag -> turtle tank with basking ledge + ramp -> dry glass enclosure with sliding doors, mesh top and substrate lip. One showroom scene (helpers from render_sump.py):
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
_o0, _o1 = V.T["outro"]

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

# ---------------- animals
def turtle(c, x, y, sc, t, dirn=1):
    c.save(); c.translate(x, y); c.scale(sc * dirn, sc)
    pad = 0.5 * math.sin(t * 6)
    c.set_source_rgb(0.45, 0.7, 0.35)
    for fx, fy, a in ((-30, 22, -0.6 + pad), (30, 22, 0.6 - pad), (-34, -18, 0.6 - pad), (34, -18, -0.6 + pad)):
        c.save(); c.translate(fx, fy); c.rotate(a); c.save(); c.scale(1.6, 0.6); c.arc(0, 0, 12, 0, 6.28); c.restore(); c.fill(); c.restore()
    c.arc(58, 0, 18, 0, 6.28); c.fill()                                     # head
    c.set_source_rgb(0, 0, 0); c.arc(66, -6, 4, 0, 6.28); c.fill()
    c.save(); c.scale(1.25, 0.85); c.arc(0, 0, 40, 0, 6.28); c.restore()     # shell
    c.set_source_rgb(0.25, 0.5, 0.25); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(4); c.stroke()
    c.set_source_rgba(0.6, 0.8, 0.4, 0.8); c.set_line_width(3)
    for dx in (-18, 0, 18): c.save(); c.translate(dx, 0); c.scale(1, 0.8); c.arc(0, 0, 11, 0, 6.28); c.restore(); c.stroke()
    c.restore()

def gecko(c, x, y, sc, t, dirn=1, flail=0.0):
    c.save(); c.translate(x, y); c.scale(sc * dirn, sc)
    wig = flail * math.sin(t * 25)
    body = (0.98, 0.75, 0.25)
    c.set_source_rgb(*body); c.set_line_width(14); c.set_line_cap(cairo.LINE_CAP_ROUND)
    c.move_to(-40, 0); c.curve_to(-70, 5 + 10 * wig, -90, 25, -110, 15 + 15 * wig); c.stroke()   # tail
    for lx, ly, a in ((-25, 12, 0.6), (25, 12, -0.6), (-25, -12, -0.6), (25, -12, 0.6)):
        c.set_line_width(8); c.move_to(lx, ly * 0.5); c.line_to(lx + 14 * math.sin(a + wig), ly + 16 * math.cos(a)); c.stroke()
    c.save(); c.scale(1.6, 0.7); c.arc(0, 0, 28, 0, 6.28); c.restore(); c.fill()
    c.arc(48, -4, 20, 0, 6.28); c.fill()
    c.set_source_rgb(0.45, 0.3, 0.15)
    for sx_ in (-25, -8, 10): c.arc(sx_, -6, 4, 0, 6.28); c.fill()
    c.set_source_rgb(1, 1, 1); c.arc(54, -12, 8, 0, 6.28); c.fill()
    c.set_source_rgb(0, 0, 0); c.arc(56, -12, 4, 0, 6.28); c.fill()
    c.restore()

# ---------------- stages
def draw_mix(c, t, active):
    """Hook: a full fish tank with the turtle and the gecko - the gecko panics and jumps out."""
    tank_body(c)
    fish_school(c, t, X0, X1, TT + 40, TB - 20, 4, 1)
    turtle(c, 400 + 60 * math.sin(t * 0.8), 860, 1.0, t, 1 if math.cos(t * 0.8) > 0 else -1)
    out = ease((t - E("howlong")) / 0.6)
    if out < 1:
        gx = lerp(680, 1000, out); gy = lerp(800, 560, math.sin(out * math.pi)) if out > 0 else 800 + 15 * math.sin(t * 9)
        gecko(c, gx, gy, 1.1, t, 1, 1.0 - out)
        if out <= 0:
            for i in range(6):   # panic bubbles
                u = (t * 1.5 + i / 6) % 1
                c.arc(700 + 12 * math.sin(i + t * 4), 780 - u * 110, 7, 0, 6.28); c.set_source_rgba(1, 1, 1, 0.8); c.set_line_width(2.5); c.stroke()
    tank_glass(c)

def draw_turtle_tank(c, t, active):
    stand(c)
    # lower water level with a basking ledge + ramp on the right
    wl = TT + 110
    quad(c, [(X0 + DX, TT + DY), (X1 + DX, TT + DY), (X1 + DX, TB + DY), (X0 + DX, TB + DY)]); c.set_source_rgba(0.75, 0.92, 0.95, 0.18); c.fill()
    g = cairo.LinearGradient(0, wl, 0, TB); g.add_color_stop_rgba(0, *WATER, 0.65); g.add_color_stop_rgba(1, 0.12, 0.45, 0.75, 0.85)
    c.rectangle(X0, wl, X1 - X0, TB - wl); c.set_source(g); c.fill()
    c.set_source_rgba(0.7, 0.9, 1, 0.6); c.rectangle(X0, wl - 4, X1 - X0, 8); c.fill()
    c.set_source_rgb(0.75, 0.65, 0.45); c.rectangle(X0 + 3, TB - 16, X1 - X0 - 6, 14); c.fill()
    lx0, ly = X1 - 230, TT + 50
    c.set_source_rgba(0.7, 0.9, 0.95, 0.9); c.rectangle(lx0, ly, X1 - lx0, 16); c.fill()                       # ledge
    c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(4); c.rectangle(lx0, ly, X1 - lx0, 16); c.stroke()
    c.set_source_rgba(0.7, 0.9, 0.95, 0.9); c.set_line_width(14); c.move_to(lx0 + 6, ly + 10); c.line_to(lx0 - 170, TB - 70); c.stroke()   # ramp
    c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(3); c.move_to(lx0 + 6, ly + 2); c.line_to(lx0 - 170, TB - 78); c.stroke()
    fish_school(c, t, X0, lx0 - 120, wl + 30, TB - 20, 3, 2)
    # turtle: swims, then climbs the ramp onto the ledge while "climb out to bask"
    a = S("t2") + 0.55 * (E("t2") - S("t2"))
    k = ease((t - a) / 1.6)
    if k <= 0:
        tx, ty = 380 + 90 * math.sin(t * 0.9), 860; dirn = 1 if math.cos(t * 0.9) > 0 else -1; ang = 0
    else:
        p0 = (380 + 90 * math.sin(a * 0.9), 860); p1 = (lx0 - 170, TB - 90); p2 = (lx0 + 6, ly - 20); p3 = (lx0 + 120, ly - 24)
        if k < 0.3: u = k / 0.3; tx, ty = lerp(p0[0], p1[0], u), lerp(p0[1], p1[1], u); ang = 0
        elif k < 0.8: u = (k - 0.3) / 0.5; tx, ty = lerp(p1[0], p2[0], u), lerp(p1[1], p2[1], u); ang = -0.75
        else: u = (k - 0.8) / 0.2; tx, ty = lerp(p2[0], p3[0], u), lerp(p2[1], p3[1], u); ang = 0
        dirn = 1
    c.save(); c.translate(tx, ty); c.rotate(ang); turtle(c, 0, 0, 0.9, t, dirn); c.restore()
    if k >= 1:   # basking sun rays
        c.set_source_rgba(1, 0.85, 0.2, 0.8); c.set_line_width(5)
        for i in range(5):
            a2 = -math.pi / 2 + (i - 2) * 0.35
            c.move_to(lx0 + 120 + 60 * math.cos(a2), ly - 40 + 60 * math.sin(a2)); c.line_to(lx0 + 120 + 90 * math.cos(a2), ly - 40 + 90 * math.sin(a2)); c.stroke()
    tank_glass(c)

def draw_enclosure(c, t, active):
    stand(c)
    quad(c, [(X0 + DX, TT + DY), (X1 + DX, TT + DY), (X1 + DX, TB + DY), (X0 + DX, TB + DY)]); c.set_source_rgba(0.75, 0.92, 0.95, 0.18); c.fill()
    c.set_source_rgba(0.95, 0.9, 0.8, 0.25); c.rectangle(X0, TT, X1 - X0, TB - TT); c.fill()          # dry air
    c.set_source_rgb(0.6, 0.42, 0.22); c.rectangle(X0 + 3, TB - 60, X1 - X0 - 6, 57); c.fill()        # substrate
    c.set_source_rgb(0.5, 0.35, 0.18)
    for i in range(40): c.arc(X0 + 12 + (i * 37) % (X1 - X0 - 24), TB - 50 + (i * 13) % 40, 3, 0, 6.28); c.fill()
    c.set_source_rgb(0.5, 0.5, 0.52); c.save(); c.scale(1, 0.55); c.arc(700, (TB - 70) / 0.55, 70, 0, 6.28); c.restore(); c.fill()   # rock
    c.set_source_rgb(0.2, 0.6, 0.3)
    for i in range(5):   # plant
        c.save(); c.translate(300, TB - 60); c.rotate(-0.8 + i * 0.4); c.scale(0.35, 1); c.arc(0, -55, 55, 0, 6.28); c.restore(); c.fill()
    gecko(c, 700 + 8 * math.sin(t * 1.2), TB - 125, 1.0, t, -1, 0.0)
    # front: bottom lip + two sliding doors (one slides open), handles + lock
    lip = 70
    c.set_source_rgba(0.7, 0.9, 0.95, 0.5); c.rectangle(X0, TB - lip, X1 - X0, lip); c.fill()
    mid = (X0 + X1) / 2
    so = 0.0
    if active:
        d = E("e2") - S("e2")
        so = keyed(t, [(S("e2") + 0.05 * d, 0), (S("e2") + 0.2 * d, 1), (S("e2") + 0.4 * d, 1), (S("e2") + 0.55 * d, 0)])
    for i, (a, b) in enumerate(((X0, mid + 6), (mid - 6, X1))):
        off = -so * 200 if i == 1 else 0
        c.set_source_rgba(0.75, 0.92, 0.95, 0.25); c.rectangle(a + off, TT + 10, b - a, TB - lip - TT - 10); c.fill()
        c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(4); c.rectangle(a + off, TT + 10, b - a, TB - lip - TT - 10); c.stroke()
        hx = (b - 30 if i == 0 else a + 30) + off
        c.set_source_rgb(0.25, 0.25, 0.28); rrect(c, hx - 6, TT + 120, 12, 70, 5); c.fill()
    c.set_source_rgb(0.85, 0.7, 0.15); rrect(c, mid - 14, TB - lip - 40, 28, 26, 5); c.fill()       # lock
    c.set_source_rgb(0.85, 0.7, 0.15); c.set_line_width(4); c.arc(mid, TB - lip - 40, 9, math.pi, 2 * math.pi); c.stroke()
    # mesh top
    c.set_source_rgba(0.2, 0.2, 0.22, 0.9); c.set_line_width(2)
    for i in range(0, int(X1 - X0), 16):
        c.move_to(X0 + i, TT); c.line_to(X0 + i + DX, TT + DY); c.stroke()
    for j in range(0, 5):
        f = j / 4; c.move_to(X0 + DX * f, TT + DY * f); c.line_to(X1 + DX * f, TT + DY * f); c.stroke()
    tank_glass(c)

SECTIONS = [(draw_mix, "q1"), (draw_turtle_tank, "t1"), (draw_enclosure, "e1")]

def stage(c, t):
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
    def at(tg, f): return S(tg) + f * (E(tg) - S(tg))
    tag(c, t, at("t2", 0.1), S("e1") - 0.4, X1 - 120, TT - 40, "BASKING AREA")
    tag(c, t, at("t2", 0.3), S("e1") - 0.4, 470, TT + 160, "RAMP", (0.1, 0.45, 0.85))
    tag(c, t, at("e1", 0.75), at("e2", 0.05), 540, TT + 120, "NO WATER", (0.8, 0.2, 0.2))
    tag(c, t, at("e2", 0.1), S("space"), 300, TT + 70, "SLIDING DOORS", (0.1, 0.45, 0.85))
    tag(c, t, at("e2", 0.3), S("space"), 770, TT + 70, "+ LOCK", (0.1, 0.45, 0.85))
    tag(c, t, at("e2", 0.5), S("space"), 540, TT - 50, "MESH TOP")
    tag(c, t, at("e2", 0.78), S("space"), 540, TB + 55, "SUBSTRATE LIP", (0.6, 0.42, 0.22))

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
    ox, om = OX, False
    kx, km = KX, False
    oy = base - (abs(math.sin(t * 13)) * 12 if om else 4 * math.sin(t * 1.8))
    ky = base + 5 - (abs(math.sin(t * 13 + 1)) * 12 if km else 4 * math.sin(t * 1.6 + 1))
    if S("forever") - 0.1 < t < E("forever"): ky -= 8 * abs(math.sin(t * 6))
    if S("buy") - 0.1 < t < E("buy") + 0.3: ky -= 25 * abs(math.sin((t - S("buy")) * 9))
    R.draw_fullbody(c, kx, ky, r_c, (0.85, 0.3, 0.35), t + 0.3, km)
    if ox > -150: R.draw_fullbody(c, ox, oy, r_o, (0.95, 0.95, 0.92), t, om, apron=True)
    op = dict(t=t, look=0.45, brow=0.1, lid=0.15, pupil=1.0, twitch=0, smile=0.45, mouth=R.mouth_amt("own", t))
    if R.talking("cust", t): op["look"] = 0.7
    if S("howlong") - 0.1 < t < E("howlong") + 0.3: op.update(look=0.7, brow=0.9, lid=0, pupil=0.6, smile=-0.5, mouth=min(1, op["mouth"] * 1.3))
    if om: op.update(look=0.7, mouth=0)
    op["lid"] = max(op["lid"], R.blink(t, 0.0)); op["raise"] = 0
    cp = dict(t=t, look=-0.4, look_y=-0.4, brow=-0.4, raise_=0.6, lid=0, pupil=1.15, mouth=R.mouth_amt("cust", t), smile=0.6)
    if t < S("howlong"): cp.update(smile=1.0, raise_=0.9, look=-0.5)
    if S("howlong") < t < E("forever") + 0.2: cp.update(raise_=1.2, pupil=0.75, smile=-0.5, look=-0.5)
    if S("buy") - 0.1 < t: cp.update(smile=1.0, raise_=1.1, pupil=1.35)
    if km: cp.update(look=0.3, look_y=0)
    cp["lid"] = max(cp["lid"], R.blink(t, 0.7)); cp["raise"] = cp.pop("raise_")
    R.draw_head(c, kx, ky, r_c, R.CUST_SKIN, cp, "cust")
    if ox > -150: R.draw_head(c, ox, oy, r_o, R.OWN_SKIN, op, "own")
    sy = oy + r_o + 75; sw = math.sin(t * 13) * 30 if om else 0
    R.draw_arm(c, ox - 40, sy, ox - 75 - sw, sy + 110, ox - 70 - sw * 1.5, sy + 220, R.OWN_SKIN)
    explaining = S("t1") - 0.2 < t < E("custom") + 0.3 and R.talking("own", t + 0.2)
    if explaining: hx, hy, ex, ey, fg = ox + 170, sy - 150 + 8 * math.sin(t * 4), ox + 130, sy + 10, True
    else: hx, hy, ex, ey, fg = ox + 70 + sw, sy + 220, ox + 75, sy + 110, False
    R.draw_arm(c, ox + 40, sy, ex, ey, hx, hy, R.OWN_SKIN, finger=fg)
    csy = ky + r_c + 75
    if (S("forever") - 0.1 < t < E("forever")) or t > S("buy") - 0.1:   # hands on head / arms up
        up = t > S("buy") - 0.1
        bob = 12 * math.sin(t * 9)
        R.draw_arm(c, kx - 40, csy, kx - 120, csy - 60, (kx - 120) if up else (kx - 95), (csy - 180 + bob) if up else (ky - 20), R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 120, csy - 60, (kx + 120) if up else (kx + 95), (csy - 180 - bob) if up else (ky - 20), R.CUST_SKIN)
    else:
        R.draw_arm(c, kx - 40, csy, kx - 70, csy + 110, kx - 70, csy + 220, R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 70, csy + 110, kx + 70, csy + 220, R.CUST_SKIN)
    return kx, ky

ZOOM, FY, TY = 1.35, 830, 1010   # close-up on the filter being explained

def focus_cam(c, t):
    s = keyed(t, [(S("t1") - 0.4, 1.0), (S("t1") + 0.3, ZOOM), (E("e3") + 0.1, ZOOM), (E("e3") + 0.6, 1.0)])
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
        tags(c, t)
        c.restore()
        rg = cairo.RadialGradient(540, 960, 500, 540, 960, 1250)
        rg.add_color_stop_rgba(0, 0, 0, 0, 0); rg.add_color_stop_rgba(1, 0, 0, 0, 0.4)
        c.set_source(rg); c.paint()
        covered = V.outro(c, t)
        if not covered:
            R.draw_title(c)
            if t < V.S("outro") - 0.7:
                V.card(c, t, S("howlong") - 0.1, S("t1") - 0.4, "GECKOS DON'T SWIM!", "They live out of water", "!", RED)
                V.card(c, t, S("t1") - 0.1, S("e1") - 0.4, "TURTLE TANK", "Water + basking area", "1")
                V.card(c, t, S("e1") - 0.1, S("e3") - 0.05, "ENCLOSURE", "Dry glass terrarium", "2")
                V.card(c, t, S("e3") - 0.05, E("space") + 0.2, "ENCLOSURES ARE FOR", "Reptiles, amphibians, insects", "2")
                V.card(c, t, S("custom") - 0.1, E("buy") + 0.3, "WE CUSTOM-BUILD BOTH", "Tell us your size", "+")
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
