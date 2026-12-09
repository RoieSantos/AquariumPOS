import cv2, numpy as np, sys
from PIL import Image
src, out, ang = sys.argv[1], sys.argv[2], float(sys.argv[3])
img = Image.open(src).convert("RGB").rotate(ang, resample=Image.BICUBIC, fillcolor=(235, 235, 235))
a = cv2.cvtColor(np.array(img), cv2.COLOR_RGB2BGR)
c = cv2.bilateralFilter(a, 7, 40, 40)
c = cv2.bilateralFilter(c, 7, 40, 40)
# light posterize (keeps detail)
q = (c // 20) * 20 + 10
q = cv2.addWeighted(c, 0.5, q.astype(np.uint8), 0.5, 0)
hsv = cv2.cvtColor(q, cv2.COLOR_BGR2HSV).astype(np.float32)
hsv[..., 1] = np.clip(hsv[..., 1] * 1.35, 0, 255)
q = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)
g = cv2.cvtColor(a, cv2.COLOR_BGR2GRAY); g = cv2.GaussianBlur(g, (3, 3), 0)
e = cv2.Canny(g, 60, 140)
e = cv2.dilate(e, np.ones((2, 2), np.uint8))
res = q.copy(); res[e > 0] = (res[e > 0] * 0.3).astype(np.uint8)
cv2.imwrite(out, res)
