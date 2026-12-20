"""Peace reel (emotional, no shop scene): a frantic office -> "imagine this" -> coming home to a glowing planted tank,
seen across the room, up close, from inside the tank, and from behind the sofa -> outro.
Usage: SYNC=.../sync.json AUDIO=.../track.wav python3 render_peace.py OUT.mp4 [seconds,csv]
REEL_LANG=tl = the Tagalog on-screen text (for reels/peace-tl)."""
import os, sys, math, random, subprocess
NO_TEXT = bool(os.environ.get("NO_TEXT"))
HERE = os.path.dirname(os.path.abspath(__file__)); ASSETS = os.environ.get("REEL_ASSETS", HERE + "/assets")
OUT = sys.argv[1]; ONLY = sys.argv[2] if len(sys.argv) > 2 else None
sys.path.insert(0, HERE); sys.argv = ["render2.py", OUT]
import cairo
from PIL import Image
import render as R
import render2 as V
from render import lerp, ease, rrect, INK, W, H, FPS
S, E = V.S, V.E
DUR = R.SYNC["dur"]; TSW = R.SYNC["t_swap"]
R.TIPS = []; R.TITLE = R.SYNC["title"]; R.T_SWAP = V.T_SWAP = TSW
R.CAPTION_Y = 1480
TL = {"Traffic: 2 hours": "Traffic: 2 oras", "Missed call (9)": "9 missed calls", "Meeting in 5 min": "Meeting in 5 mins",
      "Bills due": "Bayarin na naman", "bills": "bayarin", "A UK STUDY FOUND": "PAG-AARAL SA UK", "Lower heart rate, better mood": "Bumababa ang heart rate, gumaganda ang mood",
      "JUST 5 MINUTES OF LIVE FISH": "5 MINUTONG PANONOOD NG ISDA", "More relaxed, less anxious": "Mas relaxed, mas kaunti ang kaba", "100 AQUARIUM OWNERS ASKED": "TINANONG ANG 100 NA MAY AQUARIUM",
      "94 said it was good for them": "94 ang nagsabing nakabuti ito", "LIVE FISH": "MAY ISDA", "EMPTY TANK": "WALANG LAMAN", "calmer": "mas kalmado", "not as calm": "hindi gaano",
      "Top benefit: relaxation": "No. 1 na dahilan: nakaka-relax", "NOT JUST A TANK.": "HINDI LANG AQUARIUM.", "A LITTLE PEACE.": "KONTING KAPAYAPAAN.",
      "Bring home a little peace": "Mag-uwi ng konting kapayapaan"} if os.environ.get("REEL_LANG") == "tl" else {}
def L(s): return TL.get(s, s)
V.OUTRO_TOP = L("Bring home a little peace")
if TL: V.OUTRO_BOTTOM = "Message mo kami ngayon!"
SHIRT = (0.85, 0.3, 0.35)

def text(c, s, x, y, fs, col, font="Anton", maxw=None, a=1.0):
    s = L(s)
    c.select_font_face(font); c.set_font_size(fs); te = c.text_extents(s)
    while maxw and te.width > maxw: fs -= 2; c.set_font_size(fs); te = c.text_extents(s)
    c.move_to(x - te.width / 2 - te.x_bearing, y - te.height / 2 - te.y_bearing); c.set_source_rgba(*col, a); c.show_text(s)

def vgrad(c, x, y, w, h, *stops):
    g = cairo.LinearGradient(0, y, 0, y + h)
    for p, col in stops: g.add_color_stop_rgba(p, *(col if len(col) == 4 else (*col, 1)))
    c.set_source(g); c.rectangle(x, y, w, h); c.fill()

def glow(c, x, y, r, col, a):
    g = cairo.RadialGradient(x, y, 0, x, y, r); g.add_color_stop_rgba(0, *col, a); g.add_color_stop_rgba(1, *col, 0)
    c.set_source(g); c.arc(x, y, r, 0, 6.29); c.fill()

# ---------------- fish
PAL = {"tetra": ((0.2, 0.55, 0.75), (0.95, 0.2, 0.25), (0.35, 1, 1)), "platy": ((1, 0.5, 0.12), (1, 0.35, 0.08), (1, 0.8, 0.4)),
       "gourami": ((0.5, 0.68, 0.95), (0.4, 0.5, 0.85), (0.85, 0.93, 1)), "gold": ((1, 0.78, 0.2), (1, 0.6, 0.1), (1, 0.95, 0.6))}
