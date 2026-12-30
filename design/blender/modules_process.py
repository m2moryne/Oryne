"""Turns the Blender renders of modules.py into the WebP tiles used on the Product page.

Each is cropped to its own content, centred in a 4:3 frame with the same margin, and faded at the edges so the soft
shadow does not end in a line.  Run from the repo root after rendering:
    python design/blender/modules_process.py <folder with the PNGs>
Writes apps/web/src/assets/modules/<name>.webp (800x600).
"""
import os
import sys

import numpy as np
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SRC = sys.argv[1]
OUT = os.path.join(ROOT, 'apps', 'web', 'src', 'assets', 'modules')
os.makedirs(OUT, exist_ok=True)

for name in ['wallet', 'mandates', 'approvals', 'receipts', 'integrations', 'merchant', 'directory', 'money']:
    im = Image.open(os.path.join(SRC, f'{name}.png')).convert('RGBA')
    x0, y0, x1, y1 = im.getchannel('A').point(lambda v: 255 if v > 110 else 0).getbbox()
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    w, h = (x1 - x0) * 1.14, (y1 - y0) * 1.14
    if w / h > 4 / 3:
        h = w * 3 / 4
    else:
        w = h * 4 / 3
    w, h = max(w, 620), max(h, 465)
    box = (int(cx - w / 2), int(cy - h / 2), int(cx + w / 2), int(cy + h / 2))
    frame = Image.new('RGBA', (box[2] - box[0], box[3] - box[1]), (0, 0, 0, 0))
    frame.paste(im.crop((max(0, box[0]), max(0, box[1]), min(im.width, box[2]), min(im.height, box[3]))), (max(0, -box[0]), max(0, -box[1])))
    arr = np.array(frame).astype(float)
    ramp = frame.width * 0.12
    xs, ys = np.arange(frame.width), np.arange(frame.height)
    fx = np.minimum(1, np.minimum(xs, frame.width - 1 - xs) / ramp)
    fy = np.minimum(1, np.minimum(ys, frame.height - 1 - ys) / ramp)
    arr[..., 3] *= np.clip(np.outer(fy, fx), 0, 1) ** 1.4
    out = Image.fromarray(arr.astype('uint8'), 'RGBA').resize((800, 600), Image.LANCZOS)
    out.save(os.path.join(OUT, f'{name}.webp'), 'WEBP', quality=88, method=6)
    print(name, out.size)
