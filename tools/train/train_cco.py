"""Дообучение официальной модели CubiCasa5K (лицензия CC BY-NC 4.0) на наших планировках, отбор — по
настоящим планам (datasets/real-dev), а не по «похожей» проверке: на ней первая модель стен выглядела
хорошо и провалилась на настоящих.

Что учим. Из 44 выходов сети нам нужны стены (классы помещений 2 и 8) и окна (значок 1) — они идут
в подсказки и варианты геометрии (eval/agents.ts --select). Учим только решение «стена / не стена»
и «окно / не окно»; остальное (какой тип помещения, другие значки) держим возле исходной модели —
дистилляцией к замороженной копии, чтобы не разучить то, что она умела (её учили на 5 тыс. настоящих
финских планов, у нас столько точной разметки нет).

Данные — строки каталога с маской стен (не partial), только split=train; группы набора оценки
(split=eval) и test не берём:
  * перерисовки в «трудных» стилях (synth) и точные (по слоям чертежа) — метка как есть;
  * приблизительные (auto: стены найдены нашим растровым разбором, перегородки найдены не все) —
    метка «стена» = наша маска ИЛИ стена по исходной модели, вес 0,5: учим недостающие стены,
    не уча пропускать перегородки.
Нормализация BatchNorm заморожена (батч мал, домен другой), скорость маленькая, спуск по времени.

Каждые --eval-min минут: предсказание на real-dev (1024 и 1536 по длинной стороне, 4 поворота), затем
eval/agents.ts --select с вариантами новой модели — число найденных помещений (сборка). Лучший снимок —
models/cco-ft/best.pt; журнал models/cco-ft/log.jsonl. Шаг 0 — исходная модель (точка отсчёта).

    .venv/bin/python tools/train/train_cco.py --smoke         # пробный прогон: скорость и память
    sh tools/train/run_cco.sh 6                               # на ночь, с перезапуском после сбоя
"""

import argparse
import importlib.util
import io
import json
import math
import os
import random
import re
import subprocess
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image, ImageFilter
from torch.utils.data import DataLoader, Dataset, WeightedRandomSampler

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / 'datasets/web'
CROP = 512
WALL = [2, 8]  # стена и ограждение среди 12 классов помещений
NOT_WALL = [i for i in range(12) if i not in WALL]
WIN = 1  # окно среди 11 значков
NOT_WIN = [i for i in range(11) if i != WIN]

spec = importlib.util.spec_from_file_location('pco', ROOT / 'tools/train/predict_cubicasa_official.py')
pco = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pco)


def kind(r: dict) -> str:
    if r['site'] == 'synth':
        return 'synth'
    if 'walls' in (r.get('auto') or []):
        return 'auto-house' if r['object'] == 'house' else 'auto-apartment'
    return 'precise'


SHARE = {'synth': 0.30, 'precise': 0.20, 'auto-house': 0.32, 'auto-apartment': 0.18}
WEIGHT = {'synth': 1.0, 'precise': 1.0, 'auto-house': 0.5, 'auto-apartment': 0.5}


def rows() -> list:
    out = []
    for line in open(WEB / 'manifest.jsonl', encoding='utf8'):
        r = json.loads(line)
        if r.get('split') != 'train' or 'walls' not in r['masks'] or 'walls' in r['partial']:
            continue
        r['kind'] = kind(r)
        out.append(r)
    return out


def mask(path: str, size) -> np.ndarray:
    m = Image.open(WEB / path).convert('L')
    if m.size != size:
        m = m.resize(size, Image.NEAREST)
    return m


