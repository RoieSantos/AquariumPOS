"""Stand guide: a 1-layer stand wobbles, so we build at least 2 layers; tubular size by tank size; taller with more layers; sump holder. (helpers from render_filters1.py) One showroom scene (helpers from render_sump.py):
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

# ---------------- the stand (screen coordinates)
PX = 10.0                # pixels per inch (the whole stand is scaled down to fit when it gets tall)
FLOOR = 1060             # screen y of the floor (stand feet); kept above the characters' heads
FOOT = 7 * PX            # the bottom layer sits this high off the floor, so it reads as a 2nd shelf
CXS = 540                # stand centre x
TUB = {1.0: "1 x 1", 1.5: "1½ x 1½", 2.0: "2 x 2"}

def stand_height_in(layers, tub):
    """Calculator rule (getStandHeightInches): 1x1 = 30 in for 2 layers + 16 per extra layer; bigger = 36 + 24."""
    base, inc = (30, 16) if tub <= 1.0 else (36, 24)
    return base + (layers - 2) * inc

def spec(t):
    """(tank L, W, H inches, tubular, layers, bottom-layer 0..1, sump 0..1, sway amplitude, glass label)"""
    if t < S("adult") - 0.3:
        bottom = ease((t - S("grow") - 0.6) / 0.4)
        sway = keyed(t, [(E("howlong") - 0.2, 0), (S("forever"), 1), (S("grow") + 0.6, 1), (S("grow") + 0.9, 0)])
        return (36, 18, 18, 1.0, 2, bottom, 0, sway, "")
    if t < S("height") - 0.2: return (24, 12, 12, 1.0, 2, 1, 0, 0, "")
    if t < S("rule") - 0.2: return (36, 18, 16, 1.5, 2, 1, 0, 0, "")
    if t < S("layers") - 0.2: return (60, 24, 24, 2.0, 2, 1, 0, 0, "10mm")
    if t < S("sump") - 0.2: return (60, 24, 24, 2.0, 3, 1, 0, 0, "10mm")
    return (60, 24, 24, 2.0, 3, 1, ease((t - S("sump") - 0.3) / 0.5), 0, "10mm")

def smooth_spec(t):
    """Stateless blend between the spec before and after the most recent switch (0.5 s)."""
    sw = [S("adult") - 0.3, S("height") - 0.2, S("rule") - 0.2, S("layers") - 0.2, S("sump") - 0.2]
    last = max([s for s in sw if s <= t], default=None)
    cur = spec(t)
    if last is None: return cur
    prev = spec(last - 0.01)
    k = ease((t - last) / 0.5)
    return tuple(lerp(a, b, k) for a, b in zip(prev[:5], cur[:5])) + cur[5:]

def fit_scale(L, Wd, Ht, tub, layers):
    tubk = min(TUB, key=lambda v: abs(v - tub))
    tot = (stand_height_in(max(2, round(layers)), tubk) + Ht + Wd * 0.3 + 16) * PX   # + room for the overhead sump holder
    return min(1.0, (FLOOR - 560) / tot, 760 / ((L + Wd * 0.42) * PX))

def draw_stand(c, t):
    L, Wd, Ht, tub, layers, bottom, sump, sway, glass = smooth_spec(t)
    sc = fit_scale(L, Wd, Ht, tub, layers)
    c.save(); c.translate(CXS, FLOOR); c.scale(sc, sc); c.translate(-CXS, -FLOOR)
    geo = _draw_stand(c, t, L, Wd, Ht, tub, layers, bottom, sump, sway, glass)
    c.restore()
    x0, x1, top, sh, tubk, nl = geo
    return CXS + (x0 - CXS) * sc, CXS + (x1 - CXS) * sc, FLOOR - (FLOOR - top) * sc, sh * sc, tubk, nl, FLOOR - FOOT * sc

def _draw_stand(c, t, L, Wd, Ht, tub, layers, bottom, sump, sway, glass):
    tubk = min(TUB, key=lambda v: abs(v - tub))
    sh = stand_height_in(max(2, round(layers)), tubk) * PX
    w = L * PX; x0 = CXS - w / 2; x1 = CXS + w / 2
    dx, dy = Wd * PX * 0.42, -Wd * PX * 0.3
    top = FLOOR - sh
    lw = 4 + tub * 8                       # tubular thickness on screen
    sx = 18 * sway * math.sin(t * 9)       # sway: the top moves, the feet stay
    def P(x, y):                           # shear for the wobble
        return x + sx * (FLOOR - y) / max(1, sh), y
    col = (0.62, 0.64, 0.7); hi = (0.38, 0.4, 0.45)   # metal tubular, light enough to see on the dark room
    c.set_line_cap(cairo.LINE_CAP_SQUARE)
    def bar(a, b, width=lw, cc=col):
        c.set_source_rgb(*cc); c.set_line_width(width); c.move_to(*P(*a)); c.line_to(*P(*b)); c.stroke()
    # back legs / frame (depth)
    for x in (x0 + dx, x1 + dx): bar((x, top + dy), (x, FLOOR + dy), lw * 0.8, hi)
    bar((x0 + dx, top + dy), (x1 + dx, top + dy), lw * 0.8, hi)
    # layers: top frame always, bottom frame slides in, middle layers for 3+
    nl = max(2, round(layers))
    ys = [top + i * (FLOOR - FOOT - top) / (nl - 1) for i in range(nl)]
    for i, y in enumerate(ys):
        k = 1 if i == 0 else (bottom if i == nl - 1 else 1)
        if i == nl - 1 and t < S("adult") - 0.3 and bottom <= 0: continue
        if k <= 0: continue
        xa = lerp(x1, x0, k)
        if i > 0 and k >= 1:   # shelf panel, so each lower layer reads as a real shelf
            quad(c, [P(x0, y), P(x1, y), P(x1 + dx, y + dy), P(x0 + dx, y + dy)]); c.set_source_rgba(0.62, 0.64, 0.7, 0.35); c.fill()
        bar((xa, y), (x1, y)); bar((x1, y), (x1 + dx, y + dy), lw * 0.9)
        bar((x0, y), (x0 + dx * k, y + dy * k), lw * 0.9)
        if i > 0 and 0 < k < 1:   # the bar sliding in
            c.set_source_rgba(1, 0.87, 0.15, 0.6); c.set_line_width(lw + 8); c.move_to(*P(xa, y)); c.line_to(*P(xa + 30, y)); c.stroke()
    for x in (x0, x1): bar((x, top), (x, FLOOR))
    # extra layer = room for another aquarium (on the middle shelf)
    if nl >= 3 and t > S("layers"):
        k2 = ease((t - S("layers") - 0.6) / 0.5)
        gap = ys[1] - ys[0]
        th2 = min(gap - 40, 16 * PX); ty = ys[1]
        ax0, ax1 = x0 + 30, x1 - 30
        c.save(); c.translate(0, (1 - k2) * -260); c.translate(sx * 0.5, 0)
        if k2 > 0:
            g2 = cairo.LinearGradient(0, ty - th2, 0, ty); g2.add_color_stop_rgba(0, *WATER, 0.6); g2.add_color_stop_rgba(1, 0.12, 0.45, 0.75, 0.85)
            c.rectangle(ax0, ty - th2 * 0.9, ax1 - ax0, th2 * 0.9); c.set_source(g2); c.fill()
            fish_school(c, t, ax0, ax1, ty - th2 * 0.85, ty - 8, 4, 5)
            c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(4); c.rectangle(ax0, ty - th2, ax1 - ax0, th2); c.stroke()
        c.restore()
    holder = sump
    # tank on top
    th = Ht * PX; tx0, ty1 = P(x0, top)[0], top
    c.save(); c.translate(sx, 0)
    quad(c, [(x0 + dx, top - th + dy), (x1 + dx, top - th + dy), (x1 + dx, top + dy), (x0 + dx, top + dy)]); c.set_source_rgba(0.75, 0.92, 0.95, 0.2); c.fill()
    g = cairo.LinearGradient(0, top - th, 0, top); g.add_color_stop_rgba(0, *WATER, 0.65); g.add_color_stop_rgba(1, 0.12, 0.45, 0.75, 0.85)
    quad(c, [(x0, top - th * 0.92), (x1, top - th * 0.92), (x1 + dx, top - th * 0.92 + dy), (x1 + dx, top + dy), (x1, top), (x0, top)])
    c.set_source(g); c.fill()
    c.set_source_rgb(0.75, 0.65, 0.45); c.rectangle(x0 + 3, top - 10, w - 6, 8); c.fill()
    fish_school(c, t, x0, x1, top - th + 20, top - 10, 3 + int(L / 15), 2)
    c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(4)
    c.rectangle(x0, top - th, w, th); c.stroke()
    c.move_to(x0, top - th); c.line_to(x0 + dx, top - th + dy); c.line_to(x1 + dx, top - th + dy); c.line_to(x1, top - th); c.stroke()
    c.move_to(x1 + dx, top - th + dy); c.line_to(x1 + dx, top + dy); c.line_to(x1, top); c.stroke()
    if glass:
        c.set_source_rgb(1, 0.85, 0.2); rrect(c, x0 + 12, top - 44, 86, 32, 8); c.fill()
        c.set_source_rgb(*INK); c.select_font_face("Sans", 0, 1); c.set_font_size(22); c.move_to(x0 + 22, top - 20); c.show_text(glass)
    c.restore()
    if holder > 0:   # overhead sump holder: extra tubular frame over the tank, holding the overhead sump tray
        hy = top - th - 18
        k = holder
        c.save(); c.translate(0, (1 - k) * -300)
        for x in (x0, x1): bar((x, top), (x, hy - 70), lw * 0.8)
        bar((x0, hy), (x1, hy), lw * 0.8)
        rrect(c, x0 + 14, hy - 62, w - 28, 54, 6); c.set_source_rgba(0.75, 0.92, 0.95, 0.6); c.fill()
        for i in range(int((w - 40) / 46)):
            colm = ((0.95, 0.95, 0.95), (0.25, 0.45, 0.9), (0.15, 0.15, 0.17))[i % 3]
            c.set_source_rgb(*colm); rrect(c, x0 + 22 + i * 46, hy - 54, 38, 38, 5); c.fill()
        c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(4); rrect(c, x0 + 14, hy - 62, w - 28, 54, 6); c.stroke()
        if t > S("sump") + 1.0:   # drips back into the tank
            for i in range(8):
                ph = (t * 1.7 + i * 0.31) % 1
                c.arc(x0 + 40 + i * (w - 80) / 7, hy - 4 + ph * 30, 5, 0, 6.28); c.set_source_rgba(0.3, 0.65, 1, 0.9); c.fill()
        c.restore()
    if sway > 0.2:   # shake marks
        c.set_source_rgba(0.9, 0.2, 0.2, min(1, sway)); c.set_line_width(6)
        for sgn in (-1, 1):
            xx = (x0 - 40) if sgn < 0 else (x1 + 40)
            for k in range(3): c.move_to(xx, top - 60 + k * 40); c.line_to(xx + sgn * 26, top - 70 + k * 40); c.stroke()
    return x0, x1, top, sh, tubk, nl

def stage(c, t):
    return draw_stand(c, t)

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

def tags(c, t, geo):
    x0, x1, top, sh, tubk, nl, yb = geo
    if S("frame") - 0.1 < t < S("layers") - 0.2:   # name both layers on cards 1-3, so the stand never looks like a 1-layer table
        tag(c, t, S("frame"), S("layers") - 0.2, x0 - 120, top + 4, "LAYER 1", GREEN)
        tag(c, t, S("frame") + 0.3, S("layers") - 0.2, x0 - 120, yb, "LAYER 2", GREEN)
    if S("adult") - 0.1 < t < S("space"):
        tag(c, t, S("adult"), S("space"), (x0 - 150) if t > S("layers") else min(x1 + 150, 920), FLOOR - sh * 0.5, TUB[tubk] + " TUBULAR", BLUE)
    if S("layers") - 0.1 < t < S("space"):
        tag(c, t, S("layers") + 0.3, S("space"), x1 + 10, top + sh * 0.25, f"{nl} LAYERS", GREEN) if False else None
    if S("grow") + 0.8 < t < S("frame"):
        tag(c, t, S("grow") + 0.8, S("frame"), CXS, FLOOR + 30, "BOTTOM LAYER = NO WOBBLE")
    if S("sump") + 0.6 < t < S("space"):
        tag(c, t, S("sump") + 0.6, S("space"), x0 - 150, top - 120, "SUMP HOLDER", GREEN)
    d = E("sump") - S("sump")
    if S("sump") + 0.8 * d < t < S("space"):
        tag(c, t, S("sump") + 0.8 * d, S("space"), x1 + 150, top - 120, "CUSTOMIZABLE", BLUE)
    if S("layers") + 1.0 < t < S("sump"):
        tag(c, t, S("layers") + 1.0, S("sump"), x1 + 150, FLOOR - sh * 0.3, "MORE TANKS!", GREEN)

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
OX, KX = 200, 880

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
    if S("forever") - 0.2 < t < S("grow") + 0.6: ky -= 10 * abs(math.sin(t * 6))
    if S("buy") - 0.1 < t < E("buy") + 0.3: ky -= 25 * abs(math.sin((t - S("buy")) * 9))
    R.draw_fullbody(c, kx, ky, r_c, (0.85, 0.3, 0.35), t + 0.3, km)
    if ox > -150: R.draw_fullbody(c, ox, oy, r_o, (0.95, 0.95, 0.92), t, om, apron=True)
    op = dict(t=t, look=0.45, brow=0.1, lid=0.15, pupil=1.0, twitch=0, smile=0.45, mouth=R.mouth_amt("own", t))
    if R.talking("cust", t): op["look"] = 0.7
    if om: op.update(look=0.7, mouth=0)
    op["lid"] = max(op["lid"], R.blink(t, 0.0)); op["raise"] = 0
    cp = dict(t=t, look=-0.4, look_y=-0.4, brow=-0.4, raise_=0.6, lid=0, pupil=1.15, mouth=R.mouth_amt("cust", t), smile=0.6)
    if S("forever") - 0.2 < t < S("grow") + 0.6: cp.update(look=-0.3, look_y=-0.4, brow=0.6, raise_=1.4, pupil=0.7, smile=-0.7, mouth=max(cp["mouth"], 0.4), twitch=0.5)
    if S("buy") - 0.1 < t: cp.update(smile=1.0, raise_=1.1, pupil=1.35)
    if km: cp.update(look=0.3, look_y=0)
    cp["lid"] = max(cp["lid"], R.blink(t, 0.7)); cp["raise"] = cp.pop("raise_")
    R.draw_head(c, kx, ky, r_c, R.CUST_SKIN, cp, "cust")
    if ox > -150: R.draw_head(c, ox, oy, r_o, R.OWN_SKIN, op, "own")
    sy = oy + r_o + 75; sw = math.sin(t * 13) * 30 if om else 0
    R.draw_arm(c, ox - 40, sy, ox - 75 - sw, sy + 110, ox - 70 - sw * 1.5, sy + 220, R.OWN_SKIN)
    explaining = S("grow") - 0.2 < t < E("custom") + 0.3 and R.talking("own", t + 0.2)
    if explaining: hx, hy, ex, ey, fg = ox + 170, sy - 150 + 8 * math.sin(t * 4), ox + 130, sy + 10, True
    else: hx, hy, ex, ey, fg = ox + 70 + sw, sy + 220, ox + 75, sy + 110, False
    R.draw_arm(c, ox + 40, sy, ex, ey, hx, hy, R.OWN_SKIN, finger=fg)
    csy = ky + r_c + 75
    if (S("forever") - 0.2 < t < S("grow") + 0.6) or t > S("buy") - 0.1:   # hands on head (panic) / arms up (cheer)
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
    s = 1.0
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
        geo = stage(c, t)
        c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
        kx, ky = room_chars(c, t)
        c.restore()
        tags(c, t, geo)
        c.restore()
        rg = cairo.RadialGradient(540, 960, 500, 540, 960, 1250)
        rg.add_color_stop_rgba(0, 0, 0, 0, 0); rg.add_color_stop_rgba(1, 0, 0, 0, 0.4)
        c.set_source(rg); c.paint()
        covered = V.outro(c, t)
        if not covered:
            R.draw_title(c)
            if t < V.S("outro") - 0.7:
                V.card(c, t, S("forever") - 0.1, S("frame") - 0.1, "MINIMUM 2 LAYERS", "Bottom layer = extra support", "!", RED)
                V.card(c, t, S("adult") - 0.1, S("height") - 0.2, "SMALL TANKS", "1 x 1 inch tubular", "1")
                V.card(c, t, S("height") - 0.2, S("rule") - 0.2, "OVER 30 IN LONG", "1½ x 1½ tubular", "2")
                V.card(c, t, S("rule") - 0.2, S("layers") - 0.2, "MUST BE 2 x 2", "50+ in x 18+ in, or 10mm+", "3", RED)
                V.card(c, t, S("layers") - 0.2, S("sump") - 0.2, "EXTRA LAYERS", "Taller + more tanks", "4")
                V.card(c, t, S("sump") - 0.2, E("space") + 0.2, "OVERHEAD SUMP?", "Holder over the tank", "5")
                V.card(c, t, S("custom") - 0.1, E("buy") + 0.3, "WE BUILD YOUR STAND", "Tell us your tank size", "+")
                V.card(c, t, _o0 + 0.1, V.S("outro") - 0.75, "FOLLOW FOR MORE", "Fish keeping tips", "+")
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
