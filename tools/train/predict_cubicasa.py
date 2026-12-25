"""Готовая модель стен (Yytsi/floorplan-to-3d-walls, U-Net ResNet-34 на CubiCasa5K, MIT) на настоящих планах.

Классы модели: 0 пол, 1 стена, 2 дверь, 3 окно. Вход — RGB, нормировка ImageNet, план вписан
в квадрат --size с полями цвета «среднее ImageNet» (так её учили, при 512).
Пишет те же два варианта, что predict_walls.py, чтобы мерить одной меркой (eval/agents.ts):
  <out>-mask/ — только стены (чёрные на белом), окна — тоже стеной (в конвейере окно — часть стены);
  <out>-over/ — оригинал, поверх которого стены закрашены чёрным.

    .venv/bin/python tools/train/predict_cubicasa.py [--size 512] [--out datasets/real-cc512]
"""

import argparse
import shutil
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from safetensors.torch import load_file

ROOT = Path(__file__).resolve().parents[2]
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--src', default='datasets/real-png')
    ap.add_argument('--size', type=int, default=512)
    ap.add_argument('--out', default=None)
    ap.add_argument('--model', default='models/cubicasa/best.safetensors')
    ap.add_argument('--windows-as-wall', type=int, default=1)
    args = ap.parse_args()
    out = args.out or f'datasets/real-cc{args.size}'

    import segmentation_models_pytorch as smp

    dev = torch.device('mps' if torch.backends.mps.is_available() else 'cpu')
    model = smp.Unet('resnet34', encoder_weights=None, classes=4)
    model.load_state_dict(load_file(str(ROOT / args.model)))
    model.to(dev).eval()
    src = ROOT / args.src
    outs = {k: ROOT / f'{out}-{k}' for k in ('mask', 'over', 'vis')}
    for k, o in outs.items():
        o.mkdir(parents=True, exist_ok=True)
        if k == 'vis':
            continue
        for f in ('gt.json', 'furniture-gt.json', 'openings-gt.json'):
            if (src / f).exists():
                shutil.copy(src / f, o / f)
        if (src / 'vlm-cache').exists():
            shutil.copytree(src / 'vlm-cache', o / 'vlm-cache', dirs_exist_ok=True)
    S = args.size
    colors = np.array([(240, 240, 235), (40, 40, 45), (230, 120, 50), (60, 150, 220)], dtype=np.uint8)
    for f in sorted(src.glob('*.png')):
        rgb = Image.open(f).convert('RGB')
        k = S / max(rgb.size)
        w, h = max(1, round(rgb.width * k)), max(1, round(rgb.height * k))
        small = np.asarray(rgb.resize((w, h), Image.BILINEAR), dtype=np.float32) / 255.0
        canvas = np.zeros((S, S, 3), dtype=np.float32)  # 0 в нормированном = среднее ImageNet
        y0, x0 = (S - h) // 2, (S - w) // 2
        canvas[y0:y0 + h, x0:x0 + w] = (small - MEAN) / STD
        with torch.no_grad():
            t = torch.from_numpy(canvas).permute(2, 0, 1)[None].to(dev)
            cls = model(t).argmax(1)[0, y0:y0 + h, x0:x0 + w].cpu().numpy().astype(np.uint8)
        Image.fromarray(colors[cls]).resize(rgb.size, Image.NEAREST).save(outs['vis'] / f.name)
        big = np.asarray(Image.fromarray(cls).resize(rgb.size, Image.NEAREST))
        walls = (big == 1) | ((big == 3) if args.windows_as_wall else False)
        Image.fromarray(np.where(walls, 0, 255).astype(np.uint8)).convert('RGB').save(outs['mask'] / f.name)
        over = np.asarray(rgb).copy()
        over[walls] = 0
        Image.fromarray(over).save(outs['over'] / f.name)
        share = [round(float((cls == i).mean()) * 100, 1) for i in range(4)]
        print(f.name, 'пол/стена/дверь/окно %:', share, flush=True)


if __name__ == '__main__':
    main()
