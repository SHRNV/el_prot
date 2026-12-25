"""Обучение сегментации стен на датасете планировок (datasets/web/manifest.jsonl).

Сеть — U-Net с предобученной на ImageNet основой ResNet-34 (segmentation-models-pytorch): дообучать
готовую надёжнее, чем учить с нуля. Выход — одна маска «стена / не стена».

Данные — строки каталога с маской стен, части train (обучение) и val (проверка); test не трогаем:
  * неполные маски стен (partial) — не берём;
  * приблизительные (auto: растровые стены Эталона и домов) — с весом потерь 0,3;
  * выборка по группам, чтобы 30 тыс. приблизительных домов не задавили квартиры: перерисовки в
    «трудных» стилях 40%, точные 30%, приблизительные квартиры 12%, приблизительные дома 18%
    (в приблизительных масках найдены не все перегородки — больше их брать вредно).
Картинка — в градациях серого, длинная сторона приводится к 1024 px, случайный кусок 512×512;
аугментации — повороты на 90°, отражения, яркость/контраст, шум и размытие (как на сканах).
Потери — BCE + Dice. Каждые --val-every шагов — IoU стен на проверочной части; лучшая модель —
models/walls/best.pt, журнал — models/walls/log.jsonl.

    .venv/bin/python tools/train/walls.py [--hours 7] [--batch 8] [--val-every 500] [--smoke]
    sh tools/train/run_walls.sh 7      # на ночь: с перезапуском после сбоя

--smoke — пробный прогон: 60 шагов и короткая проверка, замер скорости и памяти.
При каждой проверке пишется контрольная точка last.pt; повторный запуск продолжает с неё
(--until задаёт общий срок, чтобы перезапуск его не сдвигал).
"""

import argparse
import json
import math
import random
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image, ImageFilter
from torch.utils.data import DataLoader, Dataset, WeightedRandomSampler

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / 'datasets/web'
OUT = ROOT / 'models/walls'
LONG = 1024
CROP = 512


def kind(r: dict) -> str:
    """Группа выборки строки каталога."""
    if r['site'] == 'synth':
        return 'synth'
    if 'walls' in (r.get('auto') or []):
        return 'auto-house' if r['object'] == 'house' else 'auto-apartment'
    return 'precise'


SHARE = {'synth': 0.40, 'precise': 0.30, 'auto-apartment': 0.12, 'auto-house': 0.18}
LOSS_WEIGHT = {'synth': 1.0, 'precise': 1.0, 'auto-apartment': 0.3, 'auto-house': 0.3}


def rows(split: str) -> list:
    out = []
    for line in open(WEB / 'manifest.jsonl', encoding='utf8'):
        r = json.loads(line)
        if r.get('split') != split or 'walls' not in r['masks'] or 'walls' in r['partial']:
            continue
        r['kind'] = kind(r)
        out.append(r)
    return out


def load(r: dict):
    """Картинка (серая) и маска стен, длинная сторона — LONG."""
    img = Image.open(WEB / r['image']).convert('L')
    m = Image.open(WEB / r['masks']['walls']).convert('L')
    if m.size != img.size:
        m = m.resize(img.size, Image.NEAREST)
    k = LONG / max(img.size)
    size = (max(1, round(img.width * k)), max(1, round(img.height * k)))
    img = img.resize(size, Image.BILINEAR)
    m = m.resize(size, Image.NEAREST)
    return img, m


