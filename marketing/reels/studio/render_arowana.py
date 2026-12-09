"""Arowana reel: shop counter (2ft tank, baby arowana grows) -> fish room (6ft monster tank) -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_arowana.py OUT.mp4 [frames,csv]"""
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
S, E = V.S, V.E
DUR = R.SYNC["dur"]; TSW = R.SYNC["t_swap"]
R.T_SWAP = TSW; V.T_SWAP = TSW
GREEN = V.GREEN

# ---------------- shop scene
TANK = (420, 1150, 240, 180)  # small 2ft tank on the counter (x, y, w, h)

def fish_scale(t):
    return keyed(t, [(0, 0.22), (S("shock") - 0.1, 0.22), (S("shock") + 1.4, 0.95)])

def small_tank(c, t):
    x, y, w, h = TANK
    k = fish_scale(t)
    c.set_source_rgb(0.15, 0.15, 0.18); c.rectangle(x - 8, y + h, w + 16, 14); c.fill()
    g = cairo.LinearGradient(0, y, 0, y + h)
    g.add_color_stop_rgba(0, 0.55, 0.88, 0.95, 0.9); g.add_color_stop_rgba(1, 0.1, 0.45, 0.6, 0.95)
    c.set_source(g); c.rectangle(x, y + 14, w, h - 14); c.fill()
    c.set_source_rgb(0.65, 0.55, 0.42); c.rectangle(x, y + h - 18, w, 18); c.fill()
    # the arowana: swims while small, then grows and gets squished
    if k < 0.3:
        fx = x + w / 2 + 70 * math.sin(t * 0.9); d = 1 if math.cos(t * 0.9) > 0 else -1
    else:
        fx = x + w / 2; d = 1
    c.save()
    c.translate(fx, y + h * 0.55 + 6 * math.sin(t * 2))
    squash = 1.0 if k < 0.55 else 1 - 0.35 * (k - 0.55) / 0.4
    c.scale(k, k * squash / max(0.5, 1.0))
    V.arowana(c, 0, 0, d, t)
    c.restore()
    # glass frame + glare
    c.set_source_rgb(*INK); c.set_line_width(6); c.rectangle(x, y, w, h); c.stroke()
    c.set_source_rgba(1, 1, 1, 0.25); c.rectangle(x + 14, y + 20, 18, h - 40); c.fill()
    # cracks + splash when it outgrows the tank
    if t > S("shock") + 1.3:
        c.set_source_rgb(1, 1, 1); c.set_line_width(3)
        for sx, sy, pts in ((x + 30, y + 40, [(20, 30), (5, 55), (35, 80)]), (x + w - 25, y + 60, [(-25, 25), (-10, 60), (-40, 90)])):
            c.move_to(sx, sy)
            for dx, dy in pts: c.line_to(sx + dx, sy + dy)
            c.stroke()
        p = (t - S("shock") - 1.3)
        if p < 1.2:
            c.set_source_rgba(0.6, 0.9, 1, 0.9 * (1 - p / 1.2))
            for i in range(10):
                ang = -math.pi / 2 + (i - 4.5) * 0.25
                r_ = 40 + 260 * p
                c.arc(x + w / 2 + math.cos(ang) * r_, y + math.sin(ang) * r_ * 0.8 + 200 * p * p, 9, 0, 6.28); c.fill()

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
        p.update(look=-0.8, look_y=0.6, raise_=1.3, pupil=0.7, smile=-0.3, mouth=max(p["mouth"], 0.45))
    p["lid"] = max(p["lid"], R.blink(t, 0.7)); p["raise"] = p.pop("raise_")
    return p

def camera1(t):
    z = keyed(t, [(S("grow") - 0.2, 0), (S("grow"), 1), (E("grow") + 0.1, 1), (E("grow") + 0.35, 0)])
    zt = keyed(t, [(S("shock") + 0.2, 0), (S("shock") + 0.5, 1), (S("wontfit") + 0.3, 1), (S("wontfit") + 0.6, 0)])
    s = 1.2; cx, cy = 540, 1010
    if zt > 0:
        s = lerp(1.2, 1.9, zt); cx = lerp(540, 540, zt); cy = lerp(1010, 1150, zt)
    if z > 0:
        s = lerp(1.2, 2.4, z); cx = lerp(540, 300, z); cy = lerp(1010, 1000, z)
    for a, dur, amp in ((S("grow"), 0.5, 12), (S("shock") + 1.3, 0.5, 14)):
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
    present = 1.0 if t < S("howlong") else 0.0
    hx = lerp(700, 650, present); hy = lerp(1340, 1250, present) + 5 * math.sin(t * 2)
    R.draw_arm(c, 720, 1250, 690, 1300, hx, hy, R.CUST_SKIN)
    c.restore()

# ---------------- fish room
OX, KX = 330, 770
EXPLAIN = ("adult", "height", "rule", "custom", "measure")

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
    """'6 FT' dimension arrow across the monster tank, drawn in world space."""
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
            V.card(c, t, S("grow") - 0.1, E("wontfit") + 0.2, "ADULT AROWANA", "Grows up to 3 FT (about 90 cm)", "!", (0.8, 0.2, 0.2))
            if t >= TSW and t < S("outro") - 0.7:
                location_tag(c, t)
                V.card(c, t, S("height") - 0.1, E("height") + 0.2, "ADULT AROWANA TANK", "6 FT long x 20-24 IN wide", "!")
                V.card(c, t, S("rule") - 0.1, E("rule") + 0.4, "TIP", "Check the ADULT size before you buy", "1")
                V.card(c, t, S("custom") - 0.1, E("buy") + 0.3, "WE BUILD CUSTOM TANKS", "Any size, made to fit your space", "+")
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