def fish(c, x, y, d, s, kind, t, ph):
    body, fin, hi = PAL[kind]; tall = {"tetra": 0.36, "platy": 0.5, "gourami": 0.6, "gold": 0.52}[kind]
    wag = math.sin(t * 7 + ph)
    c.save(); c.translate(x, y); c.scale(d * s, s); c.rotate(0.05 * math.sin(t * 1.3 + ph))
    c.set_source_rgba(*fin, 0.85)                                     # tail, dorsal, belly fin
    sq = 0.75 + 0.25 * wag
    c.move_to(-0.8, 0); c.curve_to(-1.2, -0.15, -1.4, -0.55, -0.85 - 0.85 * sq, -0.55); c.curve_to(-0.85 - 0.5 * sq, -0.1, -0.85 - 0.5 * sq, 0.1, -0.85 - 0.85 * sq, 0.55)
    c.curve_to(-1.4, 0.55, -1.2, 0.15, -0.8, 0); c.fill()
    c.move_to(0.25, -tall * 0.85); c.curve_to(-0.1, -tall * 1.9, -0.5, -tall * 1.7, -0.6, -tall * 0.55); c.close_path(); c.fill()
    c.move_to(0.1, tall * 0.85); c.curve_to(-0.15, tall * 1.7, -0.45, tall * 1.5, -0.55, tall * 0.55); c.close_path(); c.fill()
    g = cairo.LinearGradient(0, -tall, 0, tall); g.add_color_stop_rgb(0, *[v * 0.8 for v in body]); g.add_color_stop_rgb(0.45, *body)
    g.add_color_stop_rgb(1, *[lerp(v, 1, 0.55) for v in body])
    c.move_to(1, 0.02); c.curve_to(0.7, -tall * 1.25, -0.3, -tall * 1.2, -0.92, -0.08); c.line_to(-0.92, 0.08)
    c.curve_to(-0.3, tall * 1.2, 0.7, tall * 1.25, 1, 0.02); c.set_source(g); c.fill()
    if kind == "tetra":
        c.set_line_cap(cairo.LINE_CAP_ROUND); c.set_line_width(0.14); c.set_source_rgb(*hi); c.move_to(0.6, -0.1); c.line_to(-0.65, -0.07); c.stroke()
        c.set_source_rgb(*fin); c.move_to(0.05, 0.11); c.line_to(-0.75, 0.07); c.stroke()
    elif kind == "gourami":
        c.set_source_rgba(*fin, 0.55)
        for bx in (-0.5, -0.2, 0.1): c.save(); c.translate(bx, 0); c.scale(0.06, tall * 0.7); c.arc(0, 0, 1, 0, 6.29); c.restore(); c.fill()
    c.set_source_rgba(*fin, 0.8); c.move_to(0.3, 0.12); c.curve_to(0.15, 0.42 + 0.1 * wag, -0.05, 0.4 + 0.1 * wag, 0.05, 0.14); c.close_path(); c.fill()
    c.arc(0.62, -0.1, 0.12, 0, 6.29); c.set_source_rgb(1, 1, 1); c.fill(); c.arc(0.65, -0.1, 0.075, 0, 6.29); c.set_source_rgb(0.05, 0.05, 0.08); c.fill()
    c.arc(0.675, -0.13, 0.025, 0, 6.29); c.set_source_rgb(1, 1, 1); c.fill()
    c.restore()

def swim(f, t, w, h):
    """Slow back-and-forth glide; returns x, y, direction (the turn is a quick squash, never a snap)."""
    a = f["sp"] * t + f["ph"]; m = f["s"] * 1.6
    d = math.cos(a); sq = max(-1, min(1, d * 5)); sq = sq if abs(sq) > 0.15 else math.copysign(0.15, d)
    return m + (w - 2 * m) * (0.5 + 0.5 * math.sin(a)), f["y"] * h + 0.02 * h * math.sin(t * 0.8 + f["ph"] * 2), sq

def school(seed, s, n_tetra, others):
    r = random.Random(seed); out = []
    b1, b2 = r.uniform(0, 6.28), r.uniform(0, 6.28)
    for i in range(n_tetra):
        b, yy = ((b1, 0.36), (b2, 0.58))[i % 2]
        out.append(dict(k="tetra", s=s * r.uniform(0.85, 1.1), y=yy + r.uniform(-0.07, 0.07), ph=b + r.uniform(-0.35, 0.35), sp=0.24))
    for k, m, y in others: out.append(dict(k=k, s=s * m, y=y, ph=r.uniform(0, 6.28), sp=r.uniform(0.16, 0.26)))
    return out

# ---------------- planted tank interior, any size (origin = top-left of the water)
def stem(c, x, y, h, t, ph, col, s, kind):
    sway = lambda u: 26 * s * u * u * math.sin(t * 0.9 + ph + u * 1.6)
    if kind == "grass":
        c.set_line_cap(cairo.LINE_CAP_ROUND)
        c.move_to(x - 7 * s, y); c.curve_to(x - 7 * s + sway(0.4), y - h * 0.4, x + sway(0.75), y - h * 0.75, x + sway(1), y - h)
        c.curve_to(x + 6 * s + sway(0.75), y - h * 0.72, x + 7 * s + sway(0.4), y - h * 0.4, x + 7 * s, y); c.close_path()
        c.set_source_rgb(*col); c.fill()
        return
    n = max(4, int(h / (24 * s))); c.set_source_rgb(*[v * 0.7 for v in col]); c.set_line_width(4 * s); c.move_to(x, y)
    for i in range(1, n + 1): c.line_to(x + sway(i / n), y - h * i / n)
    c.stroke()
    for i in range(1, n + 1):
        u = i / n; l = (30 - 13 * u) * s
        c.set_source_rgb(*[min(1, v * (0.75 + 0.45 * u)) for v in col])
        for sd in (-1, 1):
            c.save(); c.translate(x + sway(u), y - h * u); c.rotate(sd * (0.35 + 0.08 * math.sin(t * 1.4 + ph + i))); c.scale(sd * l, l * 0.34)
            c.arc(0.9, 0, 1, 0, 6.29); c.restore(); c.fill()