class Train(Dataset):
    def __init__(self, items: list):
        self.items = items

    def __len__(self):
        return len(self.items)

    def __getitem__(self, i):
        r = self.items[i]
        img = Image.open(WEB / r['image']).convert('RGB')
        wall = mask(r['masks']['walls'], img.size)
        has_win = 'windows' in r['masks'] and 'windows' not in r['partial']
        win = mask(r['masks']['windows'], img.size) if has_win else None
        # Масштаб как при предсказании (длинная сторона 1024–1536) с запасом.
        k = random.uniform(700, 1700) / max(img.size)
        size = (max(1, round(img.width * k)), max(1, round(img.height * k)))
        img = img.resize(size, Image.BILINEAR)
        wall = wall.resize(size, Image.NEAREST)
        win = win.resize(size, Image.NEAREST) if win else None
        if random.random() < 0.25:
            img = img.filter(ImageFilter.GaussianBlur(random.uniform(0.3, 1.0)))
        if random.random() < 0.3:
            buf = io.BytesIO()
            img.save(buf, 'JPEG', quality=random.randint(35, 85))
            img = Image.open(io.BytesIO(buf.getvalue())).convert('RGB')
        if random.random() < 0.3:
            img = img.convert('L').convert('RGB')
        a = np.asarray(img, dtype=np.float32) / 255.0
        y = (np.asarray(wall) < 128).astype(np.float32)
        yw = (np.asarray(win) < 128).astype(np.float32) if win else np.zeros_like(y)
        H, W = y.shape
        ph, pw = max(0, CROP - H), max(0, CROP - W)
        if ph or pw:
            a = np.pad(a, ((0, ph), (0, pw), (0, 0)), constant_values=1.0)
            y = np.pad(y, ((0, ph), (0, pw)))
            yw = np.pad(yw, ((0, ph), (0, pw)))
            H, W = y.shape
        for _ in range(6):
            y0, x0 = random.randint(0, H - CROP), random.randint(0, W - CROP)
            if y[y0:y0 + CROP, x0:x0 + CROP].mean() > 0.02:
                break
        sl = (slice(y0, y0 + CROP), slice(x0, x0 + CROP))
        a, y, yw = a[sl], y[sl], yw[sl]
        k = random.randint(0, 3)
        a, y, yw = np.rot90(a, k), np.rot90(y, k), np.rot90(yw, k)
        if random.random() < 0.5:
            a, y, yw = a[:, ::-1], y[:, ::-1], yw[:, ::-1]
        a = (a - 0.5) * random.uniform(0.75, 1.25) + 0.5 + random.uniform(-0.08, 0.08)
        if random.random() < 0.3:
            a = a + np.random.normal(0, random.uniform(0.01, 0.05), a.shape)
        a = np.clip(a, 0, 1)[:, :, ::-1]  # RGB → BGR, как у авторов
        x = torch.from_numpy(np.ascontiguousarray(2 * a - 1, dtype=np.float32)).permute(2, 0, 1)
        return (x, torch.from_numpy(np.ascontiguousarray(y))[None], torch.from_numpy(np.ascontiguousarray(yw))[None],
                torch.tensor(float(has_win)), torch.tensor(WEIGHT[r['kind']]), torch.tensor(float(r['kind'].startswith('auto'))))


def freeze_bn(model: nn.Module):
    for m in model.modules():
        if isinstance(m, nn.BatchNorm2d):
            m.eval()
            for p in m.parameters():
                p.requires_grad_(False)


def split_logp(logits: torch.Tensor, pos: list, neg: list):
    """log p(pos) и log p(neg) для разбиения классов softmax на две группы."""
    lp = F.log_softmax(logits, 1)
    return torch.logsumexp(lp[:, pos], 1, keepdim=True), torch.logsumexp(lp[:, neg], 1, keepdim=True)


def cond_kl(s: torch.Tensor, t: torch.Tensor, keep: list) -> torch.Tensor:
    """KL(учитель || ученик) для распределения внутри группы классов keep (по пикселям)."""
    ls = F.log_softmax(s[:, keep], 1)
    lt = F.log_softmax(t[:, keep], 1)
    return (lt.exp() * (lt - ls)).sum(1, keepdim=True)


def soft_dice(p: torch.Tensor, y: torch.Tensor, valid: torch.Tensor) -> torch.Tensor:
    inter = (p * y).sum((1, 2, 3))
    den = (p + y).sum((1, 2, 3))
    d = 1 - (2 * inter + 1) / (den + 1)
    return (d * valid).sum() / valid.sum().clamp(min=1)


def losses(s: torch.Tensor, t: torch.Tensor, y, yw, has_win, w, auto):
    R, I, Rt, It = s[:, 21:33], s[:, 33:44], t[:, 21:33], t[:, 33:44]
    lw, lnw = split_logp(R, WALL, NOT_WALL)
    with torch.no_grad():
        tw = torch.softmax(Rt, 1)[:, WALL].sum(1, keepdim=True)
        # Приблизительные маски: недостающие перегородки берём у исходной модели.
        a = auto.view(-1, 1, 1, 1)
        yy = torch.where(a > 0, torch.maximum(y, (tw > 0.5).float()), y)
        # Окна — не стена; в стенах их место не наказываем (в масках они отдельно).
        keep = 1 - yw * has_win.view(-1, 1, 1, 1)
    bce = -(yy * lw + (1 - yy) * lnw) * keep
    l_wall = (bce.mean((1, 2, 3)) * w).mean() + 0.5 * soft_dice(lw.exp() * keep, yy * keep, w)
    li, lni = split_logp(I, [WIN], NOT_WIN)
    hv = has_win.view(-1, 1, 1, 1)
    bw = -(yw * li + (1 - yw) * lni)
    l_win = (bw.mean((1, 2, 3)) * has_win).sum() / has_win.sum().clamp(min=1)
    l_win = l_win + 0.5 * soft_dice(li.exp(), yw, has_win)
    # Остальное — у исходной модели: типы помещений внутри «не стены», значки внутри «не окна»,
    # и для строк без разметки окон — само решение «окно / не окно».
    l_kd = cond_kl(R, Rt, NOT_WALL).mean() + cond_kl(I, It, NOT_WIN).mean()
    lit, lnit = split_logp(It, [WIN], NOT_WIN)
    pw_t = lit.exp()
    l_kd = l_kd + ((-(pw_t * li + (1 - pw_t) * lni)) * (1 - hv)).mean()
    return l_wall, l_win, l_kd


