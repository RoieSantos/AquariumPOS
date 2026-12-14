"""Relax reel (calm, based on render_overstock.py): a stressed customer with a rain cloud at the counter -> the owner
takes her to the fish room to watch the monster tank; facts on cards; gentle "talk to someone" line -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_relax.py OUT.mp4 [frames,csv]"""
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
R.CAPTION_Y = 1330
V.drain_amt = lambda t: 0.0
R.TITLE = R.SYNC.get("title", R.TITLE)
S, E = V.S, V.E
DUR = R.SYNC["dur"]; TSW = R.SYNC["t_swap"]
R.T_SWAP = TSW; V.T_SWAP = TSW
GREEN = V.GREEN

# ---------------- shop scene
TANK = (420, 1150, 240, 180)  # small 2ft tank on the counter (x, y, w, h)

BOWL = (540, 1225, 120)   # centre x, centre y, radius of the little bowl on the counter
_FR = random.Random(8)
CROWD = [dict(dx=_FR.uniform(-80, 80), dy=_FR.uniform(-55, 75), col=_FR.choice([(1, 0.5, 0.1), (1, 0.85, 0.2), (0.3, 0.8, 1),
        (0.95, 0.3, 0.4), (0.6, 0.4, 1), (1, 1, 1)]), ph=_FR.uniform(0, 6.28), sz=_FR.uniform(13, 19)) for _ in range(30)]

def fish_count(t):
    return int(round(keyed(t, [(0, 3), (S("grow") - 0.1, 3), (S("grow") + 1.6, 30)])))

def murk(t):
    return keyed(t, [(S("shock") - 0.6, 0), (S("shock") + 0.8, 1)])

def small_tank(c, t):
    """No tank at the counter - a little rain cloud over the stressed customer instead."""
    k = 1 - ease((t - S("follow")) / 0.6)
    if k <= 0: return
    cx, cy = 790, 760 + 6 * math.sin(t * 2)
    c.set_source_rgba(0.45, 0.48, 0.55, 0.95 * k)
    for dx, dy, rr in ((-70, 10, 55), (0, -15, 70), (70, 10, 55), (0, 25, 60)):
        c.arc(cx + dx, cy + dy, rr, 0, 6.28); c.fill()
    c.set_source_rgba(0.45, 0.7, 0.95, 0.9 * k); c.set_line_width(5)
    for i in range(7):
        ph = (t * 1.5 + i * 0.37) % 1
        x = cx - 90 + i * 30; y = cy + 60 + ph * 110
        c.move_to(x, y); c.line_to(x - 4, y + 18); c.stroke()

def own1(t):
    p = dict(t=t, look=0.6, brow=-0.2, lid=0.15, pupil=1.0, twitch=0, smile=0.5, mouth=R.mouth_amt("own", t))
    if S("howlong") - 0.3 < t: p.update(smile=0.75, brow=-0.3, pupil=1.15)
    p["lid"] = max(p["lid"], R.blink(t, 0.0)); p["raise"] = 0
    return p

def cust1(t):
    p = dict(t=t, look=-0.3, look_y=0.4, brow=-0.8, raise_=0.9, lid=0.45, pupil=0.9, mouth=R.mouth_amt("cust", t), smile=-0.6)
    if S("howlong") < t: p.update(look=-0.6, look_y=0.0, lid=0.25, smile=-0.2)
    p["lid"] = max(p["lid"], R.blink(t, 0.7)); p["raise"] = p.pop("raise_")
    return p

def camera1(t):
    return 1.2 + 0.05 * ease(t / 6), 540, 1010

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
    for sx, hx in ((230, 170), (370, 395)):
        R.draw_arm(c, sx, 1250, (sx + hx) / 2, 1300, hx, 1345, R.OWN_SKIN)
    R.draw_arm(c, 720, 1250, 690, 1300, 700, 1340 + 3 * math.sin(t * 2), R.CUST_SKIN)
    c.restore()

# ---------------- fish room
OX, KX = 330, 770
EXPLAIN = ("adult", "height", "rule", "measure", "custom")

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
    if S("custom") - 0.2 < t < E("measure") + 0.3: op.update(smile=0.9, brow=-0.3, pupil=1.25, look=0.1)
    if om: op.update(look=0.7, mouth=0)
    op["lid"] = max(op["lid"], R.blink(t, 0.0)); op["raise"] = 0
    cp = dict(t=t, look=-0.6, brow=-0.4, raise_=0.6, lid=0, pupil=1.15, mouth=R.mouth_amt("cust", t), smile=0.7)
    cp.update(look=-0.2, look_y=-0.5, smile=lerp(0.0, 0.9, ease((t - S("adult")) / 12)), lid=lerp(0.3, 0.05, ease((t - S("adult")) / 8)))
    if S("space") - 0.2 < t: cp.update(smile=1.0, raise_=0.8, pupil=1.25, look=-0.5, look_y=0)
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
    if False:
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
    c.select_font_face("Anton"); c.set_font_size(80); txt = "TAKE A BREATH..."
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

            if t >= TSW and t < S("outro") - 0.7:
                location_tag(c, t)
                V.card(c, t, S("adult") + 0.5, S("height") - 0.1, "WATCH THE FISH", "It can help you feel calmer", "1")
                V.card(c, t, S("height") - 0.1, S("rule") - 0.1, "A UK STUDY FOUND", "Heart rate down, mood up", "2")
                V.card(c, t, S("rule") - 0.1, S("measure") - 0.1, "A DAILY ROUTINE", "Something to look after", "3")
                V.card(c, t, S("measure") - 0.1, E("space") + 0.2, "SLOW DOWN", "Water sounds, slow fish, no screens", "4")
                V.card(c, t, S("custom") - 0.1, S("outro") - 0.8, "STRUGGLING?", "Talk to someone you trust", "+", (0.1, 0.45, 0.85))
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