GREENS = [(0.2, 0.62, 0.25), (0.3, 0.72, 0.28), (0.14, 0.5, 0.28), (0.45, 0.78, 0.3)]
def aquascape(c, t, w, h, s, seed, fishes, side_open=False):
    r = random.Random(seed)
    c.save(); c.rectangle(0, 0, w, h); c.clip()
    vgrad(c, 0, 0, w, h, (0, (0.55, 0.93, 0.95)), (0.25, (0.16, 0.68, 0.78)), (0.7, (0.04, 0.4, 0.55)), (1, (0.03, 0.25, 0.36)))
    for i in range(5):                                                # light rays
        x = w * (0.1 + 0.2 * i) + 40 * s * math.sin(t * 0.35 + i * 1.7); g = cairo.LinearGradient(0, 0, 0, h * 0.85)
        g.add_color_stop_rgba(0, 1, 1, 0.9, 0.2 + 0.07 * math.sin(t * 0.7 + i)); g.add_color_stop_rgba(1, 1, 1, 0.9, 0)
        c.set_source(g); c.move_to(x, 0); c.line_to(x + 70 * s, 0); c.line_to(x + 190 * s, h * 0.85); c.line_to(x - 10 * s, h * 0.85); c.close_path(); c.fill()
    gy = h - 55 * s
    for i in range(int(w / (34 * s))):                                # back plants, taller to the sides
        x = r.uniform(0, w); e = abs(x / w - 0.5) * 2; hh = h * (0.22 + 0.5 * e * e) * r.uniform(0.75, 1.15); col = r.choice(GREENS)
        stem(c, x, gy + 10 * s, hh, t, r.uniform(0, 6), tuple(v * 0.62 for v in col), s, r.choice(("grass", "leaf")))
    for f in fishes[::2]: x, y, d = swim(f, t, w, h); fish(c, x, y, d, f["s"], f["k"], t, f["ph"])
    c.set_source_rgb(0.33, 0.21, 0.13); c.set_line_cap(cairo.LINE_CAP_ROUND)   # driftwood
    for x0, y0, x1, y1, x2, y2, lw in ((0.3, 0, 0.42, 190, 0.62, 250, 34), (0.42, 120, 0.5, 250, 0.47, 330, 20), (0.5, 170, 0.6, 190, 0.7, 150, 16)):
        c.set_line_width(lw * s); c.move_to(w * x0, gy - y0 * s); c.curve_to(w * (x0 + 0.04), gy - (y0 + 60) * s, w * x1, gy - y1 * s, w * x2, gy - y2 * s); c.stroke()
    for x, rr, v in ((0.16, 75, 0.42), (0.27, 50, 0.5), (0.74, 90, 0.4), (0.87, 58, 0.48)):   # rocks
        c.save(); c.translate(w * x, gy + 14 * s); c.scale(rr * s, rr * 0.75 * s); c.arc(0, 0, 1, math.pi, 6.29); c.restore()
        c.set_source_rgb(v * 0.85, v * 0.92, v); c.fill()
        c.save(); c.translate(w * x - 0.15 * rr * s, gy - 4 * s); c.scale(rr * 0.6 * s, rr * 0.42 * s); c.arc(0, 0, 1, math.pi, 6.29); c.restore()
        c.set_source_rgba(1, 1, 1, 0.16); c.fill()
    c.move_to(0, h); c.line_to(0, gy - 14 * s)                        # sand
    for i in range(25): c.line_to(w * i / 24, gy + 10 * s * math.sin(i * 0.9) - 6 * s)
    c.line_to(w, h); c.close_path(); g = cairo.LinearGradient(0, gy, 0, h); g.add_color_stop_rgb(0, 0.86, 0.75, 0.54); g.add_color_stop_rgb(1, 0.55, 0.43, 0.29); c.set_source(g); c.fill()
    for i in range(int(w / (30 * s))):                                # front plants
        x = r.uniform(0, w); e = abs(x / w - 0.5) * 2
        stem(c, x, gy + r.uniform(8, 30) * s, (38 + 190 * e ** 3) * s * r.uniform(0.7, 1.2), t, r.uniform(0, 6), r.choice(GREENS + [(0.85, 0.28, 0.3)]), s, r.choice(("grass", "leaf")))
    for f in fishes[1::2]: x, y, d = swim(f, t, w, h); fish(c, x, y, d, f["s"], f["k"], t, f["ph"])
    for i in range(16):                                               # bubble stream
        p = (t * 0.22 + i / 16) % 1; x = w * 0.8 + 14 * s * math.sin(p * 14 + i); rr = (3 + 5 * p + (i % 3)) * s
        c.arc(x, gy - p * gy, rr, 0, 6.29); c.set_source_rgba(1, 1, 1, 0.3); c.fill_preserve(); c.set_source_rgba(1, 1, 1, 0.6); c.set_line_width(1.5 * s); c.stroke()
    c.restore()

F_ROOM = school(4, 21, 12, (("gourami", 1.9, 0.3), ("gourami", 1.8, 0.5), ("platy", 1.5, 0.68), ("gold", 1.5, 0.45), ("platy", 1.4, 0.2)))
F_CLOSE = school(9, 46, 12, (("gourami", 2.0, 0.42), ("platy", 1.6, 0.66), ("gourami", 1.9, 0.6), ("gold", 1.6, 0.5), ("platy", 1.5, 0.35)))

# ---------------- scene: the office
NOTES = [(0.15, 265, 520, -0.09, "47 unread emails", (0.85, 0.2, 0.2)), (0.6, 810, 470, 0.07, "DEADLINE: TODAY", (0.9, 0.45, 0.05)),
         (1.0, 250, 730, 0.06, "Traffic: 2 hours", (0.8, 0.55, 0.0)), (1.4, 820, 690, -0.06, "Missed call (9)", (0.15, 0.45, 0.85)),
         (1.8, 262, 1130, -0.05, "Meeting in 5 min", (0.5, 0.25, 0.8)), (2.1, 835, 1110, 0.08, "URGENT!!!", (0.85, 0.1, 0.1)), (2.4, 540, 400, -0.02, "Bills due", (0.2, 0.5, 0.3))]