def node_env():
    env = dict(os.environ)
    env['PATH'] = str(Path.home() / '.local/node/bin') + ':' + env.get('PATH', '')
    return env


def run_agents(args: list) -> dict:
    p = subprocess.run(['npx', 'tsx', 'packages/engine/eval/agents.ts', '--agent', 'assembly', '--dir', 'datasets/real-dev', *args],
                       cwd=ROOT, env=node_env(), capture_output=True, text=True, timeout=3600)
    m = re.search(r'сборка:\s+помещений (\d+)/(\d+) \(\d+%\), лишних (\d+)', p.stdout)
    if not m:
        raise RuntimeError('agents.ts: нет итога\n' + p.stdout[-2000:] + p.stderr[-2000:])
    return {'hit': int(m[1]), 'of': int(m[2]), 'extra': int(m[3]), 'lines': p.stdout}


@torch.no_grad()
def evaluate(model, dev, out: Path, tag: str) -> dict:
    """Помещения на real-dev: выбор из 6 вариантов (как в оценке 14.11) и одна модель (стены поверх, 1024)."""
    model.eval()
    pre = 'datasets/real-dev-ft'
    for long in (1024, 1536):
        pco.predict_dir(model, ROOT / 'datasets/real-dev', f'{pre}-{long}', long, True, dev, verbose=False)
    model.train()
    freeze_bn(model)
    if dev.type == 'mps':
        torch.mps.empty_cache()
    sel = run_agents(['--hints', f'{pre}-1024-hint', '--hint-parts', 'walls,windows', '--select', '--alt',
                      ','.join(f'{pre}-{l}-{k}' for l in (1024, 1536) for k in ('mask', 'over'))])
    over = subprocess.run(['npx', 'tsx', 'packages/engine/eval/agents.ts', '--agent', 'assembly', '--dir', f'{pre}-1024-over'],
                          cwd=ROOT, env=node_env(), capture_output=True, text=True, timeout=3600).stdout
    m = re.search(r'сборка:\s+помещений (\d+)/(\d+) \(\d+%\), лишних (\d+)', over)
    (out / 'evals').mkdir(exist_ok=True)
    (out / 'evals' / f'{tag}-select.log').write_text(sel['lines'])
    (out / 'evals' / f'{tag}-over1024.log').write_text(over)
    return {'select': [sel['hit'], sel['of'], sel['extra']], 'over1024': [int(m[1]), int(m[2]), int(m[3])] if m else None}


