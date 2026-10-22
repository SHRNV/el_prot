#!/usr/bin/env python3
"""Синтетический датасет планировок с разметкой — для оценки распознавания по картинке.

Квартира строится разбиением прямоугольника (иногда Г-образного) на помещения; затем рисуется
в одном из стилей, которые встречаются на практике: план застройщика, БТИ со штриховкой стен,
серые стены с цветными полами, цветная схема, скан (перекос, шум, JPEG), стены контуром,
без подписей. Рядом с картинкой — JSON с правильным ответом в мм и преобразованием в пиксели:
px = origin_px + mm * px_per_mm (без учёта перекоса skew_deg).

    python3 tools/dataset/gen_synth.py [--layouts 8] [--out datasets/synth]
"""
import argparse
import json
import math
import os
import random

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FONT = os.path.join(ROOT, 'apps/web/public/fonts/PT_Sans-Narrow-Web-Regular.ttf')
FONT_B = os.path.join(ROOT, 'apps/web/public/fonts/PT_Sans-Narrow-Web-Bold.ttf')

STYLES = ['developer', 'bti', 'gray', 'color', 'scan', 'outline', 'bare']

NAMES = {
    'kitchen': ['Кухня', 'Кухня', 'Кухня-столовая'],
    'living': ['Гостиная', 'Общая комната', 'Гостиная'],
    'bedroom': ['Спальня', 'Жилая комната', 'Спальня'],
    'kids': ['Детская'],
    'office': ['Кабинет'],
    'hall': ['Прихожая', 'Холл', 'Прихожая'],
    'corridor': ['Коридор'],
    'bathroom': ['С/у', 'Санузел', 'Ванная'],
    'wc': ['Туалет', 'С/у'],
    'wardrobe': ['Гардеробная'],
}
WET = {'bathroom', 'wc'}
NO_WINDOW = {'bathroom', 'wc', 'hall', 'corridor', 'wardrobe'}


# ------------------------------------------------------------------ планировка (мм)