def office(c, t):
    calm = ease((t - S("follow")) / 1.2); sh = (1 - calm) * min(1, t / 0.5) * 9
    c.save(); z = 1.04 + 0.05 * t / TSW; c.translate(540 + sh * math.sin(t * 61), 960 + sh * math.cos(t * 47)); c.scale(z, z); c.translate(-540, -960)
    vgrad(c, -60, -60, W + 120, H + 120, (0, (0.62, 0.66, 0.7)), (0.7, (0.42, 0.45, 0.5)), (1, (0.25, 0.27, 0.3)))
    for x in (90, 620):                                               # harsh ceiling lights
        rrect(c, x, 60, 370, 40, 8); c.set_source_rgba(1, 1, 1, 0.9 if (int(t * 9) % 11) else 0.4); c.fill()
    c.arc(540, 640 - 90, 85, 0, 6.29); c.set_source_rgb(0.96, 0.96, 0.94); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(8); c.stroke()
    for sp, l, lw in ((1.1, 46, 9), (7.5, 66, 6)):
        a = min(t, S("follow")) * sp; c.set_line_width(lw); c.move_to(540, 550); c.line_to(540 + l * math.sin(a), 550 - l * math.cos(a)); c.stroke()
    kx = 540 + 10 * (1 - calm) * math.sin(t * 9); ky = 960
    R.draw_body(c, kx, ky, 190, SHIRT)
    talk = R.mouth_amt("cust", t)
    p = dict(t=t, look=0.7 * math.sin(t * 7) * (1 - calm), look_y=-0.4 * calm, brow=lerp(0.4, -0.7, calm), lid=max(lerp(0, 0.35, calm), R.blink(t, 0.7) * calm),
             pupil=lerp(0.65, 1.0, calm), twitch=1 - calm, mouth=talk * 1.35, smile=-0.7, squiggle=True); p["raise"] = 0.9
    R.draw_head(c, kx, ky, 190, R.CUST_SKIN, p, "cust")
    for sd in (-1, 1):                                                # hands on her head, dropping as the voice calms her
        hx = lerp(kx + sd * 178, kx + sd * 190, calm); hy = lerp(ky - 95 + 8 * math.sin(t * 23), 1392, calm)
        R.draw_arm(c, kx + sd * 70, 1245, lerp(kx + sd * 285, kx + sd * 190, calm), lerp(1130, 1330, calm), hx, hy, R.CUST_SKIN)
    c.set_source_rgb(0.5, 0.36, 0.24); c.rectangle(-60, 1400, W + 120, 45); c.fill(); c.set_source_rgb(0.34, 0.24, 0.16); c.rectangle(-60, 1445, W + 120, 600); c.fill()
    for x, n in ((120, 13), (955, 17)):                               # paper towers
        for i in range(n):
            o = 9 * math.sin(i * 2.3) + (1 - calm) * i * 0.8 * math.sin(t * 6 + x)
            c.rectangle(x - 95 + o, 1385 - i * 17, 190, 15); c.set_source_rgb(0.97, 0.97, 0.93) if i % 4 else c.set_source_rgb(0.95, 0.8, 0.45); c.fill_preserve(); c.set_source_rgb(0.4, 0.4, 0.4); c.set_line_width(2); c.stroke()
    rrect(c, 385, 1290, 310, 190, 14); c.set_source_rgb(0.2, 0.21, 0.24); c.fill(); rrect(c, 350, 1475, 380, 24, 10); c.set_source_rgb(0.3, 0.31, 0.34); c.fill()
    c.arc(540, 1385, 20, 0, 6.29); c.set_source_rgb(0.6, 0.62, 0.66); c.fill()
    for a, x, y, rot, s, col in NOTES:
        s = L(s)
        k = ease((t - a) / 0.16)
        if k <= 0: continue
        k *= 1 + 0.12 * max(0, 1 - (t - a) / 0.35)
        c.save(); c.translate(x, y + 7 * math.sin(t * 3 + x)); c.rotate(rot + (1 - calm) * 0.03 * math.sin(t * 19 + y)); c.scale(k, k)
        c.select_font_face("Archivo Black"); c.set_font_size(37); bw = c.text_extents(s).width + 92
        al = 1 - 0.65 * calm
        rrect(c, -bw / 2 + 5, -40, bw, 92, 24); c.set_source_rgba(0, 0, 0, 0.25 * al); c.fill()
        rrect(c, -bw / 2, -46, bw, 92, 24); c.set_source_rgba(1, 1, 1, al); c.fill()
        c.arc(-bw / 2 + 38, 0, 18, 0, 6.29); c.set_source_rgba(*col, al); c.fill()
        text(c, "!", -bw / 2 + 38, 0, 28, (1, 1, 1), a=al); text(c, s, 24, 0, 37, (0.1, 0.1, 0.12), "Archivo Black", a=al); c.restore()
    c.restore()
    c.set_source_rgba(0.02, 0.04, 0.12, 0.5 * calm); c.paint()

