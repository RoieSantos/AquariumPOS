"""Overfeeding reel (based on render_overstock.py): the customer dumps a whole jar of food into the bowl, the fish
balloon and the water turns brown -> fish room tips -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_overfeed.py OUT.mp4 [frames,csv]"""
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
R.CAPTION_Y = lambda t: 1600 if t < R.SYNC['t_swap'] else 1330   # counter scene: keep the bowl clear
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
    return 4

def pour_p(t): return keyed(t, [(S("forever") - 0.2, 0), (S("forever") + 0.3, 1), (E("grow") + 0.2, 1), (E("grow") + 0.5, 0)])
def food_amt(t): return keyed(t, [(S("forever"), 0), (E("grow") + 0.3, 1)])
def fat(t): return keyed(t, [(S("forever") + 0.8, 1.0), (S("shock"), 1.7)])
JAR = (585, 1015)   # hand / jar position over the bowl
_FD = random.Random(11)
FLAKES = [dict(x=_FD.uniform(-90, 90), y=_FD.uniform(0, 1), ph=_FD.uniform(0, 6.28), col=_FD.choice([(0.85, 0.35, 0.15), (0.95, 0.65, 0.2), (0.6, 0.3, 0.1)])) for _ in range(160)]

def food_jar(c, t):
    if t > S("shock") + 0.5: return
    hx, hy = JAR; tilt = -1.9 * pour_p(t)
    c.save(); c.translate(hx, hy); c.rotate(tilt); c.scale(1.5, 1.5)
    rrect(c, -38, -60, 76, 100, 12); c.set_source_rgb(0.95, 0.75, 0.15); c.fill_preserve()
    c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
    c.set_source_rgb(0.85, 0.2, 0.2); c.rectangle(-38, -72, 76, 16); c.fill()
    c.set_source_rgb(1, 1, 1); c.select_font_face("Anton"); c.set_font_size(26); c.move_to(-30, 0); c.show_text("FOOD")
    c.restore()
    p = pour_p(t)
    if p > 0.5:   # stream of flakes falling into the bowl
        cx, cy, r = BOWL
        for i in range(26):
            u = (t * 1.8 + i / 26) % 1
            x = hx - 85 + 22 * math.sin(i * 1.7); y = hy + 10 + u * (cy - hy + 30)
            c.set_source_rgb(*FLAKES[i]["col"]); c.rectangle(x - 4, y - 3, 8, 6); c.fill()

def murk(t):
    return keyed(t, [(S("shock") - 0.6, 0), (S("shock") + 0.8, 1)])

def small_tank(c, t):
    cx, cy, r = BOWL
    c.save()
    c.arc(cx, cy, r, 0, 6.28); c.clip()
    m = murk(t)
    g = cairo.LinearGradient(0, cy - r, 0, cy + r)
    g.add_color_stop_rgba(0, lerp(0.55, 0.55, m), lerp(0.88, 0.5, m), lerp(0.95, 0.25, m), 0.9)
    g.add_color_stop_rgba(1, lerp(0.1, 0.35, m), lerp(0.45, 0.25, m), lerp(0.6, 0.1, m), 0.95)
    c.set_source(g); c.rectangle(cx - r, cy - r * 0.6, 2 * r, 2 * r); c.fill()
    c.set_source_rgb(0.65, 0.55, 0.42); c.rectangle(cx - r, cy + r * 0.72, 2 * r, r); c.fill()
    n = fish_count(t)
    for i, f in enumerate(CROWD[:n]):
        crowd = n > 6
        sp = 0.6 if not crowd else 3.0
        fx = cx + (f["dx"] if crowd else 60 * math.sin(t * 0.8 + f["ph"])) + (4 if crowd else 0) * math.sin(t * 9 + f["ph"])
        fy = cy + (f["dy"] if crowd else 30 * math.sin(t * 0.5 + f["ph"]) - 10)
        d = 1 if math.cos(t * sp + f["ph"]) > 0 else -1
        pop = 1
        c.save(); c.translate(fx, fy); c.scale(d * pop * fat(t), pop * fat(t))
        c.set_source_rgba(*f["col"], 0.95)
        c.save(); c.scale(1, 0.55); c.arc(0, 0, f["sz"], 0, 6.28); c.restore(); c.fill()
        wag = 0.3 * math.sin(t * 12 + f["ph"])
        c.move_to(-f["sz"] * 0.8, 0); c.line_to(-f["sz"] * 1.6, -f["sz"] * (0.5 + wag)); c.line_to(-f["sz"] * 1.6, f["sz"] * (0.5 - wag)); c.close_path(); c.fill()
        c.arc(f["sz"] * 0.45, -f["sz"] * 0.12, 2.5, 0, 6.28); c.set_source_rgb(0, 0, 0); c.fill()
        c.restore()
    fa = food_amt(t)
    if fa > 0:   # uneaten food: drifting flakes and a pile on the bottom
        for i, fl in enumerate(FLAKES[:int(160 * fa)]):
            yy = cy + r * 0.55 - (fl["y"] * r * 1.2 * max(0, 1 - (t - S("forever")) / 6)) + 4 * math.sin(t * 2 + fl["ph"])
            c.set_source_rgb(*fl["col"]); c.rectangle(cx + fl["x"] - 4, yy - 3, 8, 6); c.fill()
    if m > 0.05:   # poop specks + murk
        rnd = random.Random(4)
        c.set_source_rgba(0.35, 0.22, 0.08, 0.8 * m)
        for i in range(40):
            c.arc(cx - r + rnd.random() * 2 * r, cy - 40 + rnd.random() * (r + 40) + 6 * math.sin(t * 2 + i), 3 + rnd.random() * 3, 0, 6.28); c.fill()
        c.set_source_rgba(0.42, 0.3, 0.12, 0.55 * m); c.rectangle(cx - r, cy - r * 0.6, 2 * r, 2 * r); c.fill()
    c.restore()
    # glass bowl outline + rim + glare
    c.set_source_rgb(*INK); c.set_line_width(6)
    c.arc(cx, cy, r, math.radians(-60), math.radians(240)); c.stroke()
    c.save(); c.translate(cx, cy - r * 0.86); c.scale(1, 0.25); c.arc(0, 0, r * 0.52, 0, 6.28); c.restore()
    c.set_source_rgba(1, 1, 1, 0.35); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()
    c.set_source_rgba(1, 1, 1, 0.35); c.set_line_width(10)
    c.arc(cx, cy, r * 0.8, math.radians(200), math.radians(240)); c.stroke()
    # stink lines when it gets gross
    if murk(t) > 0.5:
        c.set_source_rgba(0.45, 0.55, 0.2, 0.8); c.set_line_width(5)
        for i in range(3):
            x0 = cx - 40 + i * 40; y0 = cy - r - 10 - 15 * ((t * 1.5 + i * 0.3) % 1)
            c.move_to(x0, y0)
            c.curve_to(x0 - 15, y0 - 20, x0 + 15, y0 - 40, x0, y0 - 60); c.stroke()

