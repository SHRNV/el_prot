"""Официальная модель CubiCasa5K (Kalervo et al. 2019, лицензия CC BY-NC 4.0 — только некоммерческое
использование) на настоящих планах. Учена на настоящих картинках планов (F1_original.png), не на перерисовке.

Выход сети — 44 канала: 21 тепловая карта углов, 12 классов помещений (2 — стена, 8 — ограждение),
11 значков (1 — окно, 2 — дверь). Вход — BGR, 2·x/255 − 1, размер кратен 64. Усреднение по 4 поворотам,
как в samples.ipynb авторов.
Пишет те же папки, что predict_cubicasa.py: <out>-mask, <out>-over, <out>-vis, и <out>-hint —
серая карта классов (0 пол, 1 стена, 2 окно, 3 дверь) для подсказок: eval/agents.ts --hints.

    .venv/bin/python -I tools/train/predict_cubicasa_official.py [--long 1024] [--weights models/cco-ft/best.pt]
"""

import argparse
import importlib.util
import shutil
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
MODEL_DIR = ROOT / 'models/cubicasa-official'


def load_model():
    spec = importlib.util.spec_from_file_location('hg', MODEL_DIR / 'hg_furukawa_original.py')
    hg = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(hg)
    m = hg.hg_furukawa_original(n_classes=51)
    m.conv4_ = torch.nn.Conv2d(256, 44, bias=True, kernel_size=1)
    m.upsample = torch.nn.ConvTranspose2d(44, 44, kernel_size=4, stride=4)
    c = torch.load(MODEL_DIR / 'w.pkl', map_location='cpu', weights_only=True)
    m.load_state_dict(c['model_state'])
    return m.eval()


def predict_dir(model, src: Path, out: str, long: int, tta: bool, dev, verbose: bool = True):
    """Предсказания модели для всех *.png из src: папки <out>-mask, -over, -vis, -hint."""
    outs = {k: ROOT / f'{out}-{k}' for k in ('mask', 'over', 'vis', 'hint')}
    for k, o in outs.items():
        o.mkdir(parents=True, exist_ok=True)
        if k in ('vis', 'hint'):
            continue
        for f in ('gt.json', 'furniture-gt.json', 'openings-gt.json'):
            if (src / f).exists():
                shutil.copy(src / f, o / f)
        if (src / 'vlm-cache').exists():
            shutil.copytree(src / 'vlm-cache', o / 'vlm-cache', dirs_exist_ok=True)
    colors = np.array([(240, 240, 235), (40, 40, 45), (60, 150, 220), (230, 120, 50)], dtype=np.uint8)
    for f in sorted(src.glob('*.png')):
        rgb = Image.open(f).convert('RGB')
        k = long / max(rgb.size) if long else 1.0
        w, h = max(1, round(rgb.width * k)), max(1, round(rgb.height * k))
        a = np.asarray(rgb.resize((w, h), Image.BILINEAR), dtype=np.float32)[:, :, ::-1]  # RGB → BGR
        a = 2 * (a / 255.0) - 1
        H2, W2 = -(-h // 64) * 64, -(-w // 64) * 64
        a = np.pad(a, ((0, H2 - h), (0, W2 - w), (0, 0)), constant_values=1.0)  # поля белые
        x = torch.from_numpy(np.ascontiguousarray(a)).permute(2, 0, 1)[None].to(dev)
        acc = None
        with torch.no_grad():
            for r in range(4 if tta else 1):
                p = model(torch.rot90(x, r, (2, 3)))
                p = torch.rot90(p, -r, (2, 3))[:, 21:]  # углы не нужны, поворачиваются иначе
                p = F.interpolate(p, size=(H2, W2), mode='bilinear', align_corners=False)
                acc = p if acc is None else acc + p
        rooms = acc[0, :12].argmax(0)[:h, :w].cpu().numpy()
        icons = acc[0, 12:].argmax(0)[:h, :w].cpu().numpy()
        cls = np.zeros((h, w), np.uint8)
        cls[(rooms == 2) | (rooms == 8)] = 1
        cls[icons == 1] = 2  # окно
        cls[icons == 2] = 3  # дверь
        Image.fromarray(colors[cls]).resize(rgb.size, Image.NEAREST).save(outs['vis'] / f.name)
        big = np.asarray(Image.fromarray(cls).resize(rgb.size, Image.NEAREST))
        Image.fromarray(big).save(outs['hint'] / f.name)  # карта классов для --hints в eval/agents.ts
        walls = (big == 1) | (big == 2)
        Image.fromarray(np.where(walls, 0, 255).astype(np.uint8)).convert('RGB').save(outs['mask'] / f.name)
        over = np.asarray(rgb).copy()
        over[walls] = 0
        Image.fromarray(over).save(outs['over'] / f.name)
        if verbose:
            share = [round(float((cls == i).mean()) * 100, 1) for i in range(4)]
            print(f.name, f'{w}x{h}', 'пол/стена/окно/дверь %:', share, flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--src', default='datasets/real-png')
    ap.add_argument('--long', type=int, default=1024, help='длинная сторона на входе сети; 0 — как есть')
    ap.add_argument('--out', default=None)
    ap.add_argument('--tta', type=int, default=1)
    ap.add_argument('--weights', default=None, help='дообученные веса (state_dict) вместо официальных')
    args = ap.parse_args()
    dev = torch.device('mps' if torch.backends.mps.is_available() else 'cpu')
    model = load_model()
    if args.weights:
        model.load_state_dict(torch.load(args.weights, map_location='cpu', weights_only=True))
    predict_dir(model.to(dev), ROOT / args.src, args.out or f'datasets/real-cco{args.long}', args.long, bool(args.tta), dev)

if __name__ == '__main__':
    main()