class Train(Dataset):
    def __init__(self, items: list):
        self.items = items

    def __len__(self):
        return len(self.items)

    def __getitem__(self, i):
        r = self.items[i]
        img, m = load(r)
        if random.random() < 0.3:
            img = img.filter(ImageFilter.GaussianBlur(random.uniform(0.3, 1.2)))
        a = np.asarray(img, dtype=np.float32) / 255.0
        y = (np.asarray(m) < 128).astype(np.float32)  # маски — чёрное на белом
        # Случайный кусок CROP×CROP; поле дополняем белым (бумага), стены — нулём.
        H, W = a.shape
        ph, pw = max(0, CROP - H), max(0, CROP - W)
        if ph or pw:
            a = np.pad(a, ((0, ph), (0, pw)), constant_values=1.0)
            y = np.pad(y, ((0, ph), (0, pw)), constant_values=0.0)
            H, W = a.shape
        # Чаще берём куски, где есть стены.
        for _ in range(5):
            y0, x0 = random.randint(0, H - CROP), random.randint(0, W - CROP)
            if y[y0:y0 + CROP, x0:x0 + CROP].mean() > 0.01:
                break
        a, y = a[y0:y0 + CROP, x0:x0 + CROP], y[y0:y0 + CROP, x0:x0 + CROP]
        k = random.randint(0, 3)
        a, y = np.rot90(a, k), np.rot90(y, k)
        if random.random() < 0.5:
            a, y = a[:, ::-1], y[:, ::-1]
        # Яркость/контраст и шум.
        a = (a - 0.5) * random.uniform(0.7, 1.3) + 0.5 + random.uniform(-0.1, 0.1)
        if random.random() < 0.4:
            a = a + np.random.normal(0, random.uniform(0.01, 0.06), a.shape)
        a = np.clip(a, 0, 1).astype(np.float32)
        x = torch.from_numpy(np.ascontiguousarray(a))[None].repeat(3, 1, 1)
        x = (x - 0.45) / 0.226
        return x, torch.from_numpy(np.ascontiguousarray(y))[None], torch.tensor(LOSS_WEIGHT[r['kind']])


def val_items(items: list, n: int) -> list:
    """Проверочная выборка: точные и перерисовки (на них и меряем), детерминированно."""
    good = [r for r in items if r['kind'] in ('precise', 'synth')]
    random.Random(0).shuffle(good)
    return good[:n]


