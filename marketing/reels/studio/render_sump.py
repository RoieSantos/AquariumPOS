"""Overhead vs undersump reel. One showroom scene (based on render_gallons.py): Tank A with an overhead sump tray,
Tank B with an undersump hidden in its stand, animated water flow in both, the customer throws a big arowana into
the overhead tank (it clogs and overflows), then a comparison panel with the quick rule -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_sump.py OUT.mp4 [frames,csv]"""
import os, sys, math, subprocess
import os as _os
NO_TEXT = bool(_os.environ.get("NO_TEXT"))
COVER = bool(_os.environ.get("COVER"))   # cover frame: doors open + big OVERHEAD / UNDERSUMP labels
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
R.CAPTION_Y = 1560
S, E = V.S, V.E
DUR = R.SYNC["dur"]
GREEN = V.GREEN
RED = (0.8, 0.2, 0.2)
BLUE = (0.1, 0.45, 0.85)
WATER = (0.35, 0.72, 0.95)
# the outro screen slides in late, so "Not sure? Send us your tank size..." is seen with the card first
_o0, _o1 = V.T["outro"]; V.T["outro"] = (_o0 + 0.62 * (_o1 - _o0), _o1)

# ---------------- layout (screen coordinates)
AX0, AX1, BX0, BX1 = 30, 520, 560, 1050
TT, TB = 600, 900          # tank body top / bottom
DX, DY = 26, -20           # depth offset
SB = 1110                  # stand bottom
TRAY = (AX0 + 6, TT - 52, AX1 - AX0 - 12, 46)
SUMP = (BX0 + 22, 962, BX1 - BX0 - 44, 132)
OVF = (BX1 - 66, TT + 8, 52, TB - TT - 8)   # overflow box in tank B (x, y, w, h)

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

def flow_dots(c, t, pts, speed, n, strong):
    for i in range(n):
        u = ((t * speed + i / n) % 1)
        x, y = path_pt(pts, u)
        c.arc(x, y, 6 if strong else 4, 0, 6.28); c.set_source_rgba(0.2, 0.6, 1, 0.95 if strong else 0.5); c.fill()

def fish_school(c, t, x0, x1, y0, y1, n, seed):
    cols = [(1, 0.55, 0.1), (0.95, 0.85, 0.2), (0.9, 0.25, 0.3), (0.3, 0.8, 0.95)]
    for j in range(n):
        ph = j * 1.9 + seed; sp = 0.3 + 0.06 * (j % 3)
        u = (math.sin(t * sp + ph) + 1) / 2; dirn = 1 if math.cos(t * sp + ph) > 0 else -1
        V.small_fish(c, lerp(x0 + 25, x1 - 25, u), lerp(y0 + 20, y1 - 20, (j * 0.41 + seed * 0.13) % 1) + 4 * math.sin(t * 2 + ph),
                     dirn, cols[(j + seed) % 4], t, ph, 12)

def tank_body(c, x0, x1, murky=0.0):
    quad(c, [(x0 + DX, TT + DY), (x1 + DX, TT + DY), (x1 + DX, TB + DY), (x0 + DX, TB + DY)]); c.set_source_rgba(0.75, 0.92, 0.95, 0.18); c.fill()
    wl = TT + 18
    g = cairo.LinearGradient(0, wl, 0, TB)
    top = (lerp(WATER[0], 0.55, murky), lerp(WATER[1], 0.5, murky), lerp(WATER[2], 0.3, murky))
    g.add_color_stop_rgba(0, *top, 0.65); g.add_color_stop_rgba(1, lerp(0.12, 0.4, murky), lerp(0.45, 0.35, murky), lerp(0.75, 0.2, murky), 0.8)
    quad(c, [(x0, wl), (x1, wl), (x1 + DX, wl + DY), (x1 + DX, TB + DY), (x1, TB), (x0, TB)]); c.set_source(g); c.fill()
    c.set_source_rgb(0.75, 0.65, 0.45); c.rectangle(x0 + 3, TB - 14, x1 - x0 - 6, 12); c.fill()