def better(a: dict, b) -> bool:
    if b is None:
        return True
    return (a['select'][0], -a['select'][2]) > (b['select'][0], -b['select'][2])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--batch', type=int, default=4)
    ap.add_argument('--lr', type=float, default=5e-5)
    ap.add_argument('--hours', type=float, default=6.0)
    ap.add_argument('--until', type=float, default=0)
    ap.add_argument('--eval-min', type=float, default=55)
    ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--out', default='models/cco-ft')
    ap.add_argument('--smoke', action='store_true')
    ap.add_argument('--smoke-eval', action='store_true', help='в пробном прогоне сделать и проверку на real-dev')
    args = ap.parse_args()

    dev = torch.device('mps' if torch.backends.mps.is_available() else 'cpu')
    out = ROOT / args.out
    out.mkdir(parents=True, exist_ok=True)
    items = rows()
    counts = {}
    for r in items:
        counts[r['kind']] = counts.get(r['kind'], 0) + 1
    print('обучение:', counts, flush=True)
    weights = [SHARE[r['kind']] / counts[r['kind']] for r in items]
    sampler = WeightedRandomSampler(weights, num_samples=100000, replacement=True)
    loader = DataLoader(Train(items), batch_size=args.batch, sampler=sampler, num_workers=args.workers,
                        persistent_workers=args.workers > 0, drop_last=True)

    teacher = pco.load_model().to(dev).eval()
    for p in teacher.parameters():
        p.requires_grad_(False)
    model = pco.load_model().to(dev)
    model.train()
    freeze_bn(model)
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=args.lr, weight_decay=1e-5)

    now = time.time()
    deadline = args.until or now + args.hours * 3600
    state = {'step': 0, 'start': now, 'best': None, 'last_eval': 0.0}
    ckpt = out / 'last.pt'
    log = open(out / ('smoke.jsonl' if args.smoke else 'log.jsonl'), 'a', encoding='utf8')
    if ckpt.exists() and not args.smoke:
        c = torch.load(ckpt, map_location=dev, weights_only=False)
        model.load_state_dict(c['model'])
        opt.load_state_dict(c['opt'])
        state = c['state']
        print(f"продолжаем с шага {state['step']}, лучший {state['best']}", flush=True)
    elif not args.smoke or args.smoke_eval:
        t = time.time()
        res = evaluate(model, dev, out, 'step0')
        rec = {'step': 0, 'at': time.strftime('%H:%M'), 'evalSec': round(time.time() - t), **res}
        print('проверка:', json.dumps(rec, ensure_ascii=False), flush=True)
        log.write(json.dumps(rec, ensure_ascii=False) + '\n')
        log.flush()
        state['best'] = {**res, 'step': 0}
        state['last_eval'] = time.time()

    def lr_now() -> float:
        """Разогрев 300 шагов, затем косинус по времени до 5% начальной."""
        if state['step'] < 300:
            return args.lr * (state['step'] + 1) / 300
        p = min(1.0, (time.time() - state['start']) / max(1, deadline - state['start']))
        return args.lr * (0.05 + 0.95 * 0.5 * (1 + math.cos(math.pi * p)))

    def save_ckpt():
        torch.save({'model': model.state_dict(), 'opt': opt.state_dict(), 'state': state}, out / 'last.tmp')
        (out / 'last.tmp').replace(ckpt)

    t0, s0 = time.time(), state['step']
    sums = np.zeros(3)
    while True:
        for x, y, yw, hw, w, auto in loader:
            for g in opt.param_groups:
                g['lr'] = lr_now()
            x, y, yw, hw, w, auto = (v.to(dev) for v in (x, y, yw, hw, w, auto))
            with torch.no_grad():
                t = F.interpolate(teacher(x), size=x.shape[2:], mode='bilinear', align_corners=False)
            s = F.interpolate(model(x), size=x.shape[2:], mode='bilinear', align_corners=False)
            l_wall, l_win, l_kd = losses(s, t, y, yw, hw, w, auto)
            loss = l_wall + 0.5 * l_win + 0.3 * l_kd
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            state['step'] += 1
            sums += [l_wall.item(), l_win.item(), l_kd.item()]
            n = 10 if args.smoke else 100
            if state['step'] % n == 0:
                rate = (state['step'] - s0) / (time.time() - t0)
                a = sums / n
                sums[:] = 0
                print(f"шаг {state['step']}  стены {a[0]:.4f}  окна {a[1]:.4f}  дистилляция {a[2]:.4f}  "
                      f"lr {lr_now():.2e}  {rate:.2f} шаг/с  {time.strftime('%H:%M')}", flush=True)
            if args.smoke and state['step'] >= 40:
                if dev.type == 'mps':
                    print(f'память MPS: {torch.mps.driver_allocated_memory() / 2**30:.1f} ГБ', flush=True)
                if args.smoke_eval:
                    t = time.time()
                    res = evaluate(model, dev, out, 'smoke')
                    print('проверка:', json.dumps(res, ensure_ascii=False), f'{time.time() - t:.0f} с', flush=True)
                return
            done = time.time() >= deadline
            if not args.smoke and (done or time.time() - state['last_eval'] >= args.eval_min * 60):
                t = time.time()
                tag = f"step{state['step']}"
                torch.save(model.state_dict(), out / f'{tag}.pt')
                res = evaluate(model, dev, out, tag)
                state['last_eval'] = time.time()
                rec = {'step': state['step'], 'at': time.strftime('%H:%M'), 'evalSec': round(time.time() - t), 'loss': round(loss.item(), 4), **res}
                print('проверка:', json.dumps(rec, ensure_ascii=False), flush=True)
                log.write(json.dumps(rec, ensure_ascii=False) + '\n')
                log.flush()
                if better(res, state['best']):
                    state['best'] = {**res, 'step': state['step']}
                    torch.save(model.state_dict(), out / 'best.pt')
                    print('новый лучший снимок', flush=True)
                save_ckpt()
                t0, s0 = time.time(), state['step']
            if done:
                print('готово, лучший:', json.dumps(state['best'], ensure_ascii=False), flush=True)
                return


if __name__ == '__main__':
    main()
