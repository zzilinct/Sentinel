"""The dark inside of the still masks (web/assets/img/masks), to match the live ones (scripts/mask3d/lining.js).

The renders have clear eyes and mouths. Every clear part the mask closes in on all sides is laid on the same dark the live
masks have inside; the outline, and everything outside it, stays as it was rendered. Run once after the masks are rendered
again (masks.py --web); a picture that is done already is left alone.

    python scripts/mask3d/stills.py
"""
import pathlib
from PIL import Image, ImageChops, ImageDraw, ImageFilter

MASKS = pathlib.Path(__file__).resolve().parents[2] / 'web' / 'assets' / 'img' / 'masks'
DARK = (0x0a, 0x08, 0x06)   # mask3d.src.js DARK

for file in sorted(MASKS.glob('*.webp')):
    im = Image.open(file).convert('RGBA')
    # What the page shows round the mask: everything not solid that the picture's edge reaches. The rest is mask or inside.
    solid = im.getchannel('A').point(lambda a: 255 if a >= 128 else 0)
    big = Image.new('L', (im.width + 2, im.height + 2), 0)
    big.paste(solid, (1, 1))
    ImageDraw.floodfill(big, (0, 0), 128)
    outside = big.crop((1, 1, im.width + 1, im.height + 1)).point(lambda v: 255 if v == 128 else 0)
    inside = ImageChops.invert(ImageChops.lighter(outside, solid))
    if not inside.getbbox():
        print(f'{file.name}: done already')
        continue
    # Grown by two pixels, so the openings' own soft edges lie on the dark too, but never out over the outline.
    near = ImageChops.subtract(inside.filter(ImageFilter.MaxFilter(5)), outside.filter(ImageFilter.MaxFilter(5)))
    under = Image.new('RGBA', im.size, DARK + (0,))
    under.putalpha(ImageChops.lighter(near, inside))
    before = file.stat().st_size
    Image.alpha_composite(under, im).save(file, 'WEBP', quality=88, method=6, alpha_quality=100)
    print(f'{file.name}: {before} to {file.stat().st_size} bytes')