def make_layout(rng):
    W = rng.randrange(80, 141) * 100
    H = rng.randrange(60, 106) * 100
    E = rng.choice([250, 300, 380, 400, 510])  # наружная стена
    tp = rng.choice([80, 100, 100, 120])  # перегородка
    tl = rng.choice([160, 200, 200])  # несущая
    n = rng.randint(5, 8)
    leaves = [dict(x0=0, y0=0, x1=W, y1=H, t=dict(l=0, r=0, t=0, b=0))]
    first = True
    for _ in range(60):
        if len(leaves) >= n:
            break
        leaves.sort(key=lambda r: -(r['x1'] - r['x0']) * (r['y1'] - r['y0']))
        r = leaves[0]
        w, h = r['x1'] - r['x0'], r['y1'] - r['y0']
        vertical = w >= h if rng.random() < 0.8 else w < h
        span = w if vertical else h
        if span < 3400:
            vertical = not vertical
            span = w if vertical else h
            if span < 3400:
                break
        c = round(rng.uniform(0.33, 0.67) * span / 100) * 100
        c = max(1600, min(span - 1600, c))
        t = tl if first else tp
        first = False
        a, b = dict(r, t=dict(r['t'])), dict(r, t=dict(r['t']))
        if vertical:
            a['x1'] = b['x0'] = r['x0'] + c
            a['t']['r'] = b['t']['l'] = t
        else:
            a['y1'] = b['y0'] = r['y0'] + c
            a['t']['b'] = b['t']['t'] = t
        leaves[0:1] = [a, b]

    # Г-образная: убираем небольшой угловой участок.
    if rng.random() < 0.35 and len(leaves) >= 6:
        corners = [r for r in leaves if (r['x0'] == 0 or r['x1'] == W) and (r['y0'] == 0 or r['y1'] == H)]
        corners = [r for r in corners if (r['x1'] - r['x0']) * (r['y1'] - r['y0']) < 0.22 * W * H]
        if corners:
            leaves.remove(rng.choice(corners))
            if not connected(leaves):
                leaves = None
    if not leaves:
        return None

    # Соседство (общий отрезок осевой линии перегородки).
    adj = {}
    for i, a in enumerate(leaves):
        for j, b in enumerate(leaves):
            if i >= j:
                continue
            s = shared(a, b, i, j)
            if s:
                adj.setdefault(i, []).append((j, s))
                adj.setdefault(j, []).append((i, s))
    # Наружная стена у листа без соседей сбоку — без половины перегородки.
    for i, r in enumerate(leaves):
        for side in 'lrtb':
            if r['t'][side] and not any(s['side_of'][i] == side for _, s in adj.get(i, [])):
                r['t'][side] = 0

    # Помещения.
    rooms = []
    for i, r in enumerate(leaves):
        x0, y0 = r['x0'] + r['t']['l'] / 2, r['y0'] + r['t']['t'] / 2
        x1, y1 = r['x1'] - r['t']['r'] / 2, r['y1'] - r['t']['b'] / 2
        rooms.append(dict(id=f'R{i + 1}', rect=(x0, y0, x1, y1), area=(x1 - x0) * (y1 - y0) / 1e6))
    ext = [exterior_segments(i, leaves, adj) for i in range(len(leaves))]
    assign_types(rng, rooms, leaves, adj, ext)

    # Двери: дерево от прихожей.
    hall = next(i for i, r in enumerate(rooms) if r['type'] == 'hall')
    doors, seen, queue = [], {hall}, [hall]
    order = list(range(len(rooms)))
    while queue:
        i = queue.pop(0)
        nb = adj.get(i, [])
        rng.shuffle(nb)
        # Санузлы и гардеробные — только из прихожей/коридора или спальни.
        for j, s in sorted(nb, key=lambda x: 0 if rooms[x[0]]['type'] not in WET else 1):
            if j in seen:
                continue
            if rooms[i]['type'] in WET:
                continue
            w = 700 if rooms[j]['type'] in WET else rng.choice([800, 800, 900])
            d = place_door(rng, s, w, leaves, i, j)
            if not d:
                continue
            seen.add(j)
            queue.append(j)
            into = j if rooms[j]['type'] not in WET else i
            doors.append(dict(d, rooms=[rooms[i]['id'], rooms[j]['id']], kind='door', into=rooms[into]['id']))
    if len(seen) < len(order):
        return None
    # Вход.
    segs = sorted(ext[hall], key=lambda s: -(s['b'] - s['a']))
    if not segs or segs[0]['b'] - segs[0]['a'] < 1300:
        return None
    s = segs[0]
    c = rng.uniform(s['a'] + 650, s['b'] - 650)
    doors.append(dict(entrance_door(s, c, 900, E), rooms=[rooms[hall]['id']], kind='entrance', into=rooms[hall]['id']))
    # Окна.
    windows = []
    for i, r in enumerate(rooms):
        if r['type'] in NO_WINDOW:
            continue
        for s in sorted(ext[i], key=lambda s: -(s['b'] - s['a']))[:1 if r['area'] < 18 else 2]:
            L = s['b'] - s['a']
            if L < 1500:
                continue
            w = min(L - 600, rng.choice([1200, 1400, 1500, 1800, 2100]))
            c = (s['a'] + s['b']) / 2 + rng.uniform(-1, 1) * max(0, (L - w) / 2 - 400)
            windows.append(dict(wall_opening(s, c, w, E), room=r['id']))
    return dict(W=W, H=H, E=E, leaves=leaves, rooms=rooms, doors=doors, windows=windows)


def connected(leaves):
    if not leaves:
        return False
    seen, st = {0}, [0]
    while st:
        i = st.pop()
        for j in range(len(leaves)):
            if j not in seen and shared(leaves[i], leaves[j]):
                seen.add(j)
                st.append(j)
    return len(seen) == len(leaves)


def shared(a, b, i=0, j=1):
    """Общий участок осевой линии между листами a (индекс i) и b (j); side_of — сторона для каждого."""
    for p, q, ip, iq, sp, sq in ((a, b, i, j, 'r', 'l'), (b, a, j, i, 'r', 'l')):
        if p['x1'] == q['x0']:
            lo, hi = max(p['y0'], q['y0']), min(p['y1'], q['y1'])
            if hi - lo > 0:
                return dict(axis='v', at=p['x1'], a=lo, b=hi, side_of={ip: sp, iq: sq})
    for p, q, ip, iq, sp, sq in ((a, b, i, j, 'b', 't'), (b, a, j, i, 'b', 't')):
        if p['y1'] == q['y0']:
            lo, hi = max(p['x0'], q['x0']), min(p['x1'], q['x1'])
            if hi - lo > 0:
                return dict(axis='h', at=p['y1'], a=lo, b=hi, side_of={ip: sp, iq: sq})
    return None