def tank_glass(c, x0, x1):
    c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(4)
    c.rectangle(x0, TT, x1 - x0, TB - TT); c.stroke()
    c.move_to(x0, TT); c.line_to(x0 + DX, TT + DY); c.line_to(x1 + DX, TT + DY); c.line_to(x1, TT); c.stroke()
    c.move_to(x1 + DX, TT + DY); c.line_to(x1 + DX, TB + DY); c.line_to(x1, TB); c.stroke()
    c.set_source_rgba(1, 1, 1, 0.3); c.set_line_width(5); c.move_to(x0 + 18, TT + 14); c.line_to(x0 + 45, TT + 60); c.stroke()

def simple_stand(c, x0, x1):
    c.set_source_rgb(0.12, 0.12, 0.15)
    rrect(c, x0 - 8, TB, x1 - x0 + 16, 20, 4); c.fill()
    for x in (x0 - 8, x1 - 10):
        c.rectangle(x, TB, 18, SB - TB); c.fill()
    rrect(c, x0 - 8, SB - 24, x1 - x0 + 16, 20, 4); c.fill()

# ---------------- Tank A: overhead sump
def clog(t):  return keyed(t, [(E("fish") + 0.7, 0), (E("fish") + 1.8, 1)])
def thrown(t): return t > E("fish") + 0.55