# ---------------- scene: the living room at night
TX, TY, TW, TH = 130, 560, 820, 450
def room_static():
    s = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H); c = cairo.Context(s)
    vgrad(c, 0, 0, W, 1380, (0, (0.06, 0.07, 0.14)), (1, (0.11, 0.12, 0.2)))
    vgrad(c, 0, 1380, W, H - 1380, (0, (0.2, 0.14, 0.12)), (1, (0.08, 0.06, 0.07)))
    c.set_source_rgba(0, 0, 0, 0.25); c.set_line_width(3)
    for i in range(-8, 18): c.move_to(540 + (i * 90 - 400) * 0.9, 1380); c.line_to(540 + (i * 90 - 400) * 2.2, H); c.stroke()
    vgrad(c, 0, 1362, W, 18, (0, (0.16, 0.17, 0.26)), (1, (0.1, 0.1, 0.17)))
    c.set_source_rgb(0.03, 0.05, 0.12); c.rectangle(640, 330, 330, 180); c.fill()                        # window + city lights
    r = random.Random(3)
    for i in range(8):
        bx = 645 + i * 40; bh = r.uniform(40, 130); c.set_source_rgb(0.07, 0.08, 0.16); c.rectangle(bx, 510 - bh, 38, bh); c.fill()
        for j in range(int(bh / 18)):
            for k in (8, 22):
                if r.random() < 0.5: c.set_source_rgba(1, 0.85, 0.5, 0.7); c.rectangle(bx + k, 510 - bh + 8 + j * 18, 7, 9); c.fill()
    c.arc(915, 375, 20, 0, 6.29); c.set_source_rgb(0.95, 0.94, 0.82); c.fill()
    c.set_source_rgb(0.2, 0.19, 0.25); c.set_line_width(12); c.rectangle(640, 330, 330, 180); c.move_to(805, 330); c.line_to(805, 510); c.stroke()
    for x, y, w, h in ((150, 345, 130, 165), (315, 375, 105, 105)):                                       # picture frames
        c.rectangle(x, y, w, h); c.set_source_rgb(0.17, 0.17, 0.25); c.fill_preserve(); c.set_source_rgb(0.28, 0.24, 0.22); c.set_line_width(9); c.stroke()
    glow(c, 540, 790, 900, (0.25, 0.75, 0.95), 0.5)
    c.rectangle(TX - 30, TY + TH + 14, TW + 60, 350); c.set_source_rgb(0.25, 0.16, 0.11); c.fill()         # cabinet
    for x in (TX - 10, TX + TW / 2 + 8):
        rrect(c, x, TY + TH + 45, TW / 2 + 2, 290, 8); c.set_source_rgb(0.31, 0.2, 0.14); c.fill_preserve(); c.set_source_rgb(0.17, 0.11, 0.08); c.set_line_width(4); c.stroke()
    c.set_source_rgb(0.75, 0.65, 0.45)
    for x in (TX + TW / 2 - 40, TX + TW / 2 + 30): rrect(c, x, TY + TH + 150, 10, 70, 5); c.fill()
    s.flush(); return s

def room(c, t, st):
    c.set_source_surface(st, 0, 0); c.paint()
    c.rectangle(TX - 12, TY - 24, TW + 24, TH + 38); c.set_source_rgb(0.04, 0.05, 0.07); c.fill()
    c.save(); c.translate(TX, TY); aquascape(c, t, TW, TH, 0.8, 21, F_ROOM); c.restore()
    vgrad(c, TX, TY, TW, 14, (0, (1, 1, 1, 0.95)), (1, (1, 1, 1, 0.1)))
    c.move_to(TX + 40, TY + 20); c.line_to(TX + 130, TY + 20); c.line_to(TX + 20, TY + 260); c.line_to(TX + 20, TY + 70); c.close_path(); c.set_source_rgba(1, 1, 1, 0.07); c.fill()
    c.save(); c.translate(540, 1520); c.scale(1, 0.22); glow(c, 0, 0, 620, (0.3, 0.85, 1), 0.34 + 0.04 * math.sin(t * 1.3)); c.restore()

def home(c, t, st):
    a = TSW; k = ease((t - a) / 8); z = lerp(1.0, 1.12, k)
    c.save(); c.translate(540, 960); c.scale(z, z); c.translate(-540, -960 + 30 * k)
    room(c, t, st)
    dl = 1 - ease((t - a - 1.6) / 1.4)                                # warm light from the front door, closing behind her
    if dl > 0:
        g = cairo.LinearGradient(-60, 0, 520, 0); g.add_color_stop_rgba(0, 1, 0.8, 0.45, 0.6 * dl); g.add_color_stop_rgba(1, 1, 0.8, 0.45, 0)
        c.set_source(g); c.rectangle(-60, 0, 600, H); c.fill()
    x, mv = R.walk_x(t, -230, 235, a + 0.5, 2.4); cy = 1040 - (abs(math.sin(t * 13)) * 9 if mv else 4 * math.sin(t * 1.6))
    R.draw_fullbody(c, x, cy, 135, SHIRT, t * 0.75, mv)
    sm = ease((t - S("home") - 1.8) / 2.2)
    p = dict(t=t, look=0.7, look_y=lerp(0.5, -0.5, sm), brow=lerp(-0.8, -0.5, sm), lid=max(lerp(0.45, 0.08, sm), R.blink(t, 0.7)), pupil=lerp(0.9, 1.25, sm), smile=lerp(-0.6, 0.9, sm)); p["raise"] = 0.7
    R.draw_head(c, x, cy, 135, R.CUST_SKIN, p, "cust")
    sy = cy + 205; sw = 22 * math.sin(t * 10) if mv else 0
    R.draw_arm(c, x - 38, sy, x - 70 - sw, sy + 105, x - 66 - sw, sy + 205, R.CUST_SKIN)
    R.draw_arm(c, x + 38, sy, x + 62 + sw, sy + 105, x + 66 + sw, sy + 200, R.CUST_SKIN)
    rrect(c, x + 8 + sw, sy + 215, 125, 95, 14); c.set_source_rgb(0.4, 0.26, 0.17); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(5); c.stroke()   # work bag
    c.arc(x + 70 + sw, sy + 216, 26, math.pi, 6.29); c.stroke()
    c.restore()

def close(c, t, t0, t1):
    z = lerp(1.0, 1.1, (t - t0) / max(1, t1 - t0))
    c.save(); c.translate(540, 1000); c.scale(z, z); c.translate(-540, -1000); aquascape(c, t, W, H, 1.75, 33, F_CLOSE); c.restore()

# fish that come to the glass to greet her
GREET = [(-330, 60, 78, "gourami"), (335, -20, 74, "platy"), (-250, 250, 60, "gold"), (270, 235, 82, "gourami"), (-370, -160, 46, "tetra"), (-300, -230, 42, "tetra"),
         (380, -210, 46, "tetra"), (320, -270, 42, "tetra"), (-120, 345, 44, "tetra"), (130, 360, 46, "tetra"), (-400, 400, 58, "platy"), (400, 390, 52, "gold")]