def exterior_segments(i, leaves, adj):
    """Участки наружных стен листа: отрезки сторон без соседей."""
    r = leaves[i]
    res = []
    for side in 'lrtb':
        if side in 'lr':
            a, b, at = r['y0'], r['y1'], r['x0'] if side == 'l' else r['x1']
        else:
            a, b, at = r['x0'], r['x1'], r['y0'] if side == 't' else r['y1']
        cover = sorted((s['a'], s['b']) for j, s in adj.get(i, []) if s['side_of'][i] == side)
        cur = a
        for lo, hi in cover:
            if lo > cur:
                res.append(dict(side=side, at=at, a=cur, b=lo, inset=r['t'][side] / 2))
            cur = max(cur, hi)
        if cur < b:
            res.append(dict(side=side, at=at, a=cur, b=b, inset=r['t'][side] / 2))
    return [s for s in res if s['b'] - s['a'] > 0]


def assign_types(rng, rooms, leaves, adj, ext):
    n = len(rooms)
    idx = list(range(n))
    ext_len = [sum(s['b'] - s['a'] for s in e) for e in ext]
    # Прихожая — средняя по площади, у наружной стены, с наибольшим числом соседей.
    cand = [i for i in idx if ext_len[i] >= 1300 and rooms[i]['area'] < 16]
    if not cand:
        cand = [i for i in idx if ext_len[i] >= 1300]
    hall = max(cand, key=lambda i: (len(adj.get(i, [])), -rooms[i]['area']))
    rooms[hall]['type'] = 'hall'
    rest = sorted((i for i in idx if i != hall), key=lambda i: rooms[i]['area'])
    # Санузлы — самые маленькие, соседние с прихожей предпочтительно.
    wet_n = 2 if n >= 7 else 1
    near = [i for i in rest if any(j == hall for j, _ in adj.get(i, []))]
    wet = sorted(near, key=lambda i: rooms[i]['area'])[:wet_n] or rest[:wet_n]
    for k, i in enumerate(wet):
        rooms[i]['type'] = 'bathroom' if k == 0 else 'wc'
    rest = [i for i in rest if i not in wet]
    if rest:
        living = rest[-1]
        rooms[living]['type'] = 'living'
        rest = rest[:-1]
    win = [i for i in rest if ext_len[i] >= 1800]
    if win:
        k = rng.choice(win)
        rooms[k]['type'] = 'kitchen'
        rest.remove(k)
    for i in rest:
        rooms[i]['type'] = rng.choice(['bedroom', 'bedroom', 'kids', 'office']) if ext_len[i] >= 1800 else rng.choice(['wardrobe', 'corridor'])
    for r in rooms:
        r['name'] = rng.choice(NAMES[r['type']])


def place_door(rng, s, w, leaves, i, j):
    """Дверь на общем участке перегородки; отступ от углов 150 мм + толщина стен."""
    a, b = s['a'] + 250, s['b'] - 250
    if b - a < w:
        return None
    c = rng.uniform(a + w / 2, b - w / 2)
    t = (leaves[i]['t'][s['side_of'][i]] or 100)
    if s['axis'] == 'v':
        return dict(at=(s['at'], c), width=w, carve=(s['at'] - t / 2 - 1, c - w / 2, s['at'] + t / 2 + 1, c + w / 2), axis='v')
    return dict(at=(c, s['at']), width=w, carve=(c - w / 2, s['at'] - t / 2 - 1, c + w / 2, s['at'] + t / 2 + 1), axis='h')


def wall_opening(s, c, w, E):
    """Проём в наружной стене: от внутренней грани до наружной."""
    side, at, inset = s['side'], s['at'], s['inset']
    if side == 'l':
        x0, x1 = at - E - 1, at - inset + 1
        return dict(at=((x0 + x1) / 2, c), width=w, carve=(x0, c - w / 2, x1, c + w / 2), axis='v', side=side)
    if side == 'r':
        x0, x1 = at + inset - 1, at + E + 1
        return dict(at=((x0 + x1) / 2, c), width=w, carve=(x0, c - w / 2, x1, c + w / 2), axis='v', side=side)
    if side == 't':
        y0, y1 = at - E - 1, at - inset + 1
        return dict(at=(c, (y0 + y1) / 2), width=w, carve=(c - w / 2, y0, c + w / 2, y1), axis='h', side=side)
    y0, y1 = at + inset - 1, at + E + 1
    return dict(at=(c, (y0 + y1) / 2), width=w, carve=(c - w / 2, y0, c + w / 2, y1), axis='h', side=side)


