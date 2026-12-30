"""Turns the OryneAI renders of modules.py into the picture at the top of its chat panel and its icon.

They are shown small, so they are cropped close; the picture's soft shadow fades out before the crop.
    ONLY=assistant,assistant-icon blender -b -P design/blender/modules.py -- <dir> 128
    python design/blender/assistant_process.py <dir> [the docs repository's src/assets]
Writes oryne-ai.webp and oryne-ai-icon.webp to apps/web/src/assets and any other folder given.
"""
import os
import sys

import numpy as np
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
im = Image.open(os.path.join(sys.argv[1], 'assistant.png')).convert('RGBA')
arr = np.array(im).astype(float)
solid = arr[..., 3] > 250  # the character and the book; the shadow is see-through
ys, xs = np.where(solid)
x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
pad = 70
yy, xx = np.mgrid[0:im.height, 0:im.width]
side = np.maximum.reduce([x0 + 90 - xx, xx - x1 + 90, np.zeros_like(xx)]) / (pad + 90)
below = np.maximum(yy - y1, 0) / pad
fade = np.clip(1 - np.hypot(side, below), 0, 1)
fade = fade * fade * (3 - 2 * fade)
# Above the book there is only faint shadow behind the head: leave it out towards the top.
fade *= np.clip((yy - y0) / ((y1 - y0) * 0.75), 0, 1)
arr[..., 3] = np.where(arr[..., 3] > 200, arr[..., 3], arr[..., 3] * fade)
out = Image.fromarray(arr.astype('uint8'), 'RGBA').crop((x0 - pad, y0 - 6, x1 + pad, min(im.height, y1 + pad)))
out = out.resize((520, round(520 * out.height / out.width)), Image.LANCZOS)

icon = Image.open(os.path.join(sys.argv[1], 'assistant-icon.png')).convert('RGBA')
icon = icon.crop(icon.getbbox())
size = max(icon.size) + 8
square = Image.new('RGBA', (size, size))
square.alpha_composite(icon, ((size - icon.width) // 2, (size - icon.height) // 2))
square = square.resize((120, 120), Image.LANCZOS)

for folder in [os.path.join(ROOT, 'apps', 'web', 'src', 'assets'), *sys.argv[2:]]:
    for name, picture in (('oryne-ai', out), ('oryne-ai-icon', square)):
        path = os.path.join(folder, f'{name}.webp')
        picture.save(path, 'WEBP', quality=88, method=6)
        print(path, picture.size, os.path.getsize(path))
