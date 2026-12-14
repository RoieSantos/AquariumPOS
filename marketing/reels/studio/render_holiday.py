"""Holiday schedule announcement (one counter scene, falling snow): the customer asks if the shop is open,
the owner shows a calendar panel with the closure dates (from AI Bot Setup > Holiday closures,
sql/supabase_store_closures.sql), then "message us anytime" -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_holiday.py OUT.mp4 [frames,csv]"""
import os, sys, math, subprocess, random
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
R.TITLE = R.SYNC.get("title", R.TITLE)
R.T_SWAP = 1e9; V.T_SWAP = 1e9
S, E = V.S, V.E
DUR = R.SYNC["dur"]
GREEN = V.GREEN
RED = (0.78, 0.15, 0.18)
_o0, _o1 = V.T["outro"]; V.T["outro"] = (_o0 + 0.8 * (_o1 - _o0), _o1)   # the follow screen comes in at "Follow us for more!"

CLOSURES = [("c1", "DEC 16 - 17", "Holiday break", (0.15, 0.5, 0.75)),
            ("c2", "DEC 24 - 25", "Christmas", RED),
            ("c3", "DEC 31 - JAN 1", "New Year", (0.85, 0.6, 0.1))]

_SN = random.Random(3)
SNOW = [dict(x=_SN.random() * W, sp=60 + _SN.random() * 90, r=3 + _SN.random() * 6, ph=_SN.random() * 6.28, o=_SN.random() * H) for _ in range(70)]

def snow(c, t):
    for f in SNOW:
        y = (f["o"] + t * f["sp"]) % (H + 40) - 20
        x = f["x"] + 20 * math.sin(t * 0.8 + f["ph"])
        c.arc(x, y, f["r"], 0, 6.28); c.set_source_rgba(1, 1, 1, 0.75); c.fill()

def own_p(t):
    p = dict(t=t, look=0.6, brow=-0.1, lid=0.0, pupil=1.1, twitch=0, smile=0.7, mouth=R.mouth_amt("own", t))
    if R.talking("own", t): p.update(look=0.15)
    if t > S("outro") - 0.5: p.update(smile=1.0, brow=-0.3, pupil=1.3)
    p["lid"] = max(p["lid"], R.blink(t, 0.0)); p["raise"] = 0
    return p

def cust_p(t):
    p = dict(t=t, look=-0.6, brow=-0.4, raise_=0.6, lid=0, pupil=1.2, mouth=R.mouth_amt("cust", t), smile=0.6)
    if t < E("q1") + 0.3: p.update(brow=0.3, raise_=1.0, smile=0.0, look=-0.3)
    if S("c1") < t < E("c3"): p.update(look=-0.2, look_y=-0.6, raise_=1.1, pupil=1.3)
    if t > S("thanks") - 0.2: p.update(smile=1.0, raise_=1.0, pupil=1.35)
    p["lid"] = max(p["lid"], R.blink(t, 0.7)); p["raise"] = p.pop("raise_")
    return p

def scene(c, t, bg):
    s, cx, cy = 1.2, 540, 1010
    c.save(); c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
    c.set_source_surface(bg, 0, 0); c.paint()
    ob = 4 * math.sin(t * 1.8); cb = 4 * math.sin(t * 1.6 + 1)
    if t > S("thanks") - 0.1: cb -= 18 * abs(math.sin((t - S("thanks")) * 8))
    R.draw_body(c, 300, 1000 + ob, 160, (0.95, 0.95, 0.92), apron=True)
    R.draw_body(c, 790, 1010 + cb, 155, (0.85, 0.3, 0.35))
    R.draw_counter(c, t)
    R.draw_head(c, 790, 1010 + cb, 155, R.CUST_SKIN, cust_p(t), "cust")
    R.draw_head(c, 300, 1000 + ob, 160, R.OWN_SKIN, own_p(t), "own")
    # santa hats
    for hx, hy, r in ((300, 1000 + ob, 160), (790, 1010 + cb, 155)):
        c.save(); c.translate(hx, hy - r * 0.78)
        c.move_to(-r * 0.75, 0); c.curve_to(-r * 0.4, -r * 0.9, r * 0.5, -r * 1.1, r * 0.95, -r * 0.55)
        c.line_to(r * 0.75, 0); c.close_path(); c.set_source_rgb(*RED); c.fill()
        c.arc(r * 0.95, -r * 0.55, r * 0.16, 0, 6.28); c.set_source_rgb(1, 1, 1); c.fill()
        rrect(c, -r * 0.85, -r * 0.12, r * 1.7, r * 0.28, r * 0.14); c.fill()
        c.restore()
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    R.draw_arm(c, 230, 1250, 200, 1300, 170, 1345, R.OWN_SKIN)
    pointing = S("sched") - 0.1 < t < E("msg") + 0.2
    if pointing:
        R.draw_arm(c, 370, 1250, 470, 1150, 520, 1030 + 8 * math.sin(t * 4), R.OWN_SKIN, finger=True)
    else:
        R.draw_arm(c, 370, 1250, 390, 1300, 410, 1345, R.OWN_SKIN)
    if t > S("thanks") - 0.1:
        R.draw_arm(c, 720, 1250, 690, 1120, 660, 990 + 10 * math.sin(t * 9), R.CUST_SKIN)
    else:
        R.draw_arm(c, 720, 1250, 735, 1300, 748, 1345, R.CUST_SKIN)
    c.restore()