def entrance_door(s, c, w, E):
    return wall_opening(s, c, w, E)


# ------------------------------------------------------------------ отрисовка

class Px:
    def __init__(self, S, ox, oy):
        self.S, self.ox, self.oy = S, ox, oy

    def __call__(self, x, y):
        return (self.ox + x * self.S, self.oy + y * self.S)

    def r(self, x0, y0, x1, y1):
        a, b = self(x0, y0), self(x1, y1)
        return [round(a[0]), round(a[1]), round(b[0]) - 1, round(b[1]) - 1]


def render(rng, L, style, S):
    E = L['E']
    margin = E + (1500 if style not in ('bare', 'outline') else 600)
    ox = oy = round(margin * S) + 20
    if style == 'bti':
        extra_w = round(4200 * S) + 40  # экспликация справа
    else:
        extra_w = 0
    Wp = round((L['W'] + 2 * margin) * S) + 40 + extra_w
    Hp = round((L['H'] + 2 * margin) * S) + 40
    P = Px(S, ox, oy)

    # Маска стен: 255 — стена.
    wall = Image.new('L', (Wp, Hp), 0)
    dw = ImageDraw.Draw(wall)
    for r in L['leaves']:
        dw.rectangle(P.r(r['x0'] - E, r['y0'] - E, r['x1'] + E, r['y1'] + E), fill=255)
    for rm in L['rooms']:
        dw.rectangle(P.r(*rm['rect']), fill=0)
    for o in L['doors'] + L['windows']:
        dw.rectangle(P.r(*o['carve']), fill=0)

    paper = (255, 255, 255) if style != 'scan' else (238, 234, 222)
    img = Image.new('RGB', (Wp, Hp), paper)
    d = ImageDraw.Draw(img)
    edges = wall.filter(ImageFilter.FIND_EDGES).point(lambda v: 255 if v > 0 else 0)
    if style == 'gray':
        floor = {'bathroom': (218, 228, 236), 'wc': (218, 228, 236), 'kitchen': (240, 232, 214)}
        for rm in L['rooms']:
            d.rectangle(P.r(*rm['rect']), fill=floor.get(rm['type'], (246, 240, 226)))
            if rm['type'] in WET:  # плитка
                x0, y0, x1, y1 = P.r(*rm['rect'])
                step = max(6, round(300 * S))
                for x in range(x0, x1, step):
                    d.line([x, y0, x, y1], fill=(196, 208, 218))
                for y in range(y0, y1, step):
                    d.line([x0, y, x1, y], fill=(196, 208, 218))
        img.paste((120, 120, 120), mask=wall)
        img.paste((20, 20, 20), mask=edges)
        by = {r['id']: r for r in L['rooms']}
        for dr in L['doors']:  # проём — цветом пола
            if dr['kind'] == 'door':
                d.rectangle(P.r(*dr['carve']), fill=floor.get(by[dr['into']]['type'], (246, 240, 226)))
    elif style == 'color':
        fill = {'kitchen': (255, 226, 190), 'living': (214, 234, 206), 'bedroom': (214, 226, 246), 'kids': (246, 222, 236),
                'office': (232, 226, 246), 'hall': (238, 238, 238), 'corridor': (238, 238, 238), 'bathroom': (200, 232, 240),
                'wc': (200, 232, 240), 'wardrobe': (240, 236, 220)}
        for rm in L['rooms']:
            d.rectangle(P.r(*rm['rect']), fill=fill[rm['type']])
        by = {r['id']: r for r in L['rooms']}
        for dr in L['doors']:
            if dr['kind'] == 'door':
                d.rectangle(P.r(*dr['carve']), fill=fill[by[dr['into']]['type']])
        img.paste((50, 50, 55), mask=wall)
    elif style == 'bti':
        hatch = Image.new('L', (Wp, Hp), 0)
        dh = ImageDraw.Draw(hatch)
        step = 6
        for k in range(-Hp, Wp, step):
            dh.line([k, Hp, k + Hp, 0], fill=255)
        img.paste((30, 30, 30), mask=ImageChops.multiply(hatch, wall))
        thick = edges.filter(ImageFilter.MaxFilter(3))
        img.paste((20, 20, 20), mask=thick)
    elif style == 'outline':
        img.paste((20, 20, 20), mask=edges.filter(ImageFilter.MaxFilter(3)))
    else:  # developer, scan, bare
        img.paste((22, 22, 22), mask=wall)

    lw = max(1, round(S * 12))
    # Окна: рама — линии вдоль проёма.
    for wdw in L['windows']:
        x0, y0, x1, y1 = P.r(*wdw['carve'])
        d.rectangle([x0, y0, x1, y1], fill=paper if style != 'gray' else (230, 240, 248), outline=(20, 20, 20), width=1)
        if wdw['axis'] == 'h':
            for f in (0.5,) if style == 'bti' else (0.35, 0.65):
                y = round(y0 + f * (y1 - y0))
                d.line([x0, y, x1, y], fill=(20, 20, 20), width=1)
        else:
            for f in (0.5,) if style == 'bti' else (0.35, 0.65):
                x = round(x0 + f * (x1 - x0))
                d.line([x, y0, x, y1], fill=(20, 20, 20), width=1)

    # Двери: полотно (открыто под 90°) и дуга от его конца до противоположного косяка.
    by_id = {r['id']: r for r in L['rooms']}
    for dr in L['doors']:
        into = by_id[dr['into']]
        cx, cy = dr['at']
        w = dr['width']
        rx0, ry0, rx1, ry1 = into['rect']
        first = rng.random() < 0.5
        if dr['axis'] == 'h':
            sy = 1 if (ry0 + ry1) / 2 > cy else -1
            face = ry0 if sy > 0 else ry1
            hx, jx = (cx - w / 2, cx + w / 2) if first else (cx + w / 2, cx - w / 2)
            hinge, tip, jamb = (hx, face), (hx, face + sy * w), (jx, face)
        else:
            sx = 1 if (rx0 + rx1) / 2 > cx else -1
            face = rx0 if sx > 0 else rx1
            hy, jy = (cy - w / 2, cy + w / 2) if first else (cy + w / 2, cy - w / 2)
            hinge, tip, jamb = (face, hy), (face + sx * w, hy), (face, jy)
        H, T, J = P(*hinge), P(*tip), P(*jamb)
        d.line([H, T], fill=(20, 20, 20), width=max(1, lw))
        R = w * S
        a1 = math.degrees(math.atan2(T[1] - H[1], T[0] - H[0])) % 360
        a2 = math.degrees(math.atan2(J[1] - H[1], J[0] - H[0])) % 360
        start, end = (a1, a1 + 90) if round((a2 - a1) % 360) == 90 else (a2, a2 + 90)
        d.arc([H[0] - R, H[1] - R, H[0] + R, H[1] + R], start, end, fill=(40, 40, 40), width=1)

    # Мебель — тонкие контуры у стен.
    if style in ('developer', 'gray', 'color', 'scan'):
        for rm in L['rooms']:
            furniture(rng, d, P, rm)

    fs = max(11, round(230 * S))
    font = ImageFont.truetype(FONT, fs)
    small = ImageFont.truetype(FONT, max(10, round(fs * 0.8)))
    # Подписи.
    if style != 'bare':
        for k, rm in enumerate(L['rooms']):
            x0, y0, x1, y1 = rm['rect']
            c = P((x0 + x1) / 2 + rng.uniform(-0.12, 0.12) * (x1 - x0), (y0 + y1) / 2 + rng.uniform(-0.12, 0.12) * (y1 - y0))
            area = f"{rm['area']:.1f}".replace('.', ',')
            if style == 'bti':
                d.text((c[0], c[1] - fs * 0.55), str(k + 1), fill=(20, 20, 20), font=font, anchor='mm')
                d.text((c[0], c[1] + fs * 0.55), area, fill=(20, 20, 20), font=small, anchor='mm')
            else:
                if style == 'color':
                    tw = d.textlength(rm['name'], font=font)
                    d.rectangle([c[0] - tw / 2 - 4, c[1] - fs * 1.3, c[0] + tw / 2 + 4, c[1] + fs * 1.2], fill=(255, 255, 255))
                d.text((c[0], c[1] - fs * 0.6), rm['name'], fill=(20, 20, 20), font=font, anchor='mm')
                d.text((c[0], c[1] + fs * 0.6), f'{area} м²', fill=(20, 20, 20), font=small, anchor='mm')
    if style == 'bti':
        explication(d, L, P, ImageFont.truetype(FONT, max(11, round(fs * 0.9))), ImageFont.truetype(FONT_B, max(11, round(fs * 0.9))), Wp - extra_w + 10, oy)

    # Размеры: цепочка по верхним помещениям и общий справа.
    dims = []
    if style not in ('bare', 'outline'):
        top = sorted({r['x0'] for r in L['leaves'] if r['y0'] == 0} | {r['x1'] for r in L['leaves'] if r['y0'] == 0})
        y = -E - 700
        for a, b in zip(top, top[1:]):
            dims.append(dimension(d, P, (a, y), (b, y), b - a, small, 'h', -E))
        x = L['W'] + E + 700
        dims.append(dimension(d, P, (x, 0), (x, L['H']), L['H'], small, 'v', L['W'] + E, img))

    skew = 0.0
    if style == 'scan':
        skew = rng.uniform(-0.5, 0.5)
        img = img.rotate(skew, resample=Image.BICUBIC, fillcolor=paper)
        img = img.filter(ImageFilter.GaussianBlur(0.7))
        noise = Image.effect_noise(img.size, 18).convert('RGB')
        img = ImageChops.add(ImageChops.multiply(img, Image.new('RGB', img.size, (245, 245, 245))), noise.point(lambda v: max(0, v - 128) // 6))
    return img, dict(px_per_mm=S, origin_px=[ox, oy], skew_deg=round(skew, 3), dims=dims)


def furniture(rng, d, P, rm):
    x0, y0, x1, y1 = rm['rect']
    t = rm['type']
    col = (60, 60, 60)
    if t in ('bedroom', 'kids') and x1 - x0 > 2600 and y1 - y0 > 2600:
        w, h = (1600, 2000) if t == 'bedroom' else (900, 2000)
        bx = x0 + rng.uniform(300, max(301, x1 - x0 - w - 300))
        d.rectangle([*P(bx, y1 - h - 50), *P(bx + w, y1 - 50)], outline=col, width=1)
        d.line([*P(bx, y1 - h + 450), *P(bx + w, y1 - h + 450)], fill=col)
    elif t == 'living' and x1 - x0 > 3000:
        bx = x0 + (x1 - x0) / 2 - 1100
        d.rectangle([*P(bx, y1 - 950), *P(bx + 2200, y1 - 50)], outline=col, width=1)
        d.rectangle([*P(bx + 700, y1 - 2000), *P(bx + 1500, y1 - 1400)], outline=col, width=1)
    elif t == 'kitchen':
        if y1 - y0 > x1 - x0:
            d.rectangle([*P(x0 + 30, y0 + 300), *P(x0 + 630, y1 - 300)], outline=col, width=1)
        else:
            d.rectangle([*P(x0 + 300, y0 + 30), *P(x1 - 300, y0 + 630)], outline=col, width=1)
        d.ellipse([*P((x0 + x1) / 2 + 200, (y0 + y1) / 2), *P((x0 + x1) / 2 + 1100, (y0 + y1) / 2 + 900)], outline=col, width=1)
    elif t == 'bathroom' and x1 - x0 > 1600:
        d.rounded_rectangle([*P(x0 + 30, y0 + 30), *P(x0 + 1730, y0 + 730)], radius=max(2, round(150 * P.S)), outline=col, width=1)
        d.ellipse([*P(x1 - 500, y1 - 700), *P(x1 - 100, y1 - 100)], outline=col, width=1)
    elif t == 'wc':
        cx = (x0 + x1) / 2
        d.ellipse([*P(cx - 200, y0 + 200), *P(cx + 200, y0 + 700)], outline=col, width=1)
    elif t == 'wardrobe':
        d.rectangle([*P(x0 + 30, y0 + 30), *P(x1 - 30, y0 + 630)], outline=col, width=1)


def dimension(d, P, a, b, value, font, axis, face, img=None):
    col = (30, 30, 30)
    pa, pb = P(*a), P(*b)
    d.line([pa, pb], fill=col, width=1)
    for p in (pa, pb):
        d.line([p[0] - 5, p[1] + 5, p[0] + 5, p[1] - 5], fill=col, width=2)
        if axis == 'h':
            d.line([p[0], p[1] - 8, p[0], P(0, face)[1] - 4], fill=col, width=1)
        else:
            d.line([p[0] + 8, p[1], P(face, 0)[0] + 4, p[1]], fill=col, width=1)
    text = str(round(value))
    if axis == 'h':
        d.text(((pa[0] + pb[0]) / 2, pa[1] - 4), text, fill=col, font=font, anchor='mb')
    else:
        tw = round(d.textlength(text, font=font)) + 4
        th = font.size + 6
        t = Image.new('L', (tw, th), 0)
        ImageDraw.Draw(t).text((tw / 2, th / 2), text, fill=255, font=font, anchor='mm')
        t = t.rotate(90, expand=True)
        img.paste(col, (round(pa[0] + 4), round((pa[1] + pb[1]) / 2 - tw / 2)), t)
    return dict(value_mm=round(value), a=list(a), b=list(b), axis=axis)


def explication(d, L, P, font, bold, x, y):
    """Экспликация БТИ: № — наименование — площадь."""
    d.text((x, y), 'Экспликация', fill=(20, 20, 20), font=bold)
    row = font.size + 8
    yy = y + row + 4
    d.line([x, yy - 4, x + 300, yy - 4], fill=(20, 20, 20))
    for k, rm in enumerate(L['rooms']):
        d.text((x, yy), str(k + 1), fill=(20, 20, 20), font=font)
        d.text((x + 30, yy), rm['name'], fill=(20, 20, 20), font=font)
        d.text((x + 260, yy), f"{rm['area']:.1f}".replace('.', ','), fill=(20, 20, 20), font=font, anchor='ra')
        yy += row
    total = sum(r['area'] for r in L['rooms'])
    d.line([x, yy, x + 300, yy], fill=(20, 20, 20))
    d.text((x + 30, yy + 4), 'Итого', fill=(20, 20, 20), font=bold)
    d.text((x + 260, yy + 4), f'{total:.1f}'.replace('.', ','), fill=(20, 20, 20), font=bold, anchor='ra')


# ------------------------------------------------------------------ выход

def ground_truth(L, meta, name, style, img):
    rooms = []
    for r in L['rooms']:
        x0, y0, x1, y1 = r['rect']
        rooms.append(dict(id=r['id'], name=r['name'], type=r['type'], area_m2=round(r['area'], 1),
                          polygon=[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]))
    doors = [dict(at=list(d['at']), width_mm=d['width'], kind=d['kind'], rooms=d['rooms'], swing_into=d['into']) for d in L['doors']]
    windows = [dict(at=list(w['at']), width_mm=w['width'], room=w['room']) for w in L['windows']]
    return dict(image=name + '.png', style=style, width=img.width, height=img.height, wall_ext_mm=L['E'],
                rooms=rooms, doors=doors, windows=windows, **meta)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--layouts', type=int, default=8)
    ap.add_argument('--seed', type=int, default=2026)
    ap.add_argument('--out', default=os.path.join(ROOT, 'datasets/synth'))
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    rng = random.Random(a.seed)
    index = []
    k = 0
    while k < a.layouts:
        L = make_layout(rng)
        if not L:
            continue
        k += 1
        for style in STYLES:
            S = rng.choice([0.05, 0.06, 0.07, 0.08, 0.1, 0.12])
            img, meta = render(random.Random(rng.random()), L, style, S)
            name = f'L{k:02d}-{style}'
            if style == 'scan':
                img.save(os.path.join(a.out, name + '.jpg'), quality=60)
                img = Image.open(os.path.join(a.out, name + '.jpg')).convert('RGB')
                os.remove(os.path.join(a.out, name + '.jpg'))
            img.save(os.path.join(a.out, name + '.png'), optimize=True)
            gt = ground_truth(L, meta, name, style, img)
            with open(os.path.join(a.out, name + '.json'), 'w') as f:
                json.dump(gt, f, ensure_ascii=False, indent=1)
            index.append(dict(id=name, style=style, rooms=len(gt['rooms']), doors=len(gt['doors']), windows=len(gt['windows'])))
    with open(os.path.join(a.out, 'index.json'), 'w') as f:
        json.dump(dict(generator='tools/dataset/gen_synth.py', seed=a.seed, items=index), f, ensure_ascii=False, indent=1)
    print(f'{len(index)} картинок → {a.out}')


if __name__ == '__main__':
    main()
