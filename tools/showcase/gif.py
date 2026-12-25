"""Кадры пути пользователя (capture.mts path) → docs/images/demo.gif; скриншоты — в сжатую палитру.

    .venv/bin/python tools/showcase/gif.py
"""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
FRAMES = sorted((ROOT / 'packages/engine/out/frames').glob('*.png'))
IMAGES = ROOT / 'docs/images'
WIDTH = 1200
HOLD_MS = {'start': 1600, 'agents': 1800, 'sheets': 3500}


def small(im: Image.Image, colors: int) -> Image.Image:
    return im.convert('RGB').quantize(colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)


if FRAMES:
    ims = []
    for f in FRAMES:
        im = Image.open(f).convert('RGB')
        ims.append(small(im.resize((WIDTH, round(im.height * WIDTH / im.width)), Image.LANCZOS), 128))
    ims[0].save(IMAGES / 'demo.gif', save_all=True, append_images=ims[1:], loop=0, optimize=True,
                duration=[HOLD_MS.get(f.stem.split('-', 1)[1], 2400) for f in FRAMES])
for f in IMAGES.glob('*.png'):
    im = Image.open(f)
    if im.mode != 'P':
        small(im, 256).save(f, optimize=True)
