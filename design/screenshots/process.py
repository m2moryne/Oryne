"""Turns the raw dashboard screenshots (design/screenshots/*-light.png, from scripts/screenshots.ts) into the web
images: the page content only, without the sidebar, trimmed to what is on it, as WebP.

Run from the repo root:  python design/screenshots/process.py
Writes apps/web/src/assets/screenshots/<name>.webp
"""
import glob
import os

from PIL import Image, ImageChops

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'apps', 'web', 'src', 'assets', 'screenshots')
os.makedirs(OUT, exist_ok=True)

SIDEBAR = 520   # px at 2x: the dark sidebar and its edge
MARGIN = 64
# Pages longer than the screen are cut where a panel ends (px at 2x, from the top).
CUT = {'3-agent': 1600}
NAMES = {'1-overview': 'overview', '2-agents': 'agents', '3-agent': 'mandate', '4-approvals': 'approvals', '5-activity': 'activity', '6-funds': 'funds', '7-connect': 'connect'}

for path in sorted(glob.glob(os.path.join(ROOT, 'design', 'screenshots', '*-light.png'))):
    key = os.path.basename(path).replace('-light.png', '')
    if key not in NAMES:
        continue
    page = Image.open(path).convert('RGB').crop((SIDEBAR, 0, 2880, CUT.get(key, 1800)))
    # What is on the page: everything that is not the white background.
    box = ImageChops.difference(page, Image.new('RGB', page.size, (255, 255, 255))).convert('L').point(lambda v: 255 if v > 6 else 0).getbbox()
    x0, y0, x1, y1 = box
    left, right = max(0, x0 - MARGIN), min(page.width, x1 + MARGIN)
    top, bottom = max(0, y0 - MARGIN), min(page.height, y1 + MARGIN)
    cropped = page.crop((left, top, right, bottom))
    width = min(1800, cropped.width)
    cropped = cropped.resize((width, round(cropped.height * width / cropped.width)), Image.LANCZOS)
    cropped.save(os.path.join(OUT, f'{NAMES[key]}.webp'), 'WEBP', quality=88, method=6)
    print(NAMES[key], cropped.size)