def glass(c, t, second):
    """From inside the tank, looking out at her."""
    vgrad(c, 0, 0, W, H, (0, (0.09, 0.09, 0.17)), (1, (0.13, 0.1, 0.13)))
    glow(c, 930, 560, 420, (1, 0.7, 0.35), 0.42)                      # lamp at home behind her
    c.move_to(865, 640); c.line_to(995, 640); c.line_to(965, 520); c.line_to(895, 520); c.close_path(); c.set_source_rgb(1, 0.82, 0.5); c.fill()
    c.set_source_rgb(0.25, 0.2, 0.2); c.set_line_width(10); c.move_to(930, 640); c.line_to(930, 1500); c.stroke()
    br = math.sin(t * 1.25); kx, ky, r = 540, 900 + 9 * br, 250
    R.draw_body(c, kx, ky, r, SHIRT)
    if second:
        sig = ease((t - S("peace") - 1.2) / 1.5); op = ease((t - S("needed") - 0.2) / 0.8)
        lid = lerp(0.2, 1.0, sig) * (1 - 0.85 * op); sm = lerp(0.6, 1.1, sig); ly = -0.1; arr = 1
    else:
        arr = ease((t - S("hi") - 0.4) / 2.6); sm = lerp(0.1, 1.1, arr); lid = lerp(0.32, 0.0, arr); ly = 0.15
    p = dict(t=t, look=0.35 * math.sin(t * 0.7), look_y=ly, brow=-0.6, lid=max(lid, R.blink(t, 0.7)), pupil=lerp(1.1, 1.45, arr), smile=sm, mouth=R.mouth_amt("cust", t) * 0.45); p["raise"] = 0.8
    R.draw_head(c, kx, ky, r, R.CUST_SKIN, p, "cust"); glow(c, kx + 120, ky - 40, 330, (1, 0.75, 0.45), 0.16)
    up = ease((t - S("come") + 0.2) / 0.7) if not second else 0      # she touches the glass
    if up > 0: R.draw_arm(c, 640, 1290, 800, 1330, lerp(830, 775, up), lerp(1500, 1180, up), R.CUST_SKIN)
    vgrad(c, 0, 0, W, H, (0, (0.2, 0.8, 0.95, 0.26)), (0.5, (0.1, 0.65, 0.85, 0.07)), (1, (0.02, 0.3, 0.45, 0.42)))   # the water between us
    for i in range(4):
        x = 150 + i * 260 + 50 * math.sin(t * 0.4 + i); g = cairo.LinearGradient(0, 0, 0, 1500); g.add_color_stop_rgba(0, 1, 1, 0.9, 0.1); g.add_color_stop_rgba(1, 1, 1, 0.9, 0)
        c.set_source(g); c.move_to(x, 0); c.line_to(x + 90, 0); c.line_to(x + 260, 1500); c.line_to(x, 1500); c.close_path(); c.fill()
    for i, (dx, dy, s, kd) in enumerate(GREET):
        a = 1 if second else ease((t - S("hi") - 0.5 - i * 0.14) / 2.2); sd = -1 if dx < 0 else 1
        x = kx + lerp(sd * 900, dx, a) + 26 * math.sin(t * 0.8 + i * 1.9); y = 900 + dy + 18 * math.sin(t * 1.1 + i * 2.3)
        fish(c, x, y, -sd, s, kd, t, i * 1.3)
    r_ = random.Random(6)
    for i in range(22):                                               # foreground plants frame the shot
        x = r_.choice((r_.uniform(-20, 250), r_.uniform(830, 1100))); e = min(1, abs(x - 540) / 540)
        stem(c, x, H + 20, 260 + 620 * e ** 3 * r_.uniform(0.6, 1.1), t, r_.uniform(0, 6), tuple(v * 0.8 for v in r_.choice(GREENS)), 2.0, r_.choice(("grass", "leaf")))
    for i in range(14):
        q = (t * 0.16 + i / 14) % 1; c.arc(110 + 24 * math.sin(q * 12 + i), H - q * H, 7 + 9 * q, 0, 6.29); c.set_source_rgba(1, 1, 1, 0.45); c.set_line_width(3); c.stroke()