def calendar(c, t):
    if NO_TEXT: return
    a, b = S("sched") + 0.2, S("msg") - 0.1
    k = V.slide(t, a, b)
    if k <= 0.001: return
    c.save(); c.translate(540, 520); c.scale(k, k); c.translate(-540, -520)
    V.panel_base(c, 300, 430, "HOLIDAY SCHEDULE", RED)
    c.select_font_face("Archivo Black"); c.set_font_size(26); c.set_source_rgb(0.35, 0.35, 0.4)
    txt = "BOTH BRANCHES CLOSED"; te = c.text_extents(txt); c.move_to(540 - te.width / 2 - te.x_bearing, 405); c.show_text(txt)
    for i, (tag, dates, name, col) in enumerate(CLOSURES):
        ki = ease((t - S(tag) - 0.1) / 0.25)
        if ki <= 0: continue
        y = 425 + i * 98
        c.save(); c.translate(540, y + 42); c.scale(ki, ki); c.translate(-540, -(y + 42))
        rrect(c, 95, y, 890, 84, 42); c.set_source_rgb(*col); c.fill()
        c.select_font_face("Anton"); c.set_font_size(52); c.set_source_rgb(1, 1, 1)
        c.move_to(130, y + 62); c.show_text(dates)
        c.select_font_face("Archivo Black"); c.set_font_size(34); te = c.text_extents(name)
        c.move_to(950 - te.width - te.x_bearing, y + 56); c.show_text(name)
        c.restore()
    c.restore()

def greeting(c, t):
    """Big holiday greeting from the RSPetStop family while Vic says it."""
    if NO_TEXT: return
    k = V.slide(t, _o0 - 0.1, V.S("outro") - 0.6)
    if k <= 0.001: return
    c.save(); c.translate(540, 520); c.scale(k, k); c.translate(-540, -520)
    rrect(c, 70, 300, 940, 440, 40); c.set_source_rgba(0.75, 0.12, 0.15, 0.96); c.fill_preserve()
    c.set_source_rgb(1, 0.87, 0.15); c.set_line_width(10); c.stroke()
    for txt, y, fs, font, col in (("FROM THE RSPETSTOP FAMILY", 375, 40, "Anton", (1, 0.87, 0.15)),
                                  ("MERRY CHRISTMAS", 480, 92, "Anton", (1, 1, 1)),
                                  ("& HAPPY NEW YEAR!", 590, 82, "Anton", (1, 1, 1)),
                                  ("Happy fishkeeping!  - Vic", 690, 40, "Archivo Black", (1, 0.87, 0.15))):
        c.select_font_face(font); c.set_font_size(fs); te = c.text_extents(txt)
        c.move_to(540 - te.width / 2 - te.x_bearing, y); c.set_source_rgb(*col); c.show_text(txt)
    c.restore()

def main():
    R.load_logo(ASSETS + "/logo.png")
    bg = V.bg_from_photo(ASSETS + "/shop_cartoon.png")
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
        scene(c, t, bg)
        snow(c, t)
        rg = cairo.RadialGradient(540, 960, 500, 540, 960, 1250)
        rg.add_color_stop_rgba(0, 0, 0, 0, 0); rg.add_color_stop_rgba(1, 0, 0, 0, 0.4)
        c.set_source(rg); c.paint()
        covered = V.outro(c, t)
        if not covered:
            R.draw_title(c)
            greeting(c, t)
            if t < _o0 - 0.1:
                calendar(c, t)
                V.card(c, t, S("msg") - 0.05, E("thanks") + 0.3, "MESSAGE US ANYTIME", "Orders go out next open day", "+")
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
