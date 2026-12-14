"""Gallons explained (15 / 20 / 35 / 50 / 75 gal). Based on render_glass.py:
shop counter (customer thinks a tiny bowl is 75 gallons, then stretches his arms) -> showroom where
the shop's standard tanks grow one after another, drawn to the same scale -> glass tips -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_gallons.py OUT.mp4 [frames,csv]"""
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
R.CAPTION_Y = lambda t: 1600 if t < R.SYNC['t_swap'] else 1560   # keep the bowl / the tank stand clear
V.drain_amt = lambda t: 0.0
R.TITLE = R.SYNC.get("title", R.TITLE)
S, E = V.S, V.E
DUR = R.SYNC["dur"]; TSW = R.SYNC["t_swap"]
R.T_SWAP = TSW; V.T_SWAP = TSW
GREEN = V.GREEN
RED = (0.8, 0.2, 0.2)
WATER = (0.35, 0.72, 0.95)

# The shop's standard tanks (from Roie, 2026-12-14): gallons, L x W x H inches, liters
TANKS = [(15, 24, 12, 12, 57), (20, 24, 12, 16, 76), (35, 30, 16, 18, 142), (50, 36, 18, 18, 191), (75, 48, 18, 20, 283)]
GTAGS = ["g15", "g20", "g35", "g50", "g75"]

# ---------------- shop scene: the tiny "75 gallon" bowl
BOWL = (560, 1333, 68)   # x, bottom y, radius

def bowl_p(t): return ease((t - S("q1") - 1.0) / 0.25)
def spread_p(t): return keyed(t, [(S("forever") - 0.1, 0), (S("forever") + 0.35, 1), (E("forever") + 0.5, 1), (E("forever") + 0.9, 0)])

def bowl(c, t):
    k = bowl_p(t)
    if k <= 0: return
    x, yb, r = BOWL
    c.save(); c.translate(x, yb); c.scale(k, k)
    cy = -r * 0.95
    c.arc(0, cy, r, 0, 6.28); c.set_source_rgba(0.75, 0.92, 0.95, 0.35); c.fill()
    c.save(); c.arc(0, cy, r, 0, 6.28); c.clip()
    c.rectangle(-r, cy - r * 0.35, 2 * r, 2 * r); c.set_source_rgba(*WATER, 0.7); c.fill()
    c.restore()
    V.small_fish(c, 6 * math.sin(t * 2), cy + 10, 1 if math.cos(t * 2) > 0 else -1, (1, 0.55, 0.1), t, 0, 12)
    c.arc(0, cy, r, 0, 6.28); c.set_source_rgba(0.2, 0.45, 0.5, 0.95); c.set_line_width(4); c.stroke()
    c.save(); c.translate(0, cy - r * 0.92); c.scale(1, 0.25); c.arc(0, 0, r * 0.55, 0, 6.28); c.restore()
    c.set_source_rgba(0.2, 0.45, 0.5, 0.95); c.set_line_width(3); c.stroke()
    # "75 GAL?" sticker
    c.set_source_rgb(1, 0.85, 0.2); rrect(c, -46, -40, 92, 30, 8); c.fill()
    c.set_source_rgb(*INK); c.select_font_face("Sans", 0, 1); c.set_font_size(20)
    te = c.text_extents("75 GAL?"); c.move_to(-te.width / 2 - te.x_bearing, -18); c.show_text("75 GAL?")
    c.restore()

def own1(t):
    p = dict(t=t, look=0.6, brow=0.0, lid=0.0, pupil=1.0, twitch=0, smile=0.3, mouth=R.mouth_amt("own", t))
    if S("q1") + 1.0 < t < S("howlong") - 0.1:
        p.update(look=0.5, look_y=0.5, brow=0.5, smile=-0.1)                  # stares at the bowl
    if S("howlong") - 0.1 < t < E("howlong") + 0.3:
        p.update(look=0.0, brow=0.6, lid=0.55, twitch=0.6, smile=-0.4)       # deadpan to camera
    if S("forever") < t < S("follow"):
        p.update(look=0.7, brow=0.9, lid=0.0, pupil=0.7, smile=-0.3)
    if t > S("follow"):
        p.update(look=0.6, brow=-0.2, smile=0.7, pupil=1.1)
    if not (S("howlong") < t < E("howlong")): p["lid"] = max(p["lid"], R.blink(t, 0.0))
    p["raise"] = 0
    return p