WORRIES = [("emails", 0.7), ("traffic", 2.0), ("deadlines", 3.2), ("bills", 4.3)]
def sofa(c, t, st, t0, t1, final):
    z = lerp(1.22, 1.0, ease((t - t0) / max(1, t1 - t0))) if final else lerp(1.06, 1.16, (t - t0) / max(1, t1 - t0))
    c.save(); c.translate(540, 900); c.scale(z, z); c.translate(-540, -900)
    room(c, t, st)
    br = 4 * math.sin(t * 1.25); hx, hy, r = 540, 1215 + br, 122
    c.save(); c.translate(hx, hy + r + 70); c.scale(1, 0.8); c.arc(0, 40, 150, math.pi, 6.29); c.restore(); c.set_source_rgb(*[v * 0.75 for v in SHIRT]); c.fill_preserve(); c.set_source_rgb(*INK); c.set_line_width(6); c.stroke()
    R._hair_back(c, hx, hy, r, R.CUST_LOOK)                            # back of her head
    c.arc(hx, hy, r * 1.02, math.pi * 1.02, math.pi * 1.98); c.set_source_rgba(0.4, 0.9, 1, 0.55); c.set_line_width(7); c.stroke()   # rim light from the tank
    for dx in (-45, -10, 30, 60): c.set_source_rgba(0, 0, 0, 0.18); c.set_line_width(4); c.move_to(hx + dx * 0.5, hy - r * 0.95); c.curve_to(hx + dx, hy - 40, hx + dx * 1.3, hy + 40, hx + dx * 1.2, hy + 150); c.stroke()
    rrect(c, 60, 1370, 960, 700, 60); c.set_source_rgb(0.19, 0.22, 0.33); c.fill_preserve(); c.set_source_rgb(0.08, 0.09, 0.14); c.set_line_width(7); c.stroke()   # sofa back
    for x in (0, 900): rrect(c, x, 1450, 180, 600, 55); c.set_source_rgb(0.16, 0.19, 0.29); c.fill_preserve(); c.set_source_rgb(0.08, 0.09, 0.14); c.stroke()
    c.set_source_rgba(0.4, 0.9, 1, 0.4); c.set_line_width(6); c.move_to(120, 1373); c.line_to(960, 1373); c.stroke()
    if not final:
        for i, (w, d) in enumerate(WORRIES):                          # worries float up and pop like bubbles
            u = (t - S("wait") - d + 1.0) / 1.9
            if not 0 < u < 1.15: continue
            x = 540 + (-250, 250, -190, 210)[i] * ease(u) ; y = 1130 - 520 * u; rr = 92 * ease(u * 3)
            if u < 0.95:
                c.new_path(); c.arc(x, y, rr, 0, 6.29); c.set_source_rgba(0.75, 0.95, 1, 0.3); c.fill_preserve(); c.set_source_rgba(1, 1, 1, 0.85); c.set_line_width(5); c.stroke()
                c.new_path(); c.arc(x, y, rr * 0.78, 3.6, 4.4); c.set_line_width(7); c.stroke()
                if rr > 30 and not NO_TEXT: text(c, w, x, y, 34, (1, 1, 1), "Archivo Black", rr * 1.6)
            else:
                q = (u - 0.95) / 0.2; c.new_path(); c.set_source_rgba(1, 1, 1, 1 - q); c.set_line_width(6)
                for j in range(9): an = j * 0.698; c.move_to(x + math.cos(an) * (80 + 30 * q), y + math.sin(an) * (80 + 30 * q)); c.line_to(x + math.cos(an) * (105 + 50 * q), y + math.sin(an) * (105 + 50 * q)); c.stroke()
    c.restore()

def heart(c, t):
    """Heart-rate line that slows down while the study line is spoken."""
    a, b = S("study") + 0.3, S("study2") - 0.3; k = ease((t - a) / 0.4) * (1 - ease((t - b) / 0.3))
    if k <= 0 or NO_TEXT: return
    c.save(); c.translate(540, 730); c.scale(k, k)
    rrect(c, -480, -125, 960, 270, 30); c.set_source_rgba(0.02, 0.1, 0.16, 0.82); c.fill()
    c.save(); c.rectangle(-440, -120, 880, 200); c.clip(); c.set_source_rgb(0.3, 1, 0.65); c.set_line_width(8); c.set_line_join(cairo.LINE_JOIN_ROUND)
    dur = max(1, b - a); ph = lambda q: q * 1.9 - 0.5 * q * q / dur * 0.95       # beats per second easing down
    head = -440 + 880 * min(1, (t - a) / (dur * 0.85))
    x = -440; first = True
    while x <= head:
        q = (x + 440) / 880 * dur; f = ph(q * 1.0) % 1; y = 0
        for c0, wd, am in ((0.2, 0.05, -12), (0.34, 0.025, 20), (0.4, 0.035, -78), (0.47, 0.03, 34), (0.65, 0.07, -18)): y += am * math.exp(-((f - c0) / wd) ** 2)
        (c.move_to if first else c.line_to)(x, y - 10); first = False; x += 3
    c.stroke(); c.restore()
    text(c, "University of Exeter, Plymouth University, National Marine Aquarium (2015)", 0, 112, 26, (0.85, 0.95, 1), "Archivo Black", 890)
    c.restore()

def panel(c, t, tag, nxt, h):
    a, b = S(tag) + 0.3, S(nxt) - 0.3; k = ease((t - a) / 0.4) * (1 - ease((t - b) / 0.3))
    if k <= 0.01 or NO_TEXT: return False
    c.save(); c.translate(540, 605 + h / 2); c.scale(k, k); rrect(c, -480, -h / 2, 960, h, 30); c.set_source_rgba(0.02, 0.1, 0.16, 0.86); c.fill(); return True

F_MINI = school(5, 15, 5, (("gourami", 1.7, 0.35), ("platy", 1.5, 0.6), ("gold", 1.5, 0.48)))
def versus(c, t):
    """Live fish tank vs empty tank, each with a little face."""
    if not panel(c, t, "study2", "study3", 560): return
    on = ease((t - S("study2") - 2.2) / 0.8)
    for i, (x, lab) in enumerate(((-445, "LIVE FISH"), (25, "EMPTY TANK"))):
        c.rectangle(x - 6, -236, 432, 262); c.set_source_rgb(0.03, 0.04, 0.06); c.fill()
        c.save(); c.translate(x, -230)
        if i == 0: aquascape(c, t, 420, 250, 0.48, 21, F_MINI)
        else: vgrad(c, 0, 0, 420, 250, (0, (0.42, 0.47, 0.5)), (1, (0.27, 0.3, 0.33))); c.set_source_rgba(1, 1, 1, 0.1); c.move_to(40, 20); c.line_to(120, 20); c.line_to(60, 230); c.line_to(10, 230); c.close_path(); c.fill()
        c.restore()
        p = dict(t=t, look=0, look_y=-0.5, brow=-0.5 if i == 0 else 0.0, lid=max(lerp(0, 0.35, on) if i == 0 else 0.3, R.blink(t, 0.5 + i)), pupil=1.1, smile=lerp(0, 1, on) if i == 0 else -0.35); p["raise"] = 0.5
        R.draw_head(c, x + 70, 120, 56, R.CUST_SKIN, p, "cust")
        text(c, lab, x + 278, 90, 50, (1, 1, 1), maxw=230); text(c, "calmer" if i == 0 else "not as calm", x + 275, 152, 34, (0.4, 1, 0.65) if i == 0 else (0.75, 0.78, 0.8), "Archivo Black", 250, on)
    text(c, "State University of New York at Fredonia and partners (2019), 5 minutes per tank", 0, 248, 26, (0.85, 0.95, 1), "Archivo Black", 890); c.restore()