def own1(t):
    p = dict(t=t, look=0.6, brow=0.0, lid=0.0, pupil=1.0, twitch=0, smile=0.3, mouth=R.mouth_amt("own", t))
    if S("howlong") - 0.3 < t < S("grow") - 0.2:
        p.update(lid=0.5, brow=0.35, smile=-0.2)
    if E("forever") < t < S("grow") - 0.1:
        p.update(twitch=1.0, brow=0.75, lid=0.55, smile=-0.5)
    if S("grow") - 0.2 < t < E("grow") + 0.2:
        p.update(look=0.0, brow=1.0, lid=0.0, pupil=0.6, smile=-0.5, mouth=min(1, p["mouth"] * 1.4))
    if t > E("grow") + 0.2:
        p.update(look=0.2, brow=0.3, lid=0.3, smile=-0.2)
    if not (7 < t < 11): p["lid"] = max(p["lid"], R.blink(t, 0.0))
    p["raise"] = 0
    return p

def cust1(t):
    p = dict(t=t, look=-0.6, brow=-0.4, raise_=0.6, lid=0, pupil=1.2, mouth=R.mouth_amt("cust", t), smile=0.9)
    if S("forever") - 0.1 < t < S("grow"):
        p.update(smile=1.0, raise_=0.9)
    if S("grow") < t < S("shock"):
        p.update(smile=0.0, pupil=0.9, raise_=1.0)
    if S("shock") - 0.1 < t < S("follow"):
        p.update(look=-0.8, look_y=0.6, raise_=1.1, brow=-0.6, pupil=0.7, smile=-0.8, mouth=max(p["mouth"], 0.3))
    p["lid"] = max(p["lid"], R.blink(t, 0.7)); p["raise"] = p.pop("raise_")
    return p

def camera1(t):
    z = keyed(t, [(S("grow") - 0.2, 0), (S("grow"), 1), (E("grow") + 0.1, 1), (E("grow") + 0.35, 0)])
    zt = keyed(t, [(S("shock") + 0.2, 0), (S("shock") + 0.5, 1), (S("wontfit") + 0.3, 1), (S("wontfit") + 0.6, 0)])
    s = 1.2; cx, cy = 540, 1010
    if zt > 0:
        s = lerp(1.2, 2.0, zt); cx = lerp(540, 540, zt); cy = lerp(1010, 1180, zt)
    if z > 0:
        s = lerp(1.2, 2.4, z); cx = lerp(540, 300, z); cy = lerp(1010, 1000, z)
    for a, dur, amp in ((S("grow"), 0.5, 12),):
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
    for sx, hx in ((230, 170), (370, 395)):
        R.draw_arm(c, sx, 1250, (sx + hx) / 2, 1300, hx, 1345, R.OWN_SKIN)
    if t < S("shock") + 0.5:   # customer holds the food jar over the bowl
        R.draw_arm(c, 720, 1250, 700, 1120, JAR[0] + 20, JAR[1] + 20, R.CUST_SKIN)
        food_jar(c, t)
    else:
        R.draw_arm(c, 720, 1250, 690, 1300, 700, 1340 + 5 * math.sin(t * 2), R.CUST_SKIN)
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
            V.card(c, t, S("grow") - 0.1, E("wontfit") + 0.2, "OVERFEEDING", "Leftover food = ammonia", "!", (0.8, 0.2, 0.2))
            if t >= TSW and t < S("outro") - 0.7:
                location_tag(c, t)
                V.card(c, t, S("adult") + 0.3, S("height") - 0.1, "HOW MUCH?", "What they finish in about 2 minutes", "1")
                V.card(c, t, S("height") - 0.1, S("rule") - 0.1, "HOW OFTEN?", "Once or twice a day", "2")
                V.card(c, t, S("rule") - 0.1, E("space") + 0.3, "WHY?", "Leftover food turns into ammonia", "3")
                V.card(c, t, S("custom") - 0.1, E("buy") + 0.3, "TIP", "Feed a little, watch them finish it", "+")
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