def cust1(t):
    p = dict(t=t, look=-0.6, brow=-0.4, raise_=0.6, lid=0, pupil=1.2, mouth=R.mouth_amt("cust", t), smile=0.9)
    if S("q1") + 1.0 < t < E("q1") + 0.2:
        p.update(look=-0.6, look_y=0.4, smile=1.0, raise_=0.9)
    if S("howlong") < t < S("forever"):
        p.update(look=-0.6, raise_=1.2, pupil=0.8, smile=-0.2)
    if S("forever") - 0.1 < t < S("follow"):
        p.update(look=-0.3, raise_=1.3, pupil=1.4, smile=1.0)
    p["lid"] = max(p["lid"], R.blink(t, 0.7)); p["raise"] = p.pop("raise_")
    return p

def camera1(t):
    z = keyed(t, [(S("howlong") - 0.2, 0), (S("howlong"), 1), (E("howlong") + 0.1, 1), (E("howlong") + 0.4, 0)])
    zb = keyed(t, [(S("q1") + 0.9, 0), (S("q1") + 1.3, 1), (E("q1") - 0.1, 1), (E("q1") + 0.2, 0)])
    s = 1.2; cx, cy = 540, 1010
    if zb > 0:   # push in on the bowl
        s = lerp(1.2, 1.45, zb); cx = lerp(540, 580, zb); cy = lerp(1010, 1080, zb)
    if z > 0:    # owner close-up
        s = lerp(1.2, 2.4, z); cx = lerp(540, 300, z); cy = lerp(1010, 1000, z)
    a = S("forever")
    if a < t < a + 0.7:
        k = (a + 0.7 - t) / 0.7 * 18; cx += k * math.sin(t * 97); cy += k * math.cos(t * 83)
    return s, cx, cy

def part1(c, t, bg1):
    s, cx, cy = camera1(t)
    c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
    c.set_source_surface(bg1, 0, 0); c.paint()
    ob = 4 * math.sin(t * 1.8); cb = 4 * math.sin(t * 1.6 + 1)
    R.draw_body(c, 300, 1000 + ob, 160, (0.95, 0.95, 0.92), apron=True)
    R.draw_body(c, 790, 1010 + cb, 155, (0.85, 0.3, 0.35))
    R.draw_counter(c, t)
    R.draw_head(c, 790, 1010 + cb, 155, R.CUST_SKIN, cust1(t), "cust")
    R.draw_head(c, 300, 1000 + ob, 160, R.OWN_SKIN, own1(t), "own")
    bowl(c, t)
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    R.draw_arm(c, 230, 1250, 200, 1300, 170, 1345, R.OWN_SKIN)
    R.draw_arm(c, 370, 1250, 390, 1300, 410, 1345, R.OWN_SKIN)
    sp = spread_p(t)
    # customer: points at the bowl, then throws both arms out wide ("THIS big?!")
    pt = bowl_p(t) * (1 - sp) if t < S("howlong") + 0.3 else 0
    hx = lerp(748, 640, pt); hy = lerp(1345, 1270, pt)
    hx = lerp(hx, 470, sp); hy = lerp(hy, 1060 + 10 * math.sin(t * 9), sp)
    R.draw_arm(c, 720, 1250, lerp(735, 600, sp), lerp(1300, 1170, sp), hx, hy, R.CUST_SKIN, finger=pt > 0.5)
    if sp > 0:
        R.draw_arm(c, 860, 1250, lerp(860, 990, sp), lerp(1300, 1170, sp), lerp(860, 1120, sp), lerp(1345, 1050 - 10 * math.sin(t * 9), sp), R.CUST_SKIN)
        if sp > 0.6:   # motion lines
            c.set_source_rgba(1, 1, 1, 0.8); c.set_line_width(5)
            for dy in (-30, 0, 30):
                c.move_to(440, 1060 + dy); c.line_to(395, 1060 + dy); c.stroke()
    c.restore()