@torch.no_grad()
def evaluate(model, items: list, dev) -> dict:
    model.eval()
    inter = union = 0.0
    by = {}
    for r in items:
        img, m = load(r)
        a = (np.asarray(img, dtype=np.float32) / 255.0 - 0.45) / 0.226
        y = np.asarray(m) < 128
        H, W = a.shape
        h2, w2 = math.ceil(H / 32) * 32, math.ceil(W / 32) * 32
        a = np.pad(a, ((0, h2 - H), (0, w2 - W)), constant_values=(1.0 - 0.45) / 0.226)
        x = torch.from_numpy(a)[None, None].repeat(1, 3, 1, 1).to(dev)
        p = (torch.sigmoid(model(x))[0, 0, :H, :W] > 0.5).cpu().numpy()
        i, u = float((p & y).sum()), float((p | y).sum())
        inter += i
        union += u
        s = by.setdefault(r['style'], [0.0, 0.0])
        s[0] += i
        s[1] += u
    model.train()
    return {'iou': inter / max(union, 1), 'byStyle': {k: round(v[0] / max(v[1], 1), 4) for k, v in by.items()}}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--hours', type=float, default=7.0)
    ap.add_argument('--batch', type=int, default=8)
    ap.add_argument('--val-every', type=int, default=500)
    ap.add_argument('--val-n', type=int, default=300)
    ap.add_argument('--lr', type=float, default=3e-4)
    ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--smoke', action='store_true')
    ap.add_argument('--until', type=float, default=0, help='закончить в этот момент (unix-время) — для перезапусков')
    ap.add_argument('--out', default='', help='папка модели вместо models/walls')
    args = ap.parse_args()

    import segmentation_models_pytorch as smp

    dev = torch.device('mps' if torch.backends.mps.is_available() else 'cpu')
    train, val = rows('train'), rows('val')
    counts = {}
    for r in train:
        counts[r['kind']] = counts.get(r['kind'], 0) + 1
    print('обучение:', counts, '| проверка:', len(val))
    weights = [SHARE[r['kind']] / counts[r['kind']] for r in train]
    epoch = 200 if args.smoke else 4000
    sampler = WeightedRandomSampler(weights, num_samples=epoch, replacement=True)
    loader = DataLoader(Train(train), batch_size=args.batch, sampler=sampler, num_workers=args.workers,
                        persistent_workers=args.workers > 0, drop_last=True)
    vitems = val_items(val, 20 if args.smoke else args.val_n)

    model = smp.Unet('resnet34', encoder_weights='imagenet', classes=1).to(dev)
    dice = smp.losses.DiceLoss('binary', from_logits=True)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    out = Path(args.out) if args.out else OUT
    out.mkdir(parents=True, exist_ok=True)
    deadline = args.until if args.until else time.time() + (0.25 if args.smoke else args.hours) * 3600
    # Шагов всего — оценка по скорости ~2,2 шага/с (для спуска скорости обучения); при продолжении
    # берётся из контрольной точки.
    total = 60 if args.smoke else max(200, int((deadline - time.time()) * 2.2))
    best, step = -1.0, 0
    ckpt = out / 'last.pt'
    if ckpt.exists() and not args.smoke:
        c = torch.load(ckpt, map_location=dev, weights_only=True)
        model.load_state_dict(c['model'])
        opt.load_state_dict(c['opt'])
        best, step, total = c['best'], c['step'], c['total']
        print(f'продолжаем с шага {step} (лучшая IoU {best:.4f})', flush=True)

    def lr_at(s: int) -> float:
        """Разогрев 3% шагов, затем косинусный спуск до 2% от начальной скорости."""
        warm = max(1, int(total * 0.03))
        if s < warm:
            return args.lr * (s + 1) / warm
        p = min(1.0, (s - warm) / max(1, total - warm))
        return args.lr * (0.02 + 0.98 * 0.5 * (1 + math.cos(math.pi * p)))

    log = open(out / ('smoke.jsonl' if args.smoke else 'log.jsonl'), 'a', encoding='utf8')
    t0, s0 = time.time(), step
    while time.time() < deadline:
        for x, y, w in loader:
            for g in opt.param_groups:
                g['lr'] = lr_at(step)
            x, y, w = x.to(dev), y.to(dev), w.to(dev)
            logits = model(x)
            bce = F.binary_cross_entropy_with_logits(logits, y, reduction='none').mean(dim=(1, 2, 3))
            loss = (bce * w).mean() + dice(logits, y)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            step += 1
            if step % 100 == 0 or (args.smoke and step % 20 == 0):
                rate = (step - s0) / (time.time() - t0)
                print(f'шаг {step}  потери {loss.item():.4f}  {rate:.2f} шаг/с', flush=True)
            last = args.smoke and step >= 60
            if step % args.val_every == 0 or last or time.time() >= deadline:
                res = evaluate(model, vitems, dev)
                rec = {'step': step, 'loss': round(loss.item(), 4), 'at': time.strftime('%H:%M'), **res}
                print('проверка:', json.dumps(rec, ensure_ascii=False), flush=True)
                log.write(json.dumps(rec, ensure_ascii=False) + '\n')
                log.flush()
                if last:
                    if dev.type == 'mps':
                        print(f'память MPS: {torch.mps.driver_allocated_memory() / 2**30:.1f} ГБ')
                    return
                if res['iou'] > best:
                    best = res['iou']
                    torch.save(model.state_dict(), out / 'best.pt')
                # Контрольная точка: после сбоя запуск продолжит с неё (сначала во временный файл).
                torch.save({'model': model.state_dict(), 'opt': opt.state_dict(), 'best': best, 'step': step, 'total': total}, out / 'last.tmp')
                (out / 'last.tmp').replace(ckpt)
            if time.time() >= deadline:
                break
    print(f'готово: шагов {step}, лучшая IoU {best:.4f}', flush=True)


if __name__ == '__main__':
    main()
