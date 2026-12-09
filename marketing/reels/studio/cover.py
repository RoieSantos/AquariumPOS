"""Reel cover (1080x1920 JPG): a full-size frame from the reel + big title text + logo.

Usage: python3 cover.py FRAME.png OUT.jpg "LINE 1" "LINE 2" "BANNER"
Get the frame by rendering one moment at full size, e.g.:
  FULL_FRAMES=1 SYNC=... AUDIO=... python3 render_glass.py x.mp4 22.0      -> fr_660.png
  (render2.py: FULL_FRAMES=1 FRAMES=660 SYNC=... AUDIO=... python3 render2.py x.mp4)
Pick a funny, readable moment (big reaction, the gag) - the top and bottom get darkened for the text.
"""
import os, sys
import cairo
from PIL import Image
import render as R

ASSETS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets")
W, H = 1080, 1920
frame, out, line1, line2, banner = sys.argv[1:6]
R.load_logo(ASSETS + "/logo.png")
img = Image.open(frame).convert("RGBA").resize((W, H))
surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
import numpy as np
np.ndarray((H, W, 4), np.uint8, surf.get_data())[:] = np.asarray(img)[..., [2, 1, 0, 3]]
surf.mark_dirty()
c = cairo.Context(surf)
for y0, y1, a0, a1 in ((0, 720, 0.85, 0.0), (1350, 1920, 0.0, 0.85)):
    g = cairo.LinearGradient(0, y0, 0, y1); g.add_color_stop_rgba(0, 0, 0, 0, a0); g.add_color_stop_rgba(1, 0, 0, 0, a1)
    c.set_source(g); c.rectangle(0, y0, W, y1 - y0); c.fill()

def big(text, y, size, fill, rot=-0.03, stroke=18):
    c.save(); c.select_font_face("Anton"); c.set_font_size(size); te = c.text_extents(text)
    while te.width > 1000:
        size -= 4; c.set_font_size(size); te = c.text_extents(text)
    c.translate(540, y); c.rotate(rot); c.move_to(-te.width / 2 - te.x_bearing, -te.height / 2 - te.y_bearing); c.text_path(text)
    c.set_source_rgb(0, 0, 0); c.set_line_width(stroke); c.set_line_join(cairo.LINE_JOIN_ROUND); c.stroke_preserve()
    c.set_source_rgb(*fill); c.fill(); c.restore()

big(line1, 330, 150, (1, 1, 1))
big(line2, 520, 210, (1, 0.87, 0.15), stroke=22)
c.select_font_face("Anton"); c.set_font_size(66); te = c.text_extents(banner)
while te.width > 900:
    c.set_font_size(c.get_font_matrix().xx - 3); te = c.text_extents(banner)
bw = te.width + 80
R.rrect(c, 540 - bw / 2, 1440, bw, 120, 60); c.set_source_rgb(0.85, 0.15, 0.15); c.fill()
c.move_to(540 - te.width / 2 - te.x_bearing, 1500 - te.height / 2 - te.y_bearing); c.set_source_rgb(1, 1, 1); c.show_text(banner)
sc = 220 / R.LOGO.get_width(); c.save(); c.translate(540, 1690); c.scale(sc, sc)
c.set_source_surface(R.LOGO, -R.LOGO.get_width() / 2, -R.LOGO.get_height() / 2); c.paint(); c.restore()
surf.flush()
Image.frombuffer("RGBA", (W, H), bytes(surf.get_data()), "raw", "BGRA", 0, 1).convert("RGB").save(out, quality=95)
print("cover:", out)