def tank_a(c, t):
    simple_stand(c, AX0, AX1)
    m = 0.6 * clog(t)
    tank_body(c, AX0, AX1, m)
    if not thrown(t):
        fish_school(c, t, AX0, AX1, TT + 30, TB - 10, 5, 1)
    else:   # the big arowana squeezed in, flapping
        d = t - E("fish") - 0.55
        k = ease(min(1, d / 0.25))
        c.save(); c.translate((AX0 + AX1) / 2 + 10 * math.sin(t * 7), TT + 140 + 8 * math.sin(t * 5)); c.scale(1.3, 1.3)
        V.arowana(c, 0, 0, 1 if math.sin(t * 0.8) > -0.6 else -1, t * 2); c.restore()
        if d < 0.6:   # splash
            c.set_source_rgba(*WATER, 0.9 * (1 - d / 0.6))
            for i in range(14):
                a = -math.pi * (i + 0.5) / 14
                rr = 40 + 260 * d
                c.arc((AX0 + AX1) / 2 + rr * math.cos(a), TT + rr * math.sin(a) * 0.8, 9, 0, 6.28); c.fill()
    # pump + up pipe
    pts = [(AX0 + 40, TB - 26), (AX0 + 40, TT - 70), (AX0 + 70, TT - 70)]
    c.set_source_rgb(0.15, 0.15, 0.18); rrect(c, AX0 + 18, TB - 50, 46, 36, 6); c.fill()
    pipe(c, pts)
    tank_glass(c, AX0, AX1)
    # tray on top
    x, y, w, h = TRAY
    rrect(c, x, y, w, h, 4); c.set_source_rgba(0.75, 0.92, 0.95, 0.45); c.fill()
    for i in range(int(w // 34)):   # filter media blocks
        col = ((0.95, 0.95, 0.95), (0.25, 0.45, 0.9), (0.15, 0.15, 0.17), (0.95, 0.6, 0.7))[i % 4]
        c.set_source_rgb(*col); rrect(c, x + 6 + i * 34, y + 10, 28, h - 16, 5); c.fill()
    if m > 0:   # brown sludge clogging the media
        c.set_source_rgba(0.45, 0.28, 0.12, 0.85 * clog(t)); rrect(c, x + 4, y + 6, w - 8, h - 10, 5); c.fill()
    c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(4); rrect(c, x, y, w, h, 4); c.stroke()
    active = t > S("over2") or COVER
    if active:
        strong = S("over2") < t < E("over2") + 0.5
        flow_dots(c, t, pts, 0.7, 6, strong)
        if clog(t) < 0.5:   # drips through the media back into the tank
            for i in range(10):
                ph = (t * 1.6 + i * 0.37) % 1; dx = x + 20 + i * (w - 40) / 9
                c.set_source_rgba(0.3, 0.65, 1, 0.85 if strong else 0.5)
                c.arc(dx, y + h + ph * 22, 4, 0, 6.28); c.fill()
        else:   # clogged: water spills over the tray edges
            k = clog(t)
            c.set_source_rgba(*WATER, 0.85)
            for side, sx in ((-1, x - 4), (1, x + w + 4)):
                c.set_line_width(10); c.move_to(sx, y + 6); c.curve_to(sx + side * 30, y + 20, sx + side * 40, y + 120, sx + side * 44, y + 250 * k); c.stroke()
            for i in range(8):
                ph = (t * 1.4 + i * 0.29) % 1
                c.arc(x + w + 48 + 10 * math.sin(i), y + 80 + ph * 400, 6, 0, 6.28); c.fill()

# ---------------- Tank B: undersump
def doors_open(t): return 1.0   # no cabinet doors: the undersump is visible from the start (Roie)

def tank_b(c, t):
    # stand cabinet
    c.set_source_rgb(0.1, 0.1, 0.13); rrect(c, BX0 - 8, TB, BX1 - BX0 + 16, SB - TB, 6); c.fill()
    c.set_source_rgb(0.05, 0.05, 0.07); c.rectangle(BX0 + 8, TB + 26, BX1 - BX0 - 16, SB - TB - 40); c.fill()
    # sump with chambers
    x, y, w, h = SUMP
    rrect(c, x, y, w, h, 4); c.set_source_rgba(0.75, 0.92, 0.95, 0.25); c.fill()
    c.set_source_rgba(*WATER, 0.7); c.rectangle(x + 3, y + 26, w - 6, h - 29); c.fill()
    divs = [x + w * 0.62, x + w * 0.36]
    for i, dx_ in enumerate(divs):
        c.set_source_rgba(0.2, 0.55, 0.6, 0.95); c.set_line_width(4)
        c.move_to(dx_, y + (8 if i == 0 else 30)); c.line_to(dx_, y + h - (30 if i == 0 else 4)); c.stroke()
    for k_, col in enumerate(((0.95, 0.95, 0.95), (0.25, 0.45, 0.9), (0.15, 0.15, 0.17))):   # media in the chambers
        c.set_source_rgb(*col); rrect(c, x + w * 0.66 + k_ * 34, y + 40, 28, h - 52, 5); c.fill()
    c.set_source_rgb(0.15, 0.15, 0.18); rrect(c, x + 16, y + h - 44, 48, 38, 6); c.fill()   # return pump
    c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(4); rrect(c, x, y, w, h, 4); c.stroke()
    # tank + overflow box + pipes
    tank_body(c, BX0, BX1)
    fish_school(c, t, BX0, OVF[0], TT + 30, TB - 10, 5, 2)
    ox, oy, ow, oh = OVF
    c.set_source_rgba(0.08, 0.1, 0.14, 0.85); rrect(c, ox, oy, ow, oh, 4); c.fill()
    c.set_source_rgba(0.3, 0.3, 0.35, 1); c.set_line_width(2)
    for i in range(6): c.move_to(ox + 4, oy + 8 + i * 8); c.line_to(ox + ow - 4, oy + 8 + i * 8); c.stroke()   # teeth
    drain = [(ox + 14, oy + 6), (ox + 14, y + 30), (x + w - 30, y + 60), (x + w * 0.5, y + 80), (x + w * 0.2, y + 90), (x + 40, y + h - 30)]
    # return line runs back up INSIDE the overflow box, next to the drain, and spills into the tank
    ret = [(x + 40, y + h - 40), (x + 40, TB + 40), (ox + 38, TB + 40), (ox + 38, TT - 26), (ox - 34, TT - 26), (ox - 34, TT + 26)]
    pipe(c, [(ox + 14, TB - 2), (ox + 14, y + 2)], 10)
    pipe(c, ret, 10)
    tank_glass(c, BX0, BX1)
    if t > S("under2") - 0.1 or COVER:
        strong = S("under2") < t < E("under2") + 0.5
        flow_dots(c, t, drain, 0.45, 8, strong)
        flow_dots(c, t, ret, 0.45, 8, strong)
    # cabinet doors (closed until the owner opens them)
    op = doors_open(t)
    if op < 1:
        half = (BX1 - BX0 + 16) / 2
        for side in (0, 1):
            dw = half * (1 - op)
            dx_ = BX0 - 8 if side == 0 else BX1 + 8 - dw
            c.set_source_rgb(0.16, 0.16, 0.2); rrect(c, dx_, TB + 22, dw, SB - TB - 30, 5); c.fill()
            c.set_source_rgb(0.35, 0.35, 0.4); c.set_line_width(3); rrect(c, dx_, TB + 22, dw, SB - TB - 30, 5); c.stroke()
            if dw > 30:
                c.set_source_rgb(0.7, 0.7, 0.75); c.arc(dx_ + (dw - 18 if side == 0 else 18), (TB + SB) / 2, 6, 0, 6.28); c.fill()

# ---------------- labels / arrows
def tag(c, t, at, x, y, txt, col=GREEN):
    if NO_TEXT: return
    k = ease((t - at) / 0.2)
    if k <= 0 or t > S("rule1") - 0.1: return
    c.save(); c.translate(x, y); c.scale(k, k)
    c.select_font_face("Anton"); c.set_font_size(42); te = c.text_extents(txt)
    bw = te.width + 44
    rrect(c, -bw / 2, -34, bw, 68, 34); c.set_source_rgb(*col); c.fill_preserve()
    c.set_source_rgb(1, 1, 1); c.set_line_width(4); c.stroke()
    c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.show_text(txt)
    c.restore()

def labels(c, t):
    a = S("over3"); d = E("over3") - a
    for i, txt in enumerate(("SIMPLE", "CHEAPER", "EASY TO CLEAN")):
        if t < S("under1"): tag(c, t, a + i * d * 0.3, (AX0 + AX1) / 2, 700 + i * 80, txt)
    if S("over4") < t < S("under1"): tag(c, t, S("over4") + 0.3, (AX0 + AX1) / 2, 960, "VISIBLE + NOISY", RED)
    a = S("under3"); d = E("under3") - a
    for i, txt in enumerate(("HIDDEN", "QUIET", "MORE WATER = STABLE")):
        if t < S("fish"): tag(c, t, a + i * d * 0.3, (BX0 + OVF[0]) / 2, 700 + i * 80, txt)
    if S("fish") < t < S("rule1"):
        if t > E("fish") + 1.4: tag(c, t, E("fish") + 1.4, (AX0 + AX1) / 2, TT - 110, "CLOGGED!", RED)

def hook_arrows(c, t):
    k = ease((t - 0.4) / 0.3) * (1 - ease((t - S("follow") - 0.3) / 0.3))
    if k <= 0: return
    c.set_source_rgba(1, 0.87, 0.15, k); c.set_line_width(14); c.set_line_cap(cairo.LINE_CAP_ROUND)
    for sx, ex, ey in ((470, 275, 940), (610, 805, 940)):
        sy = 1080; c.move_to(sx, sy); c.curve_to(sx, sy - 60, ex, ey + 80, ex, ey); c.stroke()
        ang = -math.pi / 2; c.move_to(ex, ey - 20); c.line_to(ex - 22, ey + 16); c.line_to(ex + 22, ey + 16); c.close_path(); c.fill()
    c.select_font_face("Anton"); c.set_font_size(150)
    for qx, ph in ((275, 0), (805, 1.3)):
        sc = 1 + 0.12 * math.sin(t * 8 + ph)
        c.save(); c.translate(qx, 760); c.scale(sc, sc); c.move_to(-35, 50); c.text_path("?")
        c.set_source_rgba(0, 0, 0, k); c.set_line_width(12); c.stroke_preserve(); c.set_source_rgba(1, 0.87, 0.15, k); c.fill(); c.restore()

# ---------------- comparison panel + quick rule
ROWS = [("WHERE", "On top of the tank", "Inside the stand"),
        ("LOOK", "Visible", "Hidden, clean"),
        ("NOISE", "Noisier", "Quieter"),
        ("PRICE", "Cheaper", "About 3-4x"),
        ("BEST FOR", "Under 4 ft, freshwater, normal stocking", "4 ft+, big messy fish, marine")]

def wrap(c, txt, maxw):
    out, cur = [], ""
    for w_ in txt.split():
        if c.text_extents((cur + " " + w_).strip()).width > maxw and cur: out.append(cur); cur = w_
        else: cur = (cur + " " + w_).strip()
    return out + [cur]

def compare_panel(c, t):
    if NO_TEXT: return
    a, b = S("rule1") - 0.15, E("rule2") + 0.4
    k = V.slide(t, a, b)
    if k <= 0.001: return
    c.save(); c.translate(540, 720); c.scale(k, k); c.translate(-540, -720)
    V.panel_base(c, 320, 830, "OVERHEAD vs UNDERSUMP")
    mid = S("rule2") + 0.66 * (E("rule2") - S("rule2"))
    hi_a = S("rule1") < t < S("rule2") - 0.1 or t > mid
    hi_b = t > S("rule2") - 0.1
    cols = [(405, 340, hi_a, "OVERHEAD"), (780, 340, hi_b, "UNDERSUMP")]
    for cx_, cw, hi, name in cols:
        rrect(c, cx_ - cw / 2, 410, cw, 630, 20)
        c.set_source_rgba(*(GREEN if hi else (0.9, 0.9, 0.92)), 0.22 if hi else 1); c.fill_preserve()
        c.set_source_rgba(*(GREEN if hi else (0.8, 0.8, 0.82)), 1); c.set_line_width(6 if hi else 2); c.stroke()
        c.select_font_face("Anton"); c.set_font_size(54); te = c.text_extents(name)
        c.move_to(cx_ - te.width / 2 - te.x_bearing, 465); c.set_source_rgb(*(GREEN if hi else (0.3, 0.3, 0.35))); c.show_text(name)
    y = 520
    for lab, va, vb in ROWS:
        c.select_font_face("Anton"); c.set_font_size(32); c.set_source_rgb(0.45, 0.45, 0.5)
        c.move_to(82, y + 30); c.show_text(lab if lab != "BEST FOR" else "BEST")
        if lab == "BEST FOR": c.move_to(82, y + 68); c.show_text("FOR")
        c.select_font_face("Archivo Black"); c.set_font_size(34); c.set_source_rgb(0.08, 0.08, 0.1)
        nl = 1
        for cx_, txt in ((405, va), (780, vb)):
            ls = wrap(c, txt, 315)
            for j, l in enumerate(ls):
                te = c.text_extents(l); c.move_to(cx_ - te.width / 2 - te.x_bearing, y + 32 + j * 42); c.show_text(l)
            nl = max(nl, len(ls))
        y += 46 + 42 * nl
    if t > mid:   # "In between? We'll give you both prices."
        kk = ease((t - mid) / 0.25)
        c.save(); c.translate(540, 1095); c.scale(kk, kk)
        c.select_font_face("Anton"); c.set_font_size(44); txt = "IN BETWEEN? WE'LL QUOTE BOTH"
        te = c.text_extents(txt); bw = te.width + 60
        rrect(c, -bw / 2, -40, bw, 80, 40); c.set_source_rgb(*BLUE); c.fill()
        c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.set_source_rgb(1, 1, 1); c.show_text(txt)
        c.restore()
    c.restore()

MORE = ["CANISTER", "TRICKLE", "SPONGE", "HANG-ON-BACK", "INTERNAL", "UNDERGRAVEL", "BOX / CORNER"]

def more_panel(c, t):
    """Other filter types (Roie, 2026-12-14) + "Want to know more?"."""
    if NO_TEXT: return
    a, b = S("more") - 0.15, _o0 - 0.1
    k = V.slide(t, a, b)
    if k <= 0.001: return
    d = E("more") - S("more")
    c.save(); c.translate(540, 720); c.scale(k, k); c.translate(-540, -720)
    V.panel_base(c, 320, 800, "THERE ARE MORE FILTERS")
    cols = [(0.2, 0.45, 0.85), (0.15, 0.6, 0.55), (0.95, 0.55, 0.15), (0.6, 0.35, 0.8), (0.85, 0.3, 0.4), (0.55, 0.42, 0.25), (0.3, 0.3, 0.38)]
    for i, (nm, col) in enumerate(zip(MORE, cols)):
        ki = ease((t - (S("more") + (0.16 + i * 0.09) * d)) / 0.2)
        if ki <= 0: continue
        y = 435 + i * 86
        c.save(); c.translate(540, y); c.scale(ki, ki)
        rrect(c, -360, -37, 720, 74, 37); c.set_source_rgb(*col); c.fill()
        c.select_font_face("Anton"); c.set_font_size(50); txt = nm + " FILTER"; te = c.text_extents(txt)
        c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.set_source_rgb(1, 1, 1); c.show_text(txt)
        c.restore()
    kq = ease((t - (S("more") + 0.82 * d)) / 0.25)
    if kq > 0:
        c.save(); c.translate(540, 1050); c.scale(kq, kq)
        c.select_font_face("Anton"); c.set_font_size(64); txt = "WANT TO KNOW MORE?"; te = c.text_extents(txt)
        c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing)
        c.text_path(txt); c.set_source_rgb(0, 0, 0); c.set_line_width(12); c.stroke_preserve(); c.set_source_rgb(1, 0.87, 0.15); c.fill()
        c.restore()
    c.restore()

# ---------------- characters (world coords, camera like render_gallons)
CAM = (1.2, 540, V.ROOM_CY)
OX, KX = 260, 820

def fish_hold(t): return S("fish") + 0.2 < t < E("fish") + 0.55

def room_chars(c, t):
    r_o, r_c = 132, 128
    base = 1105 + V.CHAR_DY
    ox, om = R.walk_x(t, -240, OX, S("follow") + 0.6, 1.3)
    kx, km = R.walk_x(t, 540, KX, S("follow") + 0.9, 1.1)
    oy = base - (abs(math.sin(t * 13)) * 12 if om else 4 * math.sin(t * 1.8))
    ky = base + 5 - (abs(math.sin(t * 13 + 1)) * 12 if km else 4 * math.sin(t * 1.6 + 1))
    if t < S("follow"): ky -= 10 * abs(math.sin(t * 6))   # panicking
    R.draw_fullbody(c, kx, ky, r_c, (0.85, 0.3, 0.35), t + 0.3, km)
    if ox > -150: R.draw_fullbody(c, ox, oy, r_o, (0.95, 0.95, 0.92), t, om, apron=True)
    op = dict(t=t, look=0.45, brow=0.1, lid=0.15, pupil=1.0, twitch=0, smile=0.4, mouth=R.mouth_amt("own", t))
    if R.talking("cust", t): op["look"] = 0.7
    if S("fish") < t < E("fish") + 1.8: op.update(look=0.7, brow=0.9, lid=0, pupil=0.6, smile=-0.6)
    if S("messy") - 0.1 < t < E("messy") + 0.3: op.update(look=0.0, brow=0.8, lid=0.3, twitch=0.8, smile=-0.3, mouth=min(1, op["mouth"] * 1.3))
    if t > S("rule1"): op.update(smile=0.8, brow=-0.2, pupil=1.2)
    if om: op.update(look=0.7, mouth=0)
    op["lid"] = max(op["lid"], R.blink(t, 0.0)); op["raise"] = 0
    cp = dict(t=t, look=-0.4, look_y=-0.4, brow=-0.4, raise_=0.6, lid=0, pupil=1.15, mouth=R.mouth_amt("cust", t), smile=0.6)
    if t < S("follow"): cp.update(look=0.0, look_y=-0.2, brow=0.6, raise_=1.4, pupil=0.7, smile=-0.7, mouth=max(cp["mouth"], 0.4))
    if S("fish") - 0.1 < t < E("fish") + 0.6: cp.update(smile=1.0, raise_=1.1, pupil=1.35, look=-0.6, look_y=-0.3)
    if E("fish") + 0.6 < t < S("rule1"): cp.update(raise_=1.4, pupil=0.6, smile=-0.6, look=-0.7, look_y=-0.4, mouth=max(cp["mouth"], 0.3))
    if km: cp.update(look=0.3, look_y=0)
    cp["lid"] = max(cp["lid"], R.blink(t, 0.7)); cp["raise"] = cp.pop("raise_")
    R.draw_head(c, kx, ky, r_c, R.CUST_SKIN, cp, "cust")
    if ox > -150: R.draw_head(c, ox, oy, r_o, R.OWN_SKIN, op, "own")
    # owner arms: point at tank A (overhead lines) or tank B (undersump lines)
    sy = oy + r_o + 75; sw = math.sin(t * 13) * 30 if om else 0
    R.draw_arm(c, ox - 40, sy, ox - 75 - sw, sy + 110, ox - 70 - sw * 1.5, sy + 220, R.OWN_SKIN)
    at_a = any(S(k) - 0.2 < t < E(k) + 0.3 for k in ("over1", "over2", "over3", "over4"))
    at_b = any(S(k) - 0.2 < t < E(k) + 0.3 for k in ("under1", "under2", "under3", "under4", "messy", "rule1", "rule2"))
    if at_a: hx, hy, ex, ey, fg = ox + 90, sy - 190 + 8 * math.sin(t * 4), ox + 110, sy + 0, True
    elif at_b: hx, hy, ex, ey, fg = ox + 230, sy - 120 + 8 * math.sin(t * 4), ox + 150, sy + 20, True
    else: hx, hy, ex, ey, fg = ox + 70 + sw, sy + 220, ox + 75, sy + 110, False
    R.draw_arm(c, ox + 40, sy, ex, ey, hx, hy, R.OWN_SKIN, finger=fg)
    csy = ky + r_c + 75
    if fish_hold(t):   # customer lifts the big arowana over his head
        R.draw_arm(c, kx - 40, csy, kx - 110, csy - 70, kx - 90, csy - 210, R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 110, csy - 70, kx + 90, csy - 210, R.CUST_SKIN)
    elif t < S("follow"):   # arms out, panicking
        R.draw_arm(c, kx - 40, csy, kx - 120, csy - 40, kx - 150, csy - 120 + 10 * math.sin(t * 9), R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 120, csy - 40, kx + 150, csy - 120 - 10 * math.sin(t * 9), R.CUST_SKIN)
    else:
        R.draw_arm(c, kx - 40, csy, kx - 70, csy + 110, kx - 70, csy + 220, R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 70, csy + 110, kx + 70, csy + 220, R.CUST_SKIN)
    return kx, ky

def to_screen(x, y):
    s, cx, cy = CAM
    return W / 2 + (x - cx) * s, H / 2 + (y - cy) * s

def flying_fish(c, t, kx, ky):
    """The arowana held up, then thrown in an arc into tank A."""
    hx, hy = to_screen(kx, ky - 260)
    if fish_hold(t) and t < E("fish") + 0.0:
        V.arowana(c, hx, hy + 6 * math.sin(t * 6), -1, t * 3); return
    d = t - E("fish")
    if 0 <= d < 0.55:
        u = d / 0.55; tx, ty = (AX0 + AX1) / 2, TT + 120
        x = lerp(hx, tx, u); y = lerp(hy, ty, u) - 380 * math.sin(math.pi * u)
        c.save(); c.translate(x, y); c.rotate(-1.2 * u); V.arowana(c, 0, 0, -1, t * 6); c.restore()

def cover_labels(c):
    """Big labels for the cover: what each tank's filter is and where it sits."""
    def pill(x, y, txt, col):
        c.select_font_face("Anton"); c.set_font_size(64); te = c.text_extents(txt); bw = te.width + 56
        rrect(c, x - bw / 2, y - 48, bw, 96, 48); c.set_source_rgb(*col); c.fill_preserve()
        c.set_source_rgb(1, 1, 1); c.set_line_width(6); c.stroke()
        c.move_to(x - te.width / 2 - te.x_bearing, y - te.height / 2 - te.y_bearing); c.show_text(txt)
    def arrow(x, y0, y1, col):
        c.set_source_rgb(0, 0, 0); c.set_line_width(22); c.move_to(x, y0); c.line_to(x, y1); c.stroke()
        c.set_source_rgb(*col); c.set_line_width(12); c.move_to(x, y0); c.line_to(x, y1); c.stroke()
        d = 1 if y1 > y0 else -1
        c.move_to(x, y1 + d * 26); c.line_to(x - 30, y1 - d * 8); c.line_to(x + 30, y1 - d * 8); c.close_path()
        c.set_source_rgb(*col); c.fill_preserve(); c.set_source_rgb(0, 0, 0); c.set_line_width(4); c.stroke()
    ax = (AX0 + AX1) / 2 + 20; bx = (BX0 + OVF[0]) / 2
    arrow(ax, TT + 150, TT - 10, (1, 0.87, 0.15)); pill(ax, TT + 190, "OVERHEAD", GREEN)
    arrow(bx, TT + 150, SUMP[1] - 6, (1, 0.87, 0.15)); pill(bx, TT + 110, "UNDERSUMP", BLUE)

ZOOM, FY = 1.6, 830   # close-up on the tank being explained (tank + its filter fill the screen)

def focus_cam(c, t):
    """Zoom on tank A while the owner explains the overhead sump, pan to tank B for the undersump, then zoom out."""
    if COVER: return
    s = keyed(t, [(S("over1") - 0.3, 1.0), (S("over1") + 0.4, ZOOM), (E("under4") + 0.2, ZOOM), (E("under4") + 0.8, 1.0)])
    if s <= 1.0001: return
    fx = keyed(t, [(E("over4") + 0.1, (AX0 + AX1) / 2), (S("under1") + 0.5, (BX0 + BX1) / 2)])
    k = (s - 1) / (ZOOM - 1)
    tx, ty = lerp(fx, 540, k), lerp(FY, 1000, k)
    c.translate(tx, ty); c.scale(s, s); c.translate(-fx, -FY)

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
        tank_a(c, t); tank_b(c, t)
        c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
        kx, ky = room_chars(c, t)
        c.restore()
        flying_fish(c, t, kx, ky)
        labels(c, t)
        if COVER: cover_labels(c)
        else: hook_arrows(c, t)
        c.restore()
        rg = cairo.RadialGradient(540, 960, 500, 540, 960, 1250)
        rg.add_color_stop_rgba(0, 0, 0, 0, 0); rg.add_color_stop_rgba(1, 0, 0, 0, 0.4)
        c.set_source(rg); c.paint()
        covered = V.outro(c, t)
        if not covered:
            R.draw_title(c)
            if t < V.S("outro") - 0.7:
                V.card(c, t, S("over1") + 0.2, S("over4") - 0.05, "OVERHEAD SUMP", "Tray on top of tank", "A")
                V.card(c, t, S("over4") - 0.05, S("under1") - 0.05, "DOWNSIDES", "Visible + noisier", "!", RED)
                V.card(c, t, S("under1") + 0.2, S("under4") - 0.05, "UNDERSUMP", "Box hidden in stand", "B")
                V.card(c, t, S("under4") - 0.05, S("fish") + 0.2, "UNDERSUMP PRICE", "About 3-4x more", "B")
                V.card(c, t, S("messy") - 0.2, S("rule1") - 0.1, "BIG MESSY FISH?", "Go undersump", "!", RED)
                compare_panel(c, t)
                more_panel(c, t)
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
