"""Стены моделью на настоящих планах — для сравнения с нынешним конвейером (packages/engine/eval/agents.ts).

Для каждой картинки из --src пишет два варианта той же величины в отдельные папки:
  <out>-mask/  — только стены (чёрные на белом): чистая проверка модели;
  <out>-over/  — оригинал, поверх которого стены закрашены чёрным: рамы окон, двери и подписи
                 остаются — так модель и встроилась бы в конвейер.
Разметку (gt.json, furniture-gt.json, openings-gt.json) и кеш ответов модели зрения (vlm-cache)
копирует, чтобы оценка шла на тех же ответах, что и у нынешнего конвейера.

    .venv/bin/python tools/train/predict_walls.py [--src datasets/real-png] [--out datasets/real-walls] [--model models/walls/best.pt]
"""

import argparse
import math
import shutil
from pathlib import Path

import numpy as np
import torch
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
LONG = 1024


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--src', default='datasets/real-png')
    ap.add_argument('--out', default='datasets/real-walls')
    ap.add_argument('--model', default='models/walls/best.pt')
    args = ap.parse_args()

    import segmentation_models_pytorch as smp

    dev = torch.device('mps' if torch.backends.mps.is_available() else 'cpu')
    model = smp.Unet('resnet34', encoder_weights=None, classes=1)
    model.load_state_dict(torch.load(ROOT / args.model, map_location='cpu', weights_only=True))
    model.to(dev).eval()
    src = ROOT / args.src
    outs = {k: ROOT / f'{args.out}-{k}' for k in ('mask', 'over')}
    for o in outs.values():
        o.mkdir(parents=True, exist_ok=True)
        for f in ('gt.json', 'furniture-gt.json', 'openings-gt.json'):
            if (src / f).exists():
                shutil.copy(src / f, o / f)
        if (src / 'vlm-cache').exists():
            shutil.copytree(src / 'vlm-cache', o / 'vlm-cache', dirs_exist_ok=True)
    for f in sorted(src.glob('*.png')):
        rgb = Image.open(f).convert('RGB')
        g = rgb.convert('L')
        k = LONG / max(g.size)
        small = g.resize((max(1, round(g.width * k)), max(1, round(g.height * k))), Image.BILINEAR)
        a = (np.asarray(small, dtype=np.float32) / 255.0 - 0.45) / 0.226
        H, W = a.shape
        h2, w2 = math.ceil(H / 32) * 32, math.ceil(W / 32) * 32
        a = np.pad(a, ((0, h2 - H), (0, w2 - W)), constant_values=(1.0 - 0.45) / 0.226)
        with torch.no_grad():
            p = torch.sigmoid(model(torch.from_numpy(a)[None, None].repeat(1, 3, 1, 1).to(dev)))[0, 0, :H, :W].cpu().numpy()
        prob = Image.fromarray((p * 255).astype(np.uint8)).resize(g.size, Image.BILINEAR)
        walls = np.asarray(prob) > 127
        mask = np.where(walls, 0, 255).astype(np.uint8)
        Image.fromarray(mask).convert('RGB').save(outs['mask'] / f.name)
        over = np.asarray(rgb).copy()
        over[walls] = 0
        Image.fromarray(over).save(outs['over'] / f.name)
        print(f.name, f'стены {walls.mean() * 100:.1f}%', flush=True)


if __name__ == '__main__':
    main()