# ---------------- showroom: all the standard tanks side by side, to scale, on a 2-layer (dual) stand
PX = 9.5                # screen pixels per inch (same for every tank, so sizes compare)
DXF, DYF = 0.42, 0.32   # depth drawn as an up-right offset
SHELF1, SHELF2 = 790, 1067   # screen y of the top and bottom shelf surfaces
ST_X0, ST_X1, SH_T = 66, 1014, 18
OX, KX = 260, 820       # characters (world x)
EXPLAIN = tuple(GTAGS) + ("std", "glass15", "glass20", "glass35", "big", "custom")
# slot per tank: (shelf y, front-left x). Top layer 15/20/35, bottom layer 50/75.
SLOTS = [(SHELF1, 107), (SHELF1, 365), (SHELF1, 623), (SHELF2, 90), (SHELF2, 462)]

def tank_geom(i):
    gal, L, Wd, Ht, lit = TANKS[i]; yb, x0 = SLOTS[i]
    w, h = L * PX, Ht * PX
    return x0, x0 + w, yb - h, yb, Wd * PX * DXF, -Wd * PX * DYF

def appear(i, t): return ease((t - S(GTAGS[i])) / 0.35)

def focus(t):
    """Tanks being talked about right now."""
    for i, g in enumerate(GTAGS):
        nxt = S(GTAGS[i + 1]) if i < 4 else S("wow")
        if S(g) - 0.1 < t < nxt - 0.1: return [i]
    if S("std") - 0.1 < t < S("glass15") - 0.1: return [0, 1, 2, 3, 4]
    if S("glass15") - 0.1 < t < S("glass20") - 0.1: return [0]
    if S("glass20") - 0.1 < t < S("glass35") - 0.1: return [1]
    if S("glass35") - 0.1 < t < E("glass35") + 0.3: return [2, 3, 4]
    return []

def glass_state(t):
    """(thickness mm, braced) shown during the glass tips, else None."""
    if S("glass20") + 0.6 < t < S("glass35") - 0.1:
        return (6, (t - S("glass20")) < 0.6 * (E("glass20") - S("glass20")))
    for tag, a, b, f in (("glass15", 3, 6, 0.72), ("glass35", 6, 10, 0.62)):
        if S(tag) + 0.6 < t < E(tag) + 0.3:
            return (a, True) if t < S(tag) + f * (E(tag) - S(tag)) else (b, False)
    return None

def quad(c, pts):
    c.move_to(*pts[0]); [c.line_to(*p) for p in pts[1:]]; c.close_path()

def outlined(c, txt, x, y, fs, font, fill, a=1.0, lw=8):
    c.select_font_face(font); c.set_font_size(fs); te = c.text_extents(txt)
    c.move_to(x - te.width / 2 - te.x_bearing, y - te.height / 2 - te.y_bearing)
    c.text_path(txt); c.set_source_rgba(0, 0, 0, 0.85 * a); c.set_line_width(lw); c.stroke_preserve()
    c.set_source_rgba(*fill, a); c.fill()

def stand(c):
    wood, dark = (0.12, 0.12, 0.15), (0.07, 0.07, 0.09)
    for x in (ST_X0, 530, ST_X1 - 20):   # legs
        c.set_source_rgb(*dark); c.rectangle(x, SHELF1, 20, SHELF2 + SH_T + 40 - SHELF1); c.fill()
    for y in (SHELF1, SHELF2):
        c.set_source_rgb(*wood); rrect(c, ST_X0 - 10, y, ST_X1 - ST_X0 + 20, SH_T, 5); c.fill()
        c.set_source_rgba(1, 1, 1, 0.14); c.rectangle(ST_X0 - 10, y, ST_X1 - ST_X0 + 20, 4); c.fill()

COLS = [(1, 0.55, 0.1), (0.95, 0.85, 0.2), (0.9, 0.25, 0.3), (0.3, 0.8, 0.95), (0.6, 0.9, 0.4)]

