"""Why a custom tank takes days (curing). Based on render_glass.py: the customer fills a fresh tank at the counter
before the silicone has cured and it leaks everywhere -> fish room with the build times -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_cure.py OUT.mp4 [frames,csv]"""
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
R.CAPTION_Y = lambda t: 1600 if t < R.SYNC['t_swap'] else 1330   # counter scene: keep the tank clear
V.drain_amt = lambda t: 0.0
R.TITLE = R.SYNC.get("title", R.TITLE)
S, E = V.S, V.E
DUR = R.SYNC["dur"]; TSW = R.SYNC["t_swap"]
R.T_SWAP = TSW; V.T_SWAP = TSW
GREEN = V.GREEN

# ---------------- shop scene
TANK = (420, 1150, 240, 180)  # small 2ft tank on the counter (x, y, w, h)

# 48x18x20 tank on the counter: front face x0..x1, bottom y, height h, depth offset (dx, dy)
TX0, TX1, TBOT, TH, DX, DY = 372, 712, 1350, 142, 34, -26

def B0(): return E("forever") - 2.8       # (kept for the expressions below) B0 + 2.8 = filling starts
def F0(): return E("forever") + 0.1       # customer starts filling the fresh tank
def TB(): return S("shock") - 0.35        # the seams start leaking
def panel_p(t, k): return 1.0             # the tank is already built, the silicone is still curing
def sil_p(t): return 1.0
def water_p(t): return keyed(t, [(F0(), 0), (TB() + 0.3, 0.85), (S("follow"), 0.3)])
def bulge(t): return 0.0
def crack_p(t): return 0.0
def leak_p(t): return keyed(t, [(TB(), 0), (TB() + 0.5, 1), (S("follow") - 0.3, 0.7)])

