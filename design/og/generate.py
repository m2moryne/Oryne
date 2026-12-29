"""Share images (1200x630) for every page: a deep plum card with the page's title and one of the Blender illustrations.

Run from the repo root:  python design/og/generate.py
Needs: pip install pillow fonttools brotli
Writes apps/web/public/og/*.png, and the images for the docs and community sites to design/og/out/.
"""
import os
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
WEB = os.path.join(ROOT, 'apps', 'web')
OUT = os.path.join(WEB, 'public', 'og')
EXTRA = os.path.join(ROOT, 'design', 'og', 'out')
os.makedirs(OUT, exist_ok=True)
os.makedirs(EXTRA, exist_ok=True)

# Manrope is shipped as a variable woff2; Pillow needs a ttf.
woff = os.path.join(ROOT, 'node_modules', '@fontsource-variable', 'manrope', 'files', 'manrope-latin-wght-normal.woff2')
ttf = os.path.join(ROOT, 'design', 'og', 'manrope.ttf')
if not os.path.exists(ttf):
    font = TTFont(woff)
    font.flavor = None
    font.save(ttf)


def manrope(size, weight):
    f = ImageFont.truetype(ttf, size)
    try:
        f.set_variation_by_axes([weight])
    except Exception:
        pass
    return f


PLUM = (59, 35, 82)
CREAM = (255, 255, 255)
MUTED = (205, 195, 218)
ORANGE = (252, 119, 31)
art = {n: Image.open(os.path.join(WEB, 'src', 'assets', 'illustrations', f'{n}.webp')).convert('RGBA') for n in ['mandate', 'wallet', 'agent', 'network']}
mark = Image.open(os.path.join(WEB, 'public', 'brand', 'oryne-logo-512.png')).convert('RGBA')


def wrap(draw, text, font, width):
    lines, line = [], ''
    for word in text.split():
        test = f'{line} {word}'.strip()
        if draw.textlength(test, font=font) <= width:
            line = test
        else:
            lines.append(line)
            line = word
    lines.append(line)
    return lines


def card(name, title, kicker, picture, folder=OUT):
    img = Image.new('RGB', (1200, 630), PLUM)
    # a soft lighter pool behind the picture
    pool = Image.new('RGBA', (1200, 630), (0, 0, 0, 0))
    d = ImageDraw.Draw(pool)
    d.ellipse((560, 40, 1240, 700), fill=(120, 80, 160, 70))
    img.paste(pool, (0, 0), pool)
    pic = art[picture].resize((640, 480))
    img.paste(pic, (580, 75), pic)
    draw = ImageDraw.Draw(img)
    # brand row
    logo = mark.resize((44, 44))
    img.paste(logo, (72, 64), logo)
    draw.text((130, 70), 'Oryne', font=manrope(34, 700), fill=CREAM)
    draw.text((254, 78), kicker, font=manrope(24, 500), fill=MUTED)
    # title
    # The largest size at which the title fits in four lines.
    for size in (68, 62, 56, 52, 48):
        big = manrope(size, 700)
        lines = wrap(draw, title, big, 520)
        if len(lines) <= 4:
            break
    step = int(size * 1.17)
    y = 190 + max(0, 4 - len(lines)) * step // 2
    for line in lines:
        draw.text((72, y), line, font=big, fill=CREAM)
        y += step
    draw.rectangle((72, 566, 152, 570), fill=ORANGE)
    img.save(os.path.join(folder, f'{name}.png'), optimize=True)


pages = [
    ('home', 'Machines can now pay. Within your limits.', 'Pay', 'network'),
    ('how-it-works', 'Your agent gets a card. You keep the limits.', 'Pay', 'mandate'),
    ('product', 'A wallet for every agent, and a contract that keeps it honest.', 'Pay', 'agent'),
    ('pricing', 'Pay when your agents do.', 'Pay', 'wallet'),
    ('partners', 'Build the machine economy with us.', 'Pay', 'network'),
    ('security', 'Limits that hold even if we don’t.', 'Pay', 'mandate'),
    ('about', 'Wallets for software that pays.', 'Pay', 'wallet'),
    ('vision', 'An economy where software can pay.', 'Pay', 'network'),
    ('contact', 'Let’s build what comes next.', 'Pay', 'agent'),
    ('status', 'Is Oryne working?', 'Pay', 'mandate'),
]
for name, title, kicker, picture in pages:
    card(name, title, kicker, picture)
# The docs and the community are separate sites; their images are copied into those repos.
card('docs', 'Build with Oryne. SDKs, MCP and a merchant kit.', 'Docs', 'agent', EXTRA)
card('community', 'Builders of agents that pay.', 'Community', 'network', EXTRA)
print('wrote', len(pages) + 2, 'images')