def owners(c, t):
    """100 little fish, 94 light up."""
    if not panel(c, t, "study3", "peace", 560): return
    n = 94 * ease((t - S("study3") - 0.8) / 2.6)
    for i in range(100):
        x = -410 + (i % 20) * 43; y = -215 + (i // 20) * 56; lit = i < n
        c.push_group(); fish(c, x, y + 3 * math.sin(t * 2 + i), 1, 16, ("platy", "gold", "gourami", "tetra")[i * 7 % 4], t, i); c.pop_group_to_source(); c.paint_with_alpha(1 if lit else 0.2)
    text(c, f"{int(round(n))} {'sa' if TL else 'out of'} 100", -0, 115, 92, (1, 0.87, 0.15))
    q = ease((t - E("study3") + 1.5) / 0.4)
    if q > 0: text(c, "Top benefit: relaxation", 0, 192, 44, (0.4, 1, 0.65), "Archivo Black", 890, q)
    text(c, "Kidd and Kidd, home aquarium owners survey (1999)", 0, 248, 26, (0.85, 0.95, 1), "Archivo Black", 890); c.restore()

def big_line(c, t):
    if NO_TEXT: return
    a = S("bring") + (E("bring") - S("bring")) * 0.45; k = ease((t - a) / 0.5)
    if k <= 0: return
    for s, y, fs, col, d in (("NOT JUST A TANK.", 300, 104, (1, 1, 1), 0), ("A LITTLE PEACE.", 455, 150, (1, 0.87, 0.15), 0.9)):
        q = ease((t - a - d) / 0.5); s = L(s)
        if q <= 0: continue
        c.select_font_face("Anton"); c.set_font_size(fs); te = c.text_extents(s)
        if te.width > 980: c.set_font_size(fs * 980 / te.width); te = c.text_extents(s)
        c.move_to(540 - te.width / 2 - te.x_bearing, y + 20 * (1 - q)); c.text_path(s)
        c.set_source_rgba(0, 0, 0, q); c.set_line_width(18); c.set_line_join(cairo.LINE_JOIN_ROUND); c.stroke_preserve(); c.set_source_rgba(*col, q); c.fill()

CUTS = [TSW, S("living") - 0.35, S("hi") - 0.5, S("wait") - 0.4, S("study") - 0.3, S("peace") - 0.35, S("bring") - 0.5, DUR + 9]
def shot(c, t, i, st):
    a, b = CUTS[i], CUTS[i + 1]
    if i == 0: home(c, t, st)
    elif i in (1, 4): close(c, t, a, b)
    elif i in (2, 5): glass(c, t, i == 5)
    elif i == 3: sofa(c, t, st, a, b, False)
    else: sofa(c, t, st, a, S("outro"), True)

def frame(c, t, st):
    c.set_source_rgb(0, 0, 0); c.paint()
    if t < TSW: office(c, t)
    else:
        i = max(j for j in range(7) if t >= CUTS[j]); shot(c, t, i, st)
        n = (t - CUTS[i + 1] + 0.5) / 0.5                             # soft cross-dissolve into the next shot
        if n > 0: c.push_group(); shot(c, t, i + 1, st); c.pop_group_to_source(); c.paint_with_alpha(ease(n))
    g = cairo.RadialGradient(540, 960, 600, 540, 960, 1250); g.add_color_stop_rgba(0, 0, 0, 0, 0); g.add_color_stop_rgba(1, 0, 0, 0, 0.4); c.set_source(g); c.paint()
    R.draw_wipe(c, t)
    if not (V.outro(c, t) if t >= TSW else False):
        if t < S("outro") - 0.7:
            if t < CUTS[6]: R.draw_title(c)
            V.card(c, t, S("study") - 0.1, S("study2") - 0.2, L("A UK STUDY FOUND"), L("Lower heart rate, better mood"), "1"); heart(c, t)
            V.card(c, t, S("study2") - 0.1, S("study3") - 0.2, L("JUST 5 MINUTES OF LIVE FISH"), L("More relaxed, less anxious"), "2"); versus(c, t)
            V.card(c, t, S("study3") - 0.1, S("peace") - 0.2, L("100 AQUARIUM OWNERS ASKED"), L("94 said it was good for them"), "3"); owners(c, t); big_line(c, t)
    if t < S("outro") - 0.2: R.draw_caption(c, t)

def main():
    R.load_logo(ASSETS + "/logo.png"); st = room_static(); surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H); proc = None
    if not ONLY:
        proc = subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgra", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-i", os.environ["AUDIO"],
                                 "-shortest", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", OUT], stdin=subprocess.PIPE)
    for f in ([int(float(x) * FPS) for x in ONLY.split(",")] if ONLY else range(int(DUR * FPS))):
        frame(cairo.Context(surf), f / FPS, st); surf.flush(); raw = bytes(surf.get_data())
        if ONLY: Image.frombuffer("RGBA", (W, H), raw, "raw", "BGRA", 0, 1).convert("RGB").resize((1080, 1920) if os.environ.get("FULL_FRAMES") else (360, 640)).save(f"fr_{f}.png")
        else: proc.stdin.write(raw)
    if proc: proc.stdin.close(); proc.wait()

if __name__ == "__main__":
    main()