_CR = random.Random(5)
def _mk_crack(x, y, ang, n, depth):
    segs = []; pts = [(x, y)]
    for i in range(n):
        ang += _CR.uniform(-0.6, 0.6); L = _CR.uniform(14, 26)
        x += L * math.cos(ang); y += L * math.sin(ang); pts.append((x, y))
        if depth < 2 and _CR.random() < 0.3:
            segs += _mk_crack(x, y, ang + _CR.choice([-1, 1]) * 0.9, n // 2, depth + 1)
    return [pts] + segs
CRACKS = []
for i in range(7):
    CRACKS += _mk_crack(542, 1275, i * 0.9 + 0.3, 7, 0)
SHARDS = [dict(vx=_CR.uniform(-900, 900), vy=_CR.uniform(-1100, -200), r=_CR.uniform(10, 26), rot=_CR.uniform(-12, 12),
               x=_CR.uniform(TX0, TX1), y=_CR.uniform(TBOT - TH, TBOT)) for _ in range(34)]
DROPS = [dict(vx=_CR.uniform(-1000, 1000), vy=_CR.uniform(-1300, -300), r=_CR.uniform(6, 16)) for _ in range(70)]
WATER = (0.35, 0.72, 0.95)

def quad(c, pts):
    c.move_to(*pts[0]);  [c.line_to(*p) for p in pts[1:]]; c.close_path()

def glass_panel(c, pts, p, lift=0):
    if p <= 0: return
    c.save(); c.translate(0, -(1 - p) * 320)
    quad(c, pts); c.set_source_rgba(0.75, 0.92, 0.95, 0.28 * p); c.fill_preserve()
    c.set_source_rgba(0.2, 0.45, 0.5, 0.9 * p); c.set_line_width(4); c.stroke()
    c.restore()

def small_tank(c, t):
    """Build montage + burst for the 3mm tank."""
    tb = TB()
    x0, x1, yb, h = TX0, TX1, TBOT, TH; yt = yb - h
    bf = bulge(t); jit = (3 * bf * math.sin(t * 61)) if bf > 0.5 else 0
    c.save(); c.translate(jit, 0)
    # floor, back, left, right (then water, then front)
    glass_panel(c, [(x0, yb), (x1, yb), (x1 + DX, yb + DY), (x0 + DX, yb + DY)], panel_p(t, 0))
    glass_panel(c, [(x0 + DX, yt + DY), (x1 + DX, yt + DY), (x1 + DX, yb + DY), (x0 + DX, yb + DY)], panel_p(t, 1))
    glass_panel(c, [(x0, yt), (x0 + DX, yt + DY), (x0 + DX, yb + DY), (x0, yb)], panel_p(t, 2))
    glass_panel(c, [(x1, yt), (x1 + DX, yt + DY), (x1 + DX, yb + DY), (x1, yb)], panel_p(t, 3))
    w = water_p(t)
    bx = 42 * bf   # outward bow of the front panel at mid-height
    def front_path(top):
        c.move_to(x0, top); c.line_to(x1, top)
        c.curve_to(x1 + bx, top + (yb - top) * 0.33, x1 + bx, top + (yb - top) * 0.75, x1, yb)
        c.line_to(x0, yb)
        c.curve_to(x0 - bx, top + (yb - top) * 0.75, x0 - bx, top + (yb - top) * 0.33, x0, top)
        c.close_path()
    if w > 0:
        wl = yb - h * 0.9 * w
        front_path(wl)
        g = cairo.LinearGradient(0, wl, 0, yb); g.add_color_stop_rgba(0, *WATER, 0.6); g.add_color_stop_rgba(1, 0.15, 0.5, 0.8, 0.75)
        c.set_source(g); c.fill()
        quad(c, [(x0, wl), (x1, wl), (x1 + DX, wl + DY), (x0 + DX, wl + DY)]); c.set_source_rgba(0.7, 0.9, 1, 0.6); c.fill()
        # hose pouring in while filling
        if F0() < t < TB() + 0.6:
            c.set_source_rgba(*WATER, 0.85); c.set_line_width(14)
            c.move_to(600, yt - 260); c.curve_to(600, yt - 120, 590, yt - 60, 590, wl); c.stroke()
            c.set_source_rgb(0.15, 0.55, 0.25); c.set_line_width(18); c.move_to(640, yt - 420); c.line_to(600, yt - 250); c.stroke()
    pf = panel_p(t, 4)
    if pf > 0:
        c.save(); c.translate(0, -(1 - pf) * 320)
        front_path(yt); c.set_source_rgba(0.75, 0.92, 0.95, 0.22 * pf); c.fill_preserve()
        c.set_source_rgba(0.2, 0.45, 0.5, pf); c.set_line_width(4); c.stroke()
        # glare
        c.set_source_rgba(1, 1, 1, 0.35 * pf); c.set_line_width(6)
        c.move_to(x0 + 30, yt + 20); c.line_to(x0 + 70, yt + 20 + 60); c.stroke()
        # "3mm" sticker
        c.set_source_rgba(1, 0.85, 0.2, pf); rrect(c, x0 + 14, yb - 46, 120, 34, 8); c.fill()
        c.set_source_rgb(*INK); c.select_font_face("Sans", 0, 1); c.set_font_size(22)
        c.move_to(x0 + 22, yb - 21); c.show_text("CURING...")
        c.restore()
        c.move_to(x0, yt); c.line_to(x0 + DX, yt + DY); c.line_to(x1 + DX, yt + DY); c.line_to(x1, yt)
        c.set_source_rgba(0.2, 0.45, 0.5, pf); c.set_line_width(3); c.stroke()
    # silicone bead (front vertical edges + bottom)
    sp = sil_p(t)
    if sp > 0:
        path = [(x0, yt), (x0, yb), (x1, yb), (x1, yt)]
        segl = [abs(path[i + 1][0] - path[i][0]) + abs(path[i + 1][1] - path[i][1]) for i in range(3)]
        tot = sum(segl); rem = sp * tot
        c.set_source_rgb(0.95, 0.95, 0.95); c.set_line_width(7); c.set_line_cap(cairo.LINE_CAP_ROUND)
        c.move_to(*path[0]); tip = path[0]
        for i in range(3):
            if rem <= 0: break
            f = min(1, rem / segl[i]); tip = (lerp(path[i][0], path[i + 1][0], f), lerp(path[i][1], path[i + 1][1], f))
            c.line_to(*tip); rem -= segl[i]
        c.stroke()
        small_tank.tip = tip
    # cracks
    cp = crack_p(t)
    if cp > 0:
        c.save(); c.rectangle(x0 - bx, yt, x1 - x0 + 2 * bx, h); c.clip()
        c.set_source_rgba(1, 1, 1, 0.95); c.set_line_width(3)
        for pts in CRACKS:
            n = max(1, int(len(pts) * cp))
            c.move_to(*pts[0]); [c.line_to(*q) for q in pts[1:n + 1]]; c.stroke()
        c.restore()
    # "!" strain marks
    if bf > 0.45:
        c.set_source_rgba(0.9, 0.2, 0.2, min(1, (bf - 0.45) * 3)); c.set_line_width(6)
        for sx in (-1, 1):
            xx = (x0 - bx - 30) if sx < 0 else (x1 + bx + 30)
            for k in range(3):
                c.move_to(xx, yt + 30 + k * 35); c.line_to(xx + sx * 22, yt + 22 + k * 35); c.stroke()
    c.restore()
    leaks(c, t)
small_tank.tip = (TX0, TBOT - TH)

def leaks(c, t):
    """Water spraying out of the uncured seams + a puddle spreading over the counter."""
    k = leak_p(t)
    if k <= 0: return
    d = t - TB(); g = 1600
    c.set_source_rgba(*WATER, 0.9)
    for (sx, sy, vx) in ((TX0, TBOT - 10, -320), (TX1, TBOT - 10, 320), (TX0, TBOT - 70, -260), (TX1, TBOT - 60, 280), (TX1 + DX, TBOT + DY - 20, 300)):
        c.set_line_width(11 * k); c.set_line_cap(cairo.LINE_CAP_ROUND); c.move_to(sx, sy)
        for j in range(1, 13):   # the jet itself
            tt_ = j * 0.045; x = sx + vx * k * tt_; y = sy - 160 * k * tt_ + 0.5 * g * tt_ * tt_
            if y > 1345: break
            c.line_to(x + 3 * math.sin(t * 40 + j), y)
        c.set_source_rgba(*WATER, 0.85); c.stroke()
        for i in range(8):
            ph = (d * 2.2 + i / 8) % 1; tt_ = ph * 0.6
            x = sx + vx * k * tt_ * 1.1; y = sy - 160 * k * tt_ + 0.5 * g * tt_ * tt_
            if y < 1345: c.arc(x, y, 11, 0, 6.28); c.set_source_rgba(0.55, 0.85, 1, 0.95); c.fill()
    pw = min(1, d / 1.5) * k
    c.set_source_rgba(*WATER, 0.55)
    c.save(); c.translate((TX0 + TX1) / 2, 1338); c.scale(1, 0.12); c.arc(0, 0, 200 + 330 * pw, 0, 6.28); c.restore(); c.fill()
    if d > 0.6:
        c.set_source_rgba(*WATER, 0.8)
        for i in range(9):
            x = TX0 - 120 + i * 70; ph = (d * 1.4 + i * 0.37) % 1
            c.arc(x, 1390 + ph * 300, 6, 0, 6.28); c.fill()

def burst(c, d):
    g = 2600
    # water wave over the counter
    if d < 2.5:
        k = ease(min(1, d / 0.35)); a = max(0, 1 - d / 2.5)
        c.set_source_rgba(*WATER, 0.5 * a)
        c.save(); c.translate(542, TBOT - 40); c.scale(1, 0.5); c.arc(0, 0, 120 + 380 * k, 0, 6.28); c.restore(); c.fill()
        c.set_source_rgba(*WATER, 0.6 * a); c.rectangle(TX0 - 220 * k, 1330, (TX1 - TX0) + 440 * k, 55 + 600 * min(1, d / 1.2)); c.fill()
    for dr in DROPS:
        x = 542 + dr["vx"] * d; y = TBOT - 70 + dr["vy"] * d + 0.5 * g * d * d
        if y < H + 50 and d < 1.8:
            c.set_source_rgba(*WATER, 0.9); c.arc(x, y, dr["r"], 0, 6.28); c.fill()
    for sh in SHARDS:
        x = sh["x"] + sh["vx"] * d * 0.8; y = sh["y"] + sh["vy"] * d * 0.8 + 0.5 * g * d * d
        if y > 1340 + 20 * (sh["r"] % 3): y = 1340 + 20 * (sh["r"] % 3)   # shards land on the counter
        c.save(); c.translate(x, y); c.rotate(sh["rot"] * min(d, 0.6))
        quad(c, [(-sh["r"], -sh["r"] * 0.4), (sh["r"] * 0.8, -sh["r"] * 0.7), (sh["r"] * 0.3, sh["r"] * 0.9)])
        c.set_source_rgba(0.8, 0.95, 1, 0.8); c.fill_preserve(); c.set_source_rgba(0.2, 0.45, 0.5, 0.9); c.set_line_width(2.5); c.stroke()
        c.restore()
    # leftover dripping counter edge
    if d > 0.6:
        c.set_source_rgba(*WATER, 0.8)
        for i in range(9):
            x = TX0 - 150 + i * 75; ph = (d * 1.4 + i * 0.37) % 1
            c.arc(x, 1390 + ph * 300, 7, 0, 6.28); c.fill()

def wet(c, t, x, y, size):
    """Dripping water on a soaked character's head."""
    d = t - TB()
    if d < 0.25 or t > S("follow") + 0.5: return
    c.set_source_rgba(*WATER, 0.85)
    for i in range(5):
        ph = (d * 1.2 + i * 0.23) % 1
        dx = (i - 2) * size * 0.35
        c.arc(x + dx, y + size * 0.2 + ph * size * 1.4, 7, 0, 6.28); c.fill()
    c.save(); c.translate(x, y - size * 0.95); c.scale(1, 0.3); c.arc(0, 0, size * 0.7, math.pi, 2 * math.pi); c.restore()
    c.set_source_rgba(*WATER, 0.55); c.fill()

def silicone_gun(c, hx, hy):
    c.save(); c.translate(hx, hy); c.rotate(-0.5)
    c.set_source_rgb(0.85, 0.2, 0.2); rrect(c, -10, -16, 70, 28, 6); c.fill()
    c.set_source_rgb(0.95, 0.95, 0.95); c.move_to(-10, -6); c.line_to(-38, -2); c.line_to(-10, 6); c.close_path(); c.fill()
    c.set_source_rgb(*INK); c.set_line_width(4); rrect(c, -10, -16, 70, 28, 6); c.stroke()
    c.move_to(20, 12); c.line_to(26, 40); c.stroke()
    c.restore()

def own1(t):
    p = dict(t=t, look=0.6, brow=0.0, lid=0.0, pupil=1.0, twitch=0, smile=0.3, mouth=R.mouth_amt("own", t))
    if S("howlong") - 0.3 < t < E("forever"):
        p.update(smile=0.6, brow=-0.2)
    if E("forever") - 0.4 < t < S("grow") - 0.1:
        p.update(twitch=1.0, brow=0.75, lid=0.55, smile=-0.5)
    if S("grow") - 0.2 < t < E("grow") + 0.2:
        p.update(look=0.0, brow=0.9, lid=0.0, pupil=0.6, smile=-0.4, mouth=min(1, p["mouth"] * 1.4))
    if E("grow") + 0.2 < t < TB():
        p.update(look=0.5, look_y=0.6, brow=0.2, lid=0.2, smile=0.25)      # busy building
    if t > TB():
        p.update(look=0.3, look_y=0.0, brow=0.2, lid=0.6, smile=-0.2, pupil=0.9)   # soaked, deadpan "told you"
    if not (S("grow") < t < E("grow")): p["lid"] = max(p["lid"], R.blink(t, 0.0))
    p["raise"] = 0
    return p

def cust1(t):
    p = dict(t=t, look=-0.6, brow=-0.4, raise_=0.6, lid=0, pupil=1.2, mouth=R.mouth_amt("cust", t), smile=0.9)
    if S("forever") - 0.1 < t < S("grow"):
        p.update(smile=1.0, raise_=0.9)
    if S("grow") < t < B0() + 3.8:
        p.update(look=-0.5, look_y=0.5, smile=0.4, pupil=1.1)
    if B0() + 3.8 < t < TB():
        p.update(look=-0.6, look_y=0.6, raise_=1.3, brow=0.0, pupil=0.75, smile=-0.6, mouth=max(p["mouth"], 0.15))
    if TB() < t < S("follow"):
        p.update(look=0.0, look_y=0.1, raise_=1.4, pupil=0.6, smile=-0.7, mouth=max(p["mouth"], 0.5 if t < S("wontfit") else 0.2))
    p["lid"] = max(p["lid"], R.blink(t, 0.7)); p["raise"] = p.pop("raise_")
    return p

def camera1(t):
    z = keyed(t, [(S("grow") - 0.2, 0), (S("grow"), 1), (E("grow") + 0.1, 1), (E("grow") + 0.4, 0)])
    zt = keyed(t, [(E("grow") + 0.1, 0), (E("grow") + 0.5, 1), (TB() + 0.6, 1), (S("wontfit") + 0.3, 0.35), (S("wontfit") + 0.8, 0)])
    s = 1.2; cx, cy = 540, 1010
    if zt > 0:
        s = lerp(1.2, 1.5, zt); cy = lerp(1010, 1150, zt)
    if z > 0:
        s = lerp(1.2, 2.4, z); cx = lerp(540, 300, z); cy = lerp(1010, 1000, z)
    for a, dur, amp in ((S("grow"), 0.5, 12), (TB(), 0.7, 14)):
        if a < t < a + dur:
            k = (a + dur - t) / dur * amp; cx += k * math.sin(t * 97); cy += k * math.cos(t * 83)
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
    small_tank(c, t)
    # owner arms on the counter, customer's hand presenting the tank
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    R.draw_arm(c, 230, 1250, 200, 1300, 170, 1345, R.OWN_SKIN)
    # right hand: places panels, then runs the silicone gun, then back to the counter
    hx, hy = 395, 1345
    R.draw_arm(c, 370, 1250, (370 + hx) / 2 - 10, max(hy, 1280) + 10, hx, hy, R.OWN_SKIN)
    if F0() - 0.3 < t < TB() + 0.6:   # customer holding the hose over the tank
        R.draw_arm(c, 720, 1250, 700, 1080, 632, 990 + 4 * math.sin(t * 6), R.CUST_SKIN)
    else:
        R.draw_arm(c, 720, 1250, 735, 1300, 748, 1345 + 4 * math.sin(t * 2), R.CUST_SKIN)
    wet(c, t, 300, 1000 + ob, 160); wet(c, t, 790, 1010 + cb, 155)
    c.restore()

# ---------------- fish room
OX, KX = 330, 770
EXPLAIN = ("adult", "height", "rule", "custom")

def room_chars(c, t):
    r_o, r_c = 150, 145
    ox, om = R.walk_x(t, -220, OX, TSW, 1.4)
    kx, km = R.walk_x(t, -520, KX, TSW + 0.15, 1.6)
    oy = 930 + V.CHAR_DY - (abs(math.sin(t * 13)) * 12 if om else 4 * math.sin(t * 1.8))
    nod = 10 * max(0.0, math.sin(t * 5)) if (R.talking("own", t) and S("height") < t < E("custom")) else 0
    ky = 935 + V.CHAR_DY - (abs(math.sin(t * 13 + 1)) * 12 if km else 4 * math.sin(t * 1.6 + 1)) + nod
    R.draw_fullbody(c, kx, ky, r_c, (0.85, 0.3, 0.35), t + 0.3, km)
    R.draw_fullbody(c, ox, oy, r_o, (0.95, 0.95, 0.92), t, om, apron=True)
    op = dict(t=t, look=0.45, brow=0.1, lid=0.15, pupil=1.0, twitch=0, smile=0.35, mouth=R.mouth_amt("own", t))
    if R.talking("cust", t): op["look"] = 0.7
    if S("custom") - 0.2 < t < E("custom") + 0.3: op.update(smile=0.9, brow=-0.3, pupil=1.25, look=0.1)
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

def measure_overlay(c, t):
    return
    a = S("adult") + 1.2
    if not (a < t < E("adult") + 0.4): return
    k = ease((t - a) / 0.5)
    x0, x1, y = max(V.BIG[0] + 10, 110), min(V.BIG[0] + V.BIG[2] - 10, 970), V.BIG[1] + (70 if V.TANK_PHOTO else 150)
    xm = lerp((x0 + x1) / 2, x1, k); xl = lerp((x0 + x1) / 2, x0, k)
    c.set_source_rgb(1, 0.87, 0.15); c.set_line_width(8)
    c.move_to(xl, y); c.line_to(xm, y); c.stroke()
    for xx, d in ((xl, 1), (xm, -1)):
        c.move_to(xx, y); c.line_to(xx + 26 * d, y - 18); c.line_to(xx + 26 * d, y + 18); c.close_path(); c.fill()
    c.select_font_face("Anton"); c.set_font_size(96 * k + 1); txt = "6 FT"
    te = c.text_extents(txt); c.move_to(540 - te.width / 2 - te.x_bearing, y - 30)
    c.text_path(txt); c.set_source_rgb(0, 0, 0); c.set_line_width(14); c.stroke_preserve()
    c.set_source_rgb(1, 0.87, 0.15); c.fill()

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
        if t < TSW:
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
            V.card(c, t, S("howlong") + 0.3, S("grow") - 0.2, "CUSTOM TANKS", "About 3-5 days", "?")
            V.card(c, t, TB() + 0.6, E("wontfit") + 0.2, "SILICONE STILL CURING", "It needs time to fully set", "!", (0.8, 0.2, 0.2))
            if t >= TSW and t < S("outro") - 0.7:
                location_tag(c, t)
                V.card(c, t, S("adult") + 0.3, S("height") - 0.1, "MOST CUSTOM TANKS", "About 3-5 days", "1")
                V.card(c, t, S("height") - 0.1, S("rule") - 0.1, "10MM AND THICKER GLASS", "About 10-15 days", "2")
                V.card(c, t, S("rule") - 0.1, E("space") + 0.3, "WHY LONGER?", "Glass pre-ordered + extra curing", "3")
                V.card(c, t, S("custom") - 0.1, E("buy") + 0.3, "WORTH THE WAIT", "Strong and leak-free", "+")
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