def one_tank(c, t, i, k, foc, gs):
    x0, x1, yt, yb, dx, dy = tank_geom(i)
    c.save(); c.translate((x0 + x1) / 2, yb); c.scale(k, k); c.translate(-(x0 + x1) / 2, -yb)
    quad(c, [(x0 + dx, yt + dy), (x1 + dx, yt + dy), (x1 + dx, yb + dy), (x0 + dx, yb + dy)]); c.set_source_rgba(0.75, 0.92, 0.95, 0.18); c.fill()
    quad(c, [(x1, yt), (x1 + dx, yt + dy), (x1 + dx, yb + dy), (x1, yb)]); c.set_source_rgba(0.75, 0.92, 0.95, 0.22); c.fill()
    wf = ease((t - S(GTAGS[i]) - 0.2) / 0.8)
    wl = yb - (yb - yt) * 0.9 * max(0.15, wf)
    g = cairo.LinearGradient(0, wl, 0, yb); g.add_color_stop_rgba(0, *WATER, 0.65); g.add_color_stop_rgba(1, 0.12, 0.45, 0.75, 0.8)
    quad(c, [(x0, wl), (x1, wl), (x1 + dx, wl + dy), (x1 + dx, yb + dy), (x1, yb), (x0, yb)]); c.set_source(g); c.fill()
    quad(c, [(x0, wl), (x1, wl), (x1 + dx, wl + dy), (x0 + dx, wl + dy)]); c.set_source_rgba(0.7, 0.9, 1, 0.55); c.fill()
    c.set_source_rgb(0.75, 0.65, 0.45); c.rectangle(x0 + 3, yb - 10, x1 - x0 - 6, 8); c.fill()
    for j in range(2 + i):   # more fish in bigger tanks
        ph = j * 1.7 + i; sp = 0.3 + 0.07 * (j % 3)
        u = (math.sin(t * sp + ph) + 1) / 2; dirn = 1 if math.cos(t * sp + ph) > 0 else -1
        fx = lerp(x0 + 22, x1 - 22, u); fy = lerp(wl + 18, yb - 22, ((j * 0.37 + i * 0.2) % 1))
        V.small_fish(c, fx, fy + 4 * math.sin(t * 2 + ph), dirn, COLS[(i + j) % 5], t, ph, 10)
    lw, edge = 3, (0.2, 0.55, 0.6)
    if gs is not None and foc:
        lw = 2 + gs[0] * 1.1; edge = (0.15, 0.6, 0.35) if gs[0] >= 6 else (0.9, 0.6, 0.1)
    elif foc:
        lw, edge = 6, (1, 0.87, 0.15)
    c.set_source_rgba(0.75, 0.92, 0.95, 0.12); c.rectangle(x0, yt, x1 - x0, yb - yt); c.fill()
    c.set_source_rgb(*edge); c.set_line_width(lw); c.rectangle(x0, yt, x1 - x0, yb - yt); c.stroke()
    c.move_to(x0, yt); c.line_to(x0 + dx, yt + dy); c.line_to(x1 + dx, yt + dy); c.line_to(x1, yt); c.stroke()
    c.move_to(x1 + dx, yt + dy); c.line_to(x1 + dx, yb + dy); c.line_to(x1, yb); c.stroke()
    c.set_source_rgba(1, 1, 1, 0.3); c.set_line_width(5); c.move_to(x0 + 16, yt + 12); c.line_to(x0 + 40, yt + 50); c.stroke()
    if gs is not None and foc and gs[1]:   # top brace
        c.set_source_rgba(0.15, 0.6, 0.35, 0.9)
        quad(c, [(x0, yt), (x1, yt), (x1 + 10, yt - 8), (x0 + 10, yt - 8)]); c.fill()
        quad(c, [(x0 + dx - 10, yt + dy + 8), (x1 + dx - 10, yt + dy + 8), (x1 + dx, yt + dy), (x0 + dx, yt + dy)]); c.fill()
    if not NO_TEXT and k > 0.9:
        gal = TANKS[i][0]; cx_, cy_ = (x0 + x1) / 2, (yt + yb) / 2
        outlined(c, f"{gal} GAL", cx_, cy_ - (12 if (foc and gs) else 0), min(64, (yb - yt) * 0.5, (x1 - x0) * 0.3), "Anton", (1, 1, 1))
        if foc and gs is not None:
            outlined(c, f"{gs[0]}mm " + ("+ brace" if gs[1] else "rimless"), cx_, cy_ + 34, 28, "Archivo Black", (1, 0.87, 0.15), lw=6)
    c.restore()

def showroom(c, t):
    stand(c)
    foc = focus(t); gs = glass_state(t)
    for i in range(5):
        k = appear(i, t)
        if k > 0: one_tank(c, t, i, k, i in foc, gs)

