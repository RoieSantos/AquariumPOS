"""Background colours (helpers from render_filters1.py): same tank and fish, the back sticker switches black / white / blue; then plain vs tiles and where it goes. One showroom scene (helpers from render_sump.py):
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

# ---------------- one tank, the background colour changes
BG = {"black": (0.04, 0.04, 0.05), "white": (0.96, 0.96, 0.95), "blue": (0.1, 0.42, 0.78)}
SEQ = ["black", "white", "blue"]

def bg_state(t):
    """(colour A, colour B, blend 0..1) - flicks through all three in the hook, then one per line, then cycles."""
    if t < S("blk") - 0.3:
        i = int(max(0, t - 0.4) / 0.7) % 3; return SEQ[i], SEQ[i], 0
    marks = [(S("blk") - 0.3, "black"), (S("wht") - 0.3, "white"), (S("blu") - 0.3, "blue")]
    cur, prev, at = "black", "blue", marks[0][0]
    for i, (m, col) in enumerate(marks):
        if t >= m: prev, cur, at = (marks[i - 1][1] if i else "blue"), col, m
    if t > S("space") - 0.2 and t < S("opt"):   # quick cycle on "same fish, totally different look"
        i = int((t - S("space")) / 0.6) % 3; return SEQ[i], SEQ[i], 0
    if t >= S("opt"):
        return "black", "black", 0
    return prev, cur, ease((t - at) / 0.4)

TILES = lambda t: S("opt") + 0.45 * (E("opt") - S("opt")) < t < E("opt2") + 0.2

def draw_bg_tank(c, t, active):
    stand(c)
    a, b, k = bg_state(t)
    col = tuple(lerp(x, y, k) for x, y in zip(BG[a], BG[b]))
    quad(c, [(X0 + DX, TT + DY), (X1 + DX, TT + DY), (X1 + DX, TB + DY), (X0 + DX, TB + DY)]); c.set_source_rgb(*col); c.fill()
    c.set_source_rgb(*col); c.rectangle(X0 + 4, TT + 4, X1 - X0 - 8, TB - TT - 8); c.fill()     # sticker on the back glass
    if TILES(t):   # tiles pattern
        c.set_source_rgba(1, 1, 1, 0.12); c.set_line_width(3)
        for x in range(int(X0) + 60, int(X1), 60): c.move_to(x, TT + 4); c.line_to(x, TB - 4); c.stroke()
        for y in range(int(TT) + 60, int(TB), 60): c.move_to(X0 + 4, y); c.line_to(X1 - 4, y); c.stroke()
    lum = sum(col) / 3
    c.set_source_rgba(0.35, 0.72, 0.95, 0.10 + 0.1 * (1 - lum)); c.rectangle(X0, TT + 18, X1 - X0, TB - TT - 18); c.fill()   # water tint
    c.set_source_rgb(0.75, 0.65, 0.45); c.rectangle(X0 + 3, TB - 16, X1 - X0 - 6, 14); c.fill()
    for i in range(5):   # plants
        c.save(); c.translate(X0 + 80 + i * 150, TB - 16); c.rotate(-0.15 + 0.1 * math.sin(t + i)); c.scale(0.25, 1)
        c.arc(0, -70, 70, 0, 6.28); c.restore(); c.set_source_rgb(0.2, 0.6, 0.3); c.fill()
    # fish: bigger, with a glow on black ("more color") and a shine streak on white ("shine")
    cols = [(1, 0.45, 0.1), (0.95, 0.85, 0.15), (0.95, 0.2, 0.3), (0.2, 0.8, 0.95), (0.7, 0.35, 0.95), (1, 0.6, 0.75)]
    blk = (1 - lum)
    for j in range(8):
        ph = j * 1.9; sp = 0.3 + 0.06 * (j % 3)
        u = (math.sin(t * sp + ph) + 1) / 2; dirn = 1 if math.cos(t * sp + ph) > 0 else -1
        fx = lerp(X0 + 60, X1 - 60, u); fy = lerp(TT + 50, TB - 60, (j * 0.41) % 1) + 6 * math.sin(t * 2 + ph)
        cc = cols[j % 6]
        if blk > 0.6:   # colours "pop"
            g = cairo.RadialGradient(fx, fy, 2, fx, fy, 46); g.add_color_stop_rgba(0, *cc, 0.45 * blk); g.add_color_stop_rgba(1, *cc, 0)
            c.set_source(g); c.arc(fx, fy, 46, 0, 6.28); c.fill()
        V.small_fish(c, fx, fy, dirn, cc, t, ph, 22)
        if lum > 0.7:   # shine
            c.set_source_rgba(1, 1, 1, 0.85); c.set_line_width(4)
            c.move_to(fx - 8 * dirn, fy - 8); c.line_to(fx + 6 * dirn, fy - 11); c.stroke()
            s2 = 0.5 + 0.5 * math.sin(t * 6 + ph)
            c.set_source_rgba(1, 1, 1, s2); c.move_to(fx + 26, fy - 22); c.line_to(fx + 34, fy - 30); c.move_to(fx + 30, fy - 30); c.line_to(fx + 30, fy - 22); c.stroke()
    # where the sticker goes (opt2): highlight back / back + sides / bottom
    if S("opt2") < t < E("opt2") + 0.3:
        d = E("opt2") - S("opt2"); f = (t - S("opt2")) / d
        c.set_source_rgba(1, 0.87, 0.15, 0.9); c.set_line_width(10)
        if f < 0.33: c.rectangle(X0 + DX, TT + DY, X1 - X0, TB - TT); c.stroke()
        elif f < 0.75:
            c.rectangle(X0 + DX, TT + DY, X1 - X0, TB - TT); c.stroke()
            quad(c, [(X0, TT), (X0 + DX, TT + DY), (X0 + DX, TB + DY), (X0, TB)]); c.stroke()
            quad(c, [(X1, TT), (X1 + DX, TT + DY), (X1 + DX, TB + DY), (X1, TB)]); c.stroke()
        else: quad(c, [(X0, TB), (X1, TB), (X1 + DX, TB + DY), (X0 + DX, TB + DY)]); c.stroke()
    tank_glass(c)

def stage(c, t):
    draw_bg_tank(c, t, True)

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
    tag(c, t, at("blk", 0.4), S("wht") - 0.3, 540, TT - 50, "MORE COLOR", (0.12, 0.12, 0.14))
    tag(c, t, at("wht", 0.4), S("blu") - 0.3, 540, TT - 50, "MORE SHINE", (0.55, 0.55, 0.6))
    tag(c, t, at("blu", 0.4), S("space") - 0.2, 540, TT - 50, "OCEAN VIEW", (0.1, 0.42, 0.78))
    tag(c, t, at("opt", 0.15), at("opt", 0.45), 540, TT - 50, "PLAIN", GREEN)
    tag(c, t, at("opt", 0.45), E("opt2") + 0.3, 540, TT - 50, "TILES", GREEN)
    d = E("opt2") - S("opt2")
    tag(c, t, S("opt2"), S("opt2") + 0.33 * d, 540, TB + 50, "BACK ONLY", (0.1, 0.45, 0.85))
    tag(c, t, S("opt2") + 0.33 * d, S("opt2") + 0.75 * d, 540, TB + 50, "BACK + BOTH SIDES", (0.1, 0.45, 0.85))
    tag(c, t, S("opt2") + 0.75 * d, E("opt2") + 0.3, 540, TB + 50, "BOTTOM", (0.1, 0.45, 0.85))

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
    if t < S("howlong"): ky -= 8 * abs(math.sin(t * 6))
    if S("buy") - 0.1 < t < E("buy") + 0.3: ky -= 25 * abs(math.sin((t - S("buy")) * 9))
    R.draw_fullbody(c, kx, ky, r_c, (0.85, 0.3, 0.35), t + 0.3, km)
    if ox > -150: R.draw_fullbody(c, ox, oy, r_o, (0.95, 0.95, 0.92), t, om, apron=True)
    op = dict(t=t, look=0.45, brow=0.1, lid=0.15, pupil=1.0, twitch=0, smile=0.45, mouth=R.mouth_amt("own", t))
    if R.talking("cust", t): op["look"] = 0.7
    if om: op.update(look=0.7, mouth=0)
    op["lid"] = max(op["lid"], R.blink(t, 0.0)); op["raise"] = 0
    cp = dict(t=t, look=-0.4, look_y=-0.4, brow=-0.4, raise_=0.6, lid=0, pupil=1.15, mouth=R.mouth_amt("cust", t), smile=0.6)
    if t < S("howlong"): cp.update(look=-0.2, look_y=-0.5, brow=0.6, raise_=1.2, pupil=0.8, smile=-0.4)
    if S("space") - 0.1 < t < E("space") + 0.3: cp.update(raise_=1.4, pupil=1.5, smile=1.0, mouth=max(cp["mouth"], 0.4))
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
    if t < S("howlong") or t > S("buy") - 0.1:   # hands on head / arms up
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
    s = keyed(t, [(S("blk") - 0.6, 1.0), (S("blk") - 0.1, ZOOM), (E("opt2") + 0.1, ZOOM), (E("opt2") + 0.6, 1.0)])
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
                V.card(c, t, S("blk") - 0.2, S("wht") - 0.3, "BLACK BACKGROUND", "More color in your fish", "1", (0.12, 0.12, 0.14))
                V.card(c, t, S("wht") - 0.3, S("blu") - 0.3, "WHITE BACKGROUND", "Makes your fish shine", "2", (0.5, 0.5, 0.55))
                V.card(c, t, S("blu") - 0.3, E("space") + 0.2, "BLUE BACKGROUND", "Neutral, like an ocean view", "3", (0.1, 0.42, 0.78))
                V.card(c, t, S("opt") - 0.1, E("opt2") + 0.3, "BACKGROUND STICKER", "Plain or tiles", "+")
                V.card(c, t, S("custom") - 0.1, E("buy") + 0.3, "PICK YOUR COLOR", "Black, white or blue", "+")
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
