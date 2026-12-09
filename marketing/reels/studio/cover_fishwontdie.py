"""Cover for the 'which fish won't die' reel: WHY YOUR FISH KEEP DYING. Usage: python3 cover_fishwontdie.py OUT.jpg"""
import os, sys, math
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
os.environ.setdefault("SYNC", HERE + "/reels/fishwontdie/build/sync.json"); os.environ.setdefault("AUDIO", HERE + "/reels/fishwontdie/build/track.wav")
os.environ.setdefault("TANK_PHOTO", "")   # this cover uses the drawn monster tank (approved look)
OUTFILE = sys.argv[1] if len(sys.argv) > 1 else "cover.jpg"
sys.argv = ["render2.py", "/tmp/unused.mp4"]
import render2 as V
import render as R
import cairo
from PIL import Image
W, H = 1080, 1920
R.load_logo(HERE + "/assets/logo.png")
room = V.static_room(); layers = V.tank_layers()
t = V.S("know") + 0.9
surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H); c = cairo.Context(surf)
c.save(); s, cx, cy = 1.25, 550, 1040
c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx, -cy)
c.set_source_surface(room, 0, 0); c.paint(); V.room_small_tanks(c, t); V.draw_tank(c, t, layers)
# custom expressions: furious owner, shocked customer
orig_draw_head = R.draw_head
def head(c2, x, y, r, skin, p, kind):
    p = dict(p)
    if kind == "own":
        p.update(look=0.0, brow=1.0, lid=0.0, pupil=0.6, smile=-0.5, mouth=0.9, twitch=0)
    else:
        p.update(look=-0.5, raise_=1.3, brow=-0.4, pupil=0.7, lid=0, mouth=0.6, smile=0)
        p["raise"] = p.pop("raise_")
    orig_draw_head(c2, x, y, r, skin, p, kind)
R.draw_head = head
V.room_chars(c, t)
c.restore()
# top + bottom shading for text contrast
for y0, y1, a0, a1 in ((0, 700, 0.85, 0.0), (1350, 1920, 0.0, 0.85)):
    g = cairo.LinearGradient(0, y0, 0, y1); g.add_color_stop_rgba(0, 0, 0, 0, a0); g.add_color_stop_rgba(1, 0, 0, 0, a1)
    c.set_source(g); c.rectangle(0, y0, W, y1 - y0); c.fill()
def big(text, y, size, fill, rot=0.0, stroke=18):
    c.save(); c.select_font_face("Anton"); c.set_font_size(size); te = c.text_extents(text)
    while te.width > 1000:
        size -= 4; c.set_font_size(size); te = c.text_extents(text)
    c.translate(540, y); c.rotate(rot)
    c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.text_path(text)
    c.set_source_rgb(0, 0, 0); c.set_line_width(stroke); c.set_line_join(cairo.LINE_JOIN_ROUND); c.stroke_preserve()
    c.set_source_rgb(*fill); c.fill(); c.restore()
big("WHY YOUR FISH", 360, 150, (1, 1, 1), -0.03)
big("KEEP DYING", 540, 200, (1, 0.87, 0.15), -0.03, 22)
# bottom hook pill
c.select_font_face("Anton"); c.set_font_size(70); txt = "THE #1 MISTAKE FISHKEEPERS MAKE"
te = c.text_extents(txt)
while te.width > 900:
    c.set_font_size(c.get_font_matrix().xx - 3); te = c.text_extents(txt)
bw = te.width + 80; R.rrect(c, 540 - bw / 2, 1440, bw, 120, 60); c.set_source_rgb(0.85, 0.15, 0.15); c.fill()
c.move_to(540 - te.width / 2 - te.x_bearing, 1500 - te.height / 2 - te.y_bearing); c.set_source_rgb(1, 1, 1); c.show_text(txt)
# logo badge
lw = 220; sc = lw / R.LOGO.get_width(); c.save(); c.translate(540, 1690); c.scale(sc, sc)
c.set_source_surface(R.LOGO, -R.LOGO.get_width() / 2, -R.LOGO.get_height() / 2); c.paint(); c.restore()
surf.flush()
img = Image.frombuffer("RGBA", (W, H), bytes(surf.get_data()), "raw", "BGRA", 0, 1).convert("RGB")
img.save(OUTFILE, quality=95)
print("ok")