def room_chars(c, t):
    r_o, r_c = 132, 128
    ox, om = R.walk_x(t, -220, OX, TSW, 1.4)
    kx, km = R.walk_x(t, -520, KX, TSW + 0.15, 1.8)
    base = 1105 + V.CHAR_DY
    oy = base - (abs(math.sin(t * 13)) * 12 if om else 4 * math.sin(t * 1.8))
    ky = base + 5 - (abs(math.sin(t * 13 + 1)) * 12 if km else 4 * math.sin(t * 1.6 + 1))
    if S("wow") - 0.1 < t < E("wow") + 0.2: ky -= 25 * abs(math.sin((t - S("wow")) * 9))   # jumps
    R.draw_fullbody(c, kx, ky, r_c, (0.85, 0.3, 0.35), t + 0.3, km)
    R.draw_fullbody(c, ox, oy, r_o, (0.95, 0.95, 0.92), t, om, apron=True)
    op = dict(t=t, look=0.45, brow=0.1, lid=0.15, pupil=1.0, twitch=0, smile=0.4, mouth=R.mouth_amt("own", t))
    if R.talking("cust", t): op["look"] = 0.7
    if S("g75") - 0.2 < t < E("g75") + 0.3: op.update(smile=0.9, brow=-0.3, pupil=1.25)
    if S("custom") - 0.2 < t < E("custom") + 0.3: op.update(smile=0.9, brow=-0.3, pupil=1.25, look=0.1)
    if t > S("buy"): op.update(smile=1.0, brow=-0.3, pupil=1.35, look=0.6)
    if om: op.update(look=0.7, mouth=0)
    op["lid"] = max(op["lid"], R.blink(t, 0.0)); op["raise"] = 0
    cp = dict(t=t, look=-0.4, look_y=-0.4, brow=-0.4, raise_=0.6, lid=0, pupil=1.15, mouth=R.mouth_amt("cust", t), smile=0.7)
    if S("g75") < t < E("wow") + 0.3: cp.update(look=-0.2, look_y=-0.5, raise_=1.3, pupil=1.45, smile=1.0, mouth=max(cp["mouth"], 0.3))
    if t > S("buy") - 0.2: cp.update(smile=1.0, raise_=1.0, pupil=1.3, look=-0.6, look_y=0)
    if km: cp.update(look=0.3, look_y=0)
    cp["lid"] = max(cp["lid"], R.blink(t, 0.7)); cp["raise"] = cp.pop("raise_")
    R.draw_head(c, kx, ky, r_c, R.CUST_SKIN, cp, "cust")
    R.draw_head(c, ox, oy, r_o, R.OWN_SKIN, op, "own")
    explaining = any(S(k) - 0.2 < t < E(k) + 0.3 for k in EXPLAIN)
    point = 1.0 if explaining else 0.0
    sy = oy + r_o + 75; sw = math.sin(t * 13) * 30 if om else 0
    R.draw_arm(c, ox - 40, sy, ox - 75 - sw, sy + 110, ox - 70 - sw * 1.5, sy + 220, R.OWN_SKIN)
    hx = lerp(ox + 70 + sw, ox + 175, point); hy = lerp(sy + 220, sy - 90 + 8 * math.sin(t * 4), point)
    R.draw_arm(c, ox + 40, sy, lerp(ox + 75, ox + 150, point), lerp(sy + 110, sy + 30, point), hx, hy, R.OWN_SKIN, finger=point > 0.5)
    csy = ky + r_c + 75
    if t > S("buy") - 0.1 or (S("wow") - 0.1 < t < E("wow") + 0.2):   # cheers with both arms up
        bob = 15 * math.sin(t * 9)
        R.draw_arm(c, kx - 40, csy, kx - 110, csy - 60, kx - 120, csy - 170 + bob, R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 110, csy - 60, kx + 120, csy - 170 - bob, R.CUST_SKIN)
    else:
        R.draw_arm(c, kx - 40, csy, kx - 70, csy + 110, kx - 70, csy + 220, R.CUST_SKIN)
        R.draw_arm(c, kx + 40, csy, kx + 70, csy + 110, kx + 70, csy + 220, R.CUST_SKIN)

