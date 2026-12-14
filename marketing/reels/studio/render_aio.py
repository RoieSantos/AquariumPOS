"""AIO tanks up close (helpers from render_filters1.py): hidden filter reveal, side filter with media/heater/pump + flow, back filter, top-view diagram, good-to-know tags. One showroom scene (helpers from render_sump.py):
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

# ---------------- AIO views
def reveal(t): return ease((t - E("howlong") + 0.6) / 0.7)

def draw_side(c, t, active):
    stand(c)
    draw_aio(c, t, active or t > S("a3"))
    r = reveal(t)
    if r < 1:   # before the reveal the chamber section is hidden behind a black panel - "where's the filter?"
        c.set_source_rgba(0.05, 0.05, 0.07, 1 - r); c.rectangle(CH, TT + 2, X1 - CH, TB - TT - 4); c.fill()
    if 0 < r < 1:
        c.set_source_rgba(1, 0.87, 0.15, 0.8 * math.sin(r * math.pi)); c.set_line_width(10); c.rectangle(CH, TT, X1 - CH, TB - TT); c.stroke()

BK = TT + 18   # back filter: the chamber wall runs across the back

def draw_back(c, t, active):
    stand(c); tank_body(c)
    # rear chamber wall (seen through the front glass), with media behind it
    wy0, wy1 = TT + 8, TB - 16
    for i, k in enumerate(("sponge", "bio", "carbon", "bio", "sponge", "bio")):
        media(c, X0 + 60 + i * 120, wy0 + 60, 90, 120, k)
    c.set_source_rgba(0.05, 0.08, 0.12, 0.55); c.rectangle(X0 + 4, wy0, X1 - X0 - 8, wy1 - wy0); c.fill()
    c.set_source_rgb(0.85, 0.15, 0.15); rrect(c, X1 - 120, wy0 + 50, 14, 140, 6); c.fill()                  # heater
    c.set_source_rgb(0.15, 0.15, 0.18); rrect(c, X1 - 90, wy1 - 50, 44, 38, 6); c.fill()                     # pump
    c.set_source_rgb(0.3, 0.3, 0.35)
    for i in range(18): c.rectangle(X0 + 40 + i * 38, wy0 + 6, 20, 26); c.fill()                             # intake slots
    c.set_source_rgb(0.85, 0.87, 0.9); rrect(c, X0 + 30, wy0 + 40, 40, 22, 6); c.fill()                      # return nozzle
    # the display area in front, now a bit shallower
    fish_school(c, t, X0, X1, TT + 60, TB - 20, 7, 3)
    if active:
        for i in range(10):
            u = (t * 0.6 + i / 10) % 1
            c.arc(X0 + 60 + i * 70, lerp(wy0 - 10, wy0 + 30, u), 6, 0, 6.28); c.set_source_rgba(0.2, 0.6, 1, 0.9); c.fill()
        flow_dots(c, t, [(X1 - 70, wy1 - 50), (X1 - 70, wy0 + 50), (X0 + 70, wy0 + 50)], 0.4, 8)
        for i in range(6):
            u = (t * 1.6 + i / 6) % 1
            c.arc(X0 + 30 - u * 10 + u * 160, wy0 + 52 + 10 * math.sin(i), 6, 0, 6.28); c.set_source_rgba(0.3, 0.65, 1, 0.9); c.fill()
    tank_glass(c)

def top_view(c, t):
    """Small top-down diagram: where the chambers sit (side vs back)."""
    if NO_TEXT: return
    k = ease((t - S("side") + 0.1) / 0.3) * (1 - ease((t - S("space")) / 0.3))
    if k <= 0: return
    back = t > S("back") - 0.2
    x0, y0, w, h = 380, 560, 320, 110
    c.save(); c.translate(540, y0 + h / 2); c.scale(k, k); c.translate(-540, -(y0 + h / 2))
    rrect(c, x0 - 14, y0 - 40, w + 28, h + 54, 14); c.set_source_rgba(1, 1, 1, 0.95); c.fill()
    c.select_font_face("Anton"); c.set_font_size(26); c.set_source_rgb(0.3, 0.3, 0.35)
    c.move_to(x0, y0 - 12); c.show_text("TOP VIEW")
    c.set_source_rgba(*WATER, 0.7); c.rectangle(x0, y0, w, h); c.fill()
    c.set_source_rgb(0.12, 0.2, 0.3)
    if back: c.rectangle(x0, y0, w, 34); c.fill()
    else: c.rectangle(x0 + w - 70, y0, 70, h); c.fill()
    c.set_source_rgb(0.2, 0.55, 0.6); c.set_line_width(4); c.rectangle(x0, y0, w, h); c.stroke()
    c.select_font_face("Anton"); c.set_font_size(22); c.set_source_rgb(1, 1, 1)
    if back: c.move_to(x0 + w / 2 - 50, y0 + 25); c.show_text("FILTER")
    else: c.move_to(x0 + w - 62, y0 + h / 2 + 8); c.show_text("FILTER")
    c.set_source_rgb(0.3, 0.3, 0.35); c.set_font_size(20); c.move_to(x0 + 6, y0 + h - 8); c.show_text("FRONT")
    c.restore()

SECTIONS = [(draw_side, "q1"), (draw_back, "back")]

def stage(c, t):
    starts = [0] + [S(tg) - 0.4 for _, tg in SECTIONS[1:]]
    for i, (fn, tg) in enumerate(SECTIONS):
        start = starts[i]; end = starts[i + 1] if i + 1 < len(starts) else 1e9
        k_in = ease((t - start) / 0.5) if i else 1
        k_out = ease((t - end) / 0.5)
        if k_in <= 0 or k_out >= 1: continue
        c.save(); c.translate((1 - k_in) * 1100 - k_out * 1100, 0)
        fn(c, t, (t > S("a3") - 0.2) if i == 0 else True)
        c.restore()
    top_view(c, t)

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
    tag(c, t, at("a2", 0.35), at("a3", 0.6), 400, TT + 90, "FILTER MEDIA")
    tag(c, t, at("a2", 0.6), at("a3", 0.6), 400, TT + 170, "HEATER", (0.8, 0.2, 0.2))
    tag(c, t, at("a2", 0.85), at("a3", 0.6), 400, TT + 250, "RETURN PUMP", (0.1, 0.45, 0.85))
    tag(c, t, at("a3", 0.7), S("side") - 0.2, 400, TT + 130, "NO SUMP NEEDED")
    tag(c, t, at("same", 0.1), S("space"), 540, TT + 150, "SAME PRICE", (0.1, 0.45, 0.85))
    tag(c, t, at("note", 0.15), S("gear"), 540, TT + 120, "SMALLER SWIM AREA", (0.8, 0.2, 0.2))
    tag(c, t, at("note", 0.75), S("gear"), 540, TT + 210, "6MM GLASS OR THICKER")
    tag(c, t, at("gear", 0.15), S("custom"), 540, TT + 150, "PUMP + HEATER + MEDIA: NOT INCLUDED", (0.8, 0.2, 0.2))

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
    if S("forever") - 0.1 < t < E("forever") + 0.2: ky -= 14 * abs(math.sin(t * 8))
    if S("buy") - 0.1 < t < E("buy") + 0.3: ky -= 25 * abs(math.sin((t - S("buy")) * 9))
    R.draw_fullbody(c, kx, ky, r_c, (0.85, 0.3, 0.35), t + 0.3, km)
    if ox > -150: R.draw_fullbody(c, ox, oy, r_o, (0.95, 0.95, 0.92), t, om, apron=True)
    op = dict(t=t, look=0.45, brow=0.1, lid=0.15, pupil=1.0, twitch=0, smile=0.45, mouth=R.mouth_amt("own", t))
    if R.talking("cust", t): op["look"] = 0.7
    if S("a1") - 0.1 < t < E("a1") + 0.3: op.update(smile=0.9, brow=-0.3, pupil=1.25)
    if om: op.update(look=0.7, mouth=0)
    op["lid"] = max(op["lid"], R.blink(t, 0.0)); op["raise"] = 0
    cp = dict(t=t, look=-0.4, look_y=-0.4, brow=-0.4, raise_=0.6, lid=0, pupil=1.15, mouth=R.mouth_amt("cust", t), smile=0.6)
    if t < S("howlong"): cp.update(look=-0.2, look_y=-0.5, brow=0.6, raise_=1.2, pupil=0.8, smile=-0.4)
    if S("forever") - 0.1 < t < E("forever") + 0.3: cp.update(raise_=1.5, pupil=1.5, smile=0.3, mouth=max(cp["mouth"], 0.5))
    if S("buy") - 0.1 < t: cp.update(smile=1.0, raise_=1.1, pupil=1.35)
    if km: cp.update(look=0.3, look_y=0)
    cp["lid"] = max(cp["lid"], R.blink(t, 0.7)); cp["raise"] = cp.pop("raise_")
    R.draw_head(c, kx, ky, r_c, R.CUST_SKIN, cp, "cust")
    if ox > -150: R.draw_head(c, ox, oy, r_o, R.OWN_SKIN, op, "own")
    sy = oy + r_o + 75; sw = math.sin(t * 13) * 30 if om else 0
    R.draw_arm(c, ox - 40, sy, ox - 75 - sw, sy + 110, ox - 70 - sw * 1.5, sy + 220, R.OWN_SKIN)
    explaining = S("howlong") - 0.2 < t < E("custom") + 0.3 and R.talking("own", t + 0.2)
    if explaining: hx, hy, ex, ey, fg = ox + 170, sy - 150 + 8 * math.sin(t * 4), ox + 130, sy + 10, True
    else: hx, hy, ex, ey, fg = ox + 70 + sw, sy + 220, ox + 75, sy + 110, False
    R.draw_arm(c, ox + 40, sy, ex, ey, hx, hy, R.OWN_SKIN, finger=fg)
    csy = ky + r_c + 75
    if t < S("howlong") or t > S("buy") - 0.1:   # hands on head (confused) / arms up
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
    s = keyed(t, [(S("a1") - 0.4, 1.0), (S("a1") + 0.3, ZOOM), (E("gear") + 0.1, ZOOM), (E("gear") + 0.6, 1.0)])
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
                V.card(c, t, S("howlong") + 0.3, S("a1") - 0.1, "IT'S HIDDEN INSIDE", "The filter is built in", "?")
                V.card(c, t, S("a1") - 0.1, S("side") - 0.2, "WE BUILD THESE", "AIO = all-in-one tank", "+")
                V.card(c, t, S("side") - 0.2, S("back") - 0.2, "OPTION 1: SIDE FILTER", "Chambers at one end", "1")
                V.card(c, t, S("back") - 0.2, S("space") - 0.1, "OPTION 2: BACK FILTER", "Chambers at the back", "2")
                V.card(c, t, S("space") - 0.1, S("custom") - 0.1, "GOOD TO KNOW", "Before you order", "!", RED)
                V.card(c, t, S("custom") - 0.1, E("buy") + 0.3, "WE BUILD AIO TANKS", "Your size + back or side", "+")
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