def location_tag(c, t):
    if NO_TEXT: return
    a0, a1 = TSW + 0.4, S("g15") - 0.1
    if not (a0 < t < a1): return
    k = ease((t - a0) / 0.2) * (1 - ease((t - a1 + 0.2) / 0.2))
    c.save(); c.translate(540, 400); c.scale(k, k)
    c.select_font_face("Anton"); c.set_font_size(80); txt = "THE SHOWROOM"
    te = c.text_extents(txt); bw = te.width + 80
    rrect(c, -bw / 2, -65, bw, 130, 65); c.set_source_rgb(*GREEN); c.fill_preserve()
    c.set_source_rgb(1, 1, 1); c.set_line_width(6); c.stroke()
    c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.show_text(txt)
    c.restore()

CAM2 = (1.2, 540, V.ROOM_CY)

def card_rows(c, t, a, b, header, rows, icon="!", col=GREEN, y=320):
    """Like V.card, but with fixed rows (inches on one line, cm on the next)."""
    if NO_TEXT: return
    k = V.slide(t, a, b)
    if k <= 0.001: return
    c.save(); c.translate(540 + 1100 * (1 - ease((t - a) / 0.25)) - 1100 * ease((t - b) / 0.25), 0)
    c.select_font_face("Archivo Black"); fs = 54; c.set_font_size(fs)
    while max(c.text_extents(r).width for r in rows) > 740:
        fs -= 2; c.set_font_size(fs)
    bw = 960; bx = -bw / 2; bh = 120 + 70 * len(rows)
    rrect(c, bx, y, bw, bh, 30); c.set_source_rgba(1, 1, 1, 0.97); c.fill_preserve()
    c.set_source_rgb(*col); c.set_line_width(9); c.stroke()
    c.arc(bx + 95, y + bh / 2, 62, 0, 6.28); c.set_source_rgb(*col); c.fill()
    c.select_font_face("Anton"); c.set_font_size(84); te2 = c.text_extents(icon)
    c.move_to(bx + 95 - te2.width / 2 - te2.x_bearing, y + bh / 2 - te2.height / 2 - te2.y_bearing)
    c.set_source_rgb(1, 1, 1); c.show_text(icon)
    c.select_font_face("Anton"); c.set_font_size(40)
    c.move_to(bx + 185, y + 62); c.set_source_rgb(*col); c.show_text(header)
    c.select_font_face("Archivo Black"); c.set_font_size(fs)
    for i, r in enumerate(rows):
        c.set_source_rgb(0.08, 0.08, 0.1) if i == 0 else c.set_source_rgb(0.35, 0.35, 0.4)
        c.move_to(bx + 185, y + 135 + i * 70); c.show_text(r)
    c.restore()

def main():
    R.load_logo(ASSETS + "/logo.png")
    bg1 = V.bg_from_photo(ASSETS + "/shop_cartoon.png")
    room = V.static_room()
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
            s, cx, cy = CAM2
            c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
            c.set_source_surface(room, 0, 0); c.paint()
            c.restore()
            showroom(c, t)
            c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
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
                for i, g in enumerate(GTAGS):
                    gal, Ls, Ws, Hs, lit = TANKS[i]
                    cm = " x ".join(str(round(v * 2.54)) for v in (Ls, Ws, Hs))
                    card_rows(c, t, S(g) + 0.2, (S(GTAGS[i + 1]) if i < 4 else S("std")) - 0.05, f"{gal} GALLONS = ABOUT {lit} LITERS", [f"{Ls} x {Ws} x {Hs} inches", f"{cm} cm"], str(i + 1))
                V.card(c, t, S("glass15") + 0.2, S("glass20") - 0.05, "MINIMUM GLASS: 15 GAL", "3mm braced or 6mm rimless", "!", RED)
                V.card(c, t, S("glass20") - 0.05, S("glass35") - 0.05, "MINIMUM GLASS: 20 GAL", "6mm braced or rimless", "!", RED)
                V.card(c, t, S("std") - 0.05, S("glass15") - 0.05, "OUR STANDARD SIZES", "Some sizes may vary", "i")
                V.card(c, t, S("glass35") - 0.05, S("big") - 0.05, "MINIMUM GLASS: 35-75 GAL", "6mm braced or 10mm rimless", "!", RED)
                V.card(c, t, S("big") - 0.05, S("custom") - 0.05, "BIGGER TANKS TOO", "120, 150, even 280 gal: 10-12mm glass", "+")
                V.card(c, t, S("custom") - 0.1, E("buy") + 0.3, "WE BUILD ANY SIZE", "Tell us your size, we do the rest", "+")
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
