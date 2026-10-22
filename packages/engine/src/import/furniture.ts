// Мебель, нарисованная на плане: рамки от модели зрения → мебель у стен помещений.
//
// Каждый предмет относим к помещению (где большая часть рамки) и к стене: кровать — изголовьем
// (к стене поперёк длинной стороны), гарнитур — к стене с самым длинным прилеганием, остальное —
// к ближайшей стене. Ширина — вдоль стены, глубина — поперёк; стол посреди комнаты получает отступ.

import type { RoomType } from '../catalog/appliances.js';
import { areaM2, normalizePolygon, pointInPolygon, projectToWall, roomWalls, type Wall } from '../plan/geometry.js';
import type { FurnitureType, Room, WallFurniture } from '../plan/model.js';
import { defaultKitchenItems } from '../placement/furnish.js';
import { TYPE_NAMES } from './recognize.js';


// ---------------------------------------------------------------- агент «Мебель»: запросы к модели

const num = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v.replace(/\s/g, '').replace(',', '.').replace(/[^\d.-]/g, ''));
    return Number.isFinite(n) && v.trim() !== '' ? n : undefined;
  }
  return undefined;
};
const bbox = (v: unknown): [number, number, number, number] | undefined => {
  if (!Array.isArray(v) || v.length !== 4) return undefined;
  const n = v.map(num);
  return n.every((x) => x !== undefined) ? (n as [number, number, number, number]) : undefined;
};

/** Мебель и сантехника, нарисованные на плане (вид сверху). Названия — по-английски: так модель стабильнее. */
export const VLM_FURNITURE_PROMPT = `This is an apartment floor plan. Find every piece of furniture and plumbing drawn on it as top-view symbols. Return only JSON:
{"items":[{"label":"bed","bbox_2d":[x1,y1,x2,y2]}]}
label — one of: bed, sofa, armchair, wardrobe, kitchen (the whole kitchen counter run with sink and hob), dining_table, desk, tv, bathtub, shower, toilet, sink, washing_machine, other.
bbox_2d — tight box around the symbol, coordinates 0–1000 relative to image width and height.
Do not list walls, doors, windows, stairs, text or dimension lines.`;

/**
 * Второй запрос — те же типы с приметами символов. Сам по себе находит меньше (теряет кресла),
 * но видит шкафы со штриховкой, которые первый пропускает; вместе — заметно полнее.
 */
export const VLM_FURNITURE_DETAIL_PROMPT = `This is an apartment floor plan (top view). List every furniture and plumbing symbol drawn inside the rooms. Return only JSON:
{"items":[{"label":"bed","bbox_2d":[x1,y1,x2,y2]}]}
label — one of:
bed — mattress with pillows;
sofa;
armchair — a single upholstered seat (not dining or office chairs);
wardrobe — built-in wardrobe or closet: a narrow rectangle along a wall filled with diagonal hatching, zigzag or hanger lines; list each wardrobe separately;
kitchen — the whole kitchen counter run with sink and hob, one box;
dining_table — a table with chairs around it;
desk — a work table against a wall or window, usually with an office chair;
tv — TV or TV stand: a thin long rectangle against a wall, facing a sofa or a bed;
bathtub; shower — shower tray, often square with a drain; toilet; sink — washbasin; washing_machine — a square with a circle (drum).
bbox_2d — tight box around one symbol, coordinates 0–1000 relative to image width and height.
Each box is one whole object; never split an object into a grid of boxes. Do not list walls, doors, windows, stairs, text, dimension lines, plants, rugs, chairs or small tables. If the plan has no furniture symbols, return {"items":[]}.`;

/** Ответ модели на запрос; kind — имя запроса (для кеша и журнала). Тот же вид, что AskVlm сборщика. */
export type AskFurniture = (prompt: string, kind: string) => Promise<string>;

/**
 * Агент «Мебель» целиком: два запроса параллельно, разбор, отбраковка вырожденных ответов, слияние.
 * Сбой одного запроса не губит другой.
 */
export async function askFurniture(ask: AskFurniture): Promise<VlmFurniture[]> {
  const one = (prompt: string, kind: string) => ask(prompt, kind).then((t) => dropLattice(parseVlmFurniture(t)), () => [] as VlmFurniture[]);
  const lists = await Promise.all([one(VLM_FURNITURE_PROMPT, 'furn'), one(VLM_FURNITURE_DETAIL_PROMPT, 'furn2')]);
  return mergeBoxes(lists.flat());
}

/** Предмет мебели с плана: тип по-английски, как ответила модель; рамка 0–1000. */
export interface VlmFurniture { label: string; x1: number; y1: number; x2: number; y2: number }

/** Предметы по одному из битого JSON (модель иногда теряет число в рамке — весь ответ не разбирается). */
function looseItems(text: string): unknown[] {
  const res: unknown[] = [];
  const re = /"label"\s*:\s*"([^"]*)"[^{}]*?"bbox(?:_2d)?"\s*:\s*\[([^\]]*)\]/g;
  for (let m; (m = re.exec(text));) res.push({ label: m[1], bbox_2d: m[2]!.split(',').map((s) => s.trim()).filter((s) => s !== '') });
  return res;
}

export function parseVlmFurniture(text: string): VlmFurniture[] {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  let list: unknown[] | undefined;
  if (a >= 0 && b > a) {
    try { list = (JSON.parse(text.slice(a, b + 1)) as { items?: unknown[] }).items; } catch { /* попробуем массив */ }
  }
  if (!list) {
    const c = text.indexOf('[');
    const d = text.lastIndexOf(']');
    if (c >= 0 && d > c) try { list = JSON.parse(text.slice(c, d + 1)) as unknown[]; } catch { /* по одному */ }
  }
  if (!list) list = looseItems(text);
  const res: VlmFurniture[] = [];
  const seen = new Set<string>();
  for (const it of list ?? []) {
    const o = it as Record<string, unknown>;
    const bb = bbox(o.bbox_2d ?? o.bbox);
    const label = typeof o.label === 'string' ? o.label.trim().toLowerCase().replace(/\s+/g, '_') : '';
    if (!label || !bb || bb.some((v) => v < 0 || v > 1000) || bb[2] <= bb[0] || bb[3] <= bb[1]) continue;
    const key = `${label}|${Math.round(bb[0] / 10)}|${Math.round(bb[1] / 10)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    res.push({ label, x1: bb[0], y1: bb[1], x2: bb[2], y2: bb[3] });
  }
  return res;
}

const area = (b: VlmFurniture) => (b.x2 - b.x1) * (b.y2 - b.y1);
const inter = (a: VlmFurniture, b: VlmFurniture) => Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));

/**
 * Вырожденный ответ модели: три и больше рамок одного размера, приставленных друг к другу сеткой
 * (8 «кресел» 34 × 34 вплотную на месте обеденного стола). Настоящие предметы так не лежат — убираем.
 */
export function dropLattice(items: VlmFurniture[]): VlmFurniture[] {
  const same = (a: VlmFurniture, b: VlmFurniture) => Math.abs(a.x2 - a.x1 - (b.x2 - b.x1)) <= 2 && Math.abs(a.y2 - a.y1 - (b.y2 - b.y1)) <= 2;
  // Соседи по сетке: вплотную по одной оси (зазор ≤ 3) и вровень по другой.
  // (Одинаковые рамки в ряд с шагом бывают и у настоящих предметов — кровати, — их не трогаем.)
  const touch = (a: VlmFurniture, b: VlmFurniture) =>
    (Math.abs(a.y1 - b.y1) <= 2 && Math.min(Math.abs(a.x2 - b.x1), Math.abs(b.x2 - a.x1)) <= 3)
    || (Math.abs(a.x1 - b.x1) <= 2 && Math.min(Math.abs(a.y2 - b.y1), Math.abs(b.y2 - a.y1)) <= 3);
  const comp = items.map((_, i) => i);
  const root = (i: number): number => (comp[i] === i ? i : (comp[i] = root(comp[i]!)));
  items.forEach((a, i) => items.forEach((b, j) => { if (j > i && same(a, b) && touch(a, b)) comp[root(j)] = root(i); }));
  const size = new Map<number, number>();
  items.forEach((_, i) => size.set(root(i), (size.get(root(i)) ?? 0) + 1));
  return items.filter((_, i) => size.get(root(i))! < 3);
}

/**
 * Слияние рамок из нескольких ответов (целый план и куски): совпадающие (пересечение ≥ 50 % меньшей)
 * — один предмет; тип — по большинству, рамка — средняя.
 */
export function mergeBoxes(items: VlmFurniture[]): VlmFurniture[] {
  const groups: VlmFurniture[][] = [];
  for (const it of items) {
    // Рамки разных типов — один предмет, только если почти совпадают (ТВ на тумбе у дивана — разные).
    const g = groups.find((gr) => gr.some((b) => inter(b, it) >= 0.5 * Math.min(area(b), area(it)) && (b.label === it.label || inter(b, it) >= 0.5 * (area(b) + area(it) - inter(b, it)))));
    if (g) g.push(it);
    else groups.push([it]);
  }
  return groups.map((g) => {
    const votes = new Map<string, number>();
    for (const b of g) votes.set(b.label, (votes.get(b.label) ?? 0) + 1);
    const label = [...votes].sort((a, b) => b[1] - a[1])[0]![0];
    const same = g.filter((b) => b.label === label);
    const avg = (k: 'x1' | 'y1' | 'x2' | 'y2') => same.reduce((s, b) => s + b[k], 0) / same.length;
    return { label, x1: avg('x1'), y1: avg('y1'), x2: avg('x2'), y2: avg('y2') };
  });
}

// ---------------------------------------------------------------- рамки → мебель у стен

const TYPES: Record<string, FurnitureType> = {
  bed: 'bed', sofa: 'sofa', wardrobe: 'wardrobe', closet: 'wardrobe', kitchen: 'kitchen', dining_table: 'dining-table', table: 'dining-table',
  desk: 'desk', tv: 'tv', bathtub: 'bath', bath: 'bath', shower: 'shower', toilet: 'toilet', sink: 'sink-mirror', washbasin: 'sink-mirror',
  washing_machine: 'washer', washer: 'washer',
};

/** Сантехника есть и на планах БТИ — по ней одной не скажешь, что мебель на плане нарисована. */
const PLUMBING: FurnitureType[] = ['bath', 'shower', 'toilet', 'sink-mirror', 'washer'];

/** Где на плане лежит картинка: нормированные 0–1000 → мм. */
export interface ImageFrame { x0: number; y0: number; widthMm: number; heightMm: number }

/** Типовые глубины: рамки модели бывают с запасом, а глубина влияет на розетки за мебелью. */
const MAX_DEPTH: Partial<Record<FurnitureType, number>> = {
  bed: 2300, wardrobe: 700, kitchen: 650, sofa: 1100, tv: 500, desk: 800, toilet: 750, 'sink-mirror': 600, washer: 650, bath: 850,
};

/** Нижние пределы глубины: рамка бывает срезана стеной соседнего куска помещения. */
const MIN_DEPTH: Partial<Record<FurnitureType, number>> = {
  bath: 650, shower: 700, toilet: 600, 'sink-mirror': 400, washer: 500, wardrobe: 400, kitchen: 550, sofa: 700, tv: 300, desk: 500,
};

interface Fit { wall: Wall; along: [number, number]; across: [number, number] }

function fits(room: Room, box: { x1: number; y1: number; x2: number; y2: number }): Fit[] {
  const corners = [{ x: box.x1, y: box.y1 }, { x: box.x2, y: box.y1 }, { x: box.x2, y: box.y2 }, { x: box.x1, y: box.y2 }];
  return roomWalls(room).map((wall) => {
    const pr = corners.map((p) => projectToWall(wall, p));
    return {
      wall,
      along: [Math.min(...pr.map((p) => p.posMm)), Math.max(...pr.map((p) => p.posMm))] as [number, number],
      across: [Math.min(...pr.map((p) => p.offsetMm)), Math.max(...pr.map((p) => p.offsetMm))] as [number, number],
    };
  }).filter((f) => {
    // Рамка напротив стены хотя бы наполовину и не за ней.
    const lo = Math.max(0, f.along[0]);
    const hi = Math.min(f.wall.lengthMm, f.along[1]);
    return hi - lo >= 0.5 * (f.along[1] - f.along[0]) && f.across[1] > 0;
  });
}

const gap = (f: Fit) => Math.max(0, f.across[0]);
const alongLen = (f: Fit) => f.along[1] - f.along[0];
const acrossLen = (f: Fit) => f.across[1] - f.across[0];

function chooseWall(type: FurnitureType, list: Fit[]): Fit | undefined {
  if (!list.length) return undefined;
  const nearest = (xs: Fit[]) => xs.reduce((a, b) => (gap(b) < gap(a) ? b : a));
  if (type === 'bed') {
    // Изголовье — на стене поперёк длинной стороны кровати.
    const head = list.filter((f) => acrossLen(f) >= alongLen(f) * 1.05);
    return nearest(head.length ? head : list);
  }
  if (type === 'kitchen') {
    const close = list.filter((f) => gap(f) <= 400);
    return close.length ? close.reduce((a, b) => (alongLen(b) > alongLen(a) ? b : a)) : nearest(list);
  }
  return nearest(list);
}

const MATTRESS = [900, 1200, 1400, 1600, 1800, 2000];

/**
 * Рамки → мебель. Предметы без своего типа (кресла, «прочее») и вне помещений пропускаются;
 * один предмет одного типа на место (повторы модели сливаются).
 */
export function furnitureFromBoxes(rooms: Room[], items: VlmFurniture[], frame: ImageFrame): WallFurniture[] {
  const res: WallFurniture[] = [];
  const mm = (x: number, y: number) => ({ x: frame.x0 + (x / 1000) * frame.widthMm, y: frame.y0 + (y / 1000) * frame.heightMm });
  const polys = rooms.map((r) => normalizePolygon(r.polygon));
  for (const it of items) {
    const type = TYPES[it.label];
    if (!type) continue;
    const a = mm(it.x1, it.y1);
    const b = mm(it.x2, it.y2);
    const box = { x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) };
    // Помещение — где больше всего точек рамки (сетка 5×5).
    const votes = rooms.map(() => 0);
    for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
      const p = { x: box.x1 + ((i + 0.5) / 5) * (box.x2 - box.x1), y: box.y1 + ((j + 0.5) / 5) * (box.y2 - box.y1) };
      polys.forEach((poly, k) => { if (pointInPolygon(p, poly)) votes[k]!++; });
    }
    const best = votes.indexOf(Math.max(...votes));
    if (best < 0 || votes[best]! < 8) continue;
    const room = rooms[best]!;
    const fit = chooseWall(type, fits(room, box));
    if (!fit) continue;
    const L = fit.wall.lengthMm;
    const from = Math.max(0, fit.along[0]);
    const to = Math.min(L, fit.along[1]);
    const width = Math.round(to - from);
    if (width < 250) continue;
    const offset = gap(fit);
    // Стол, диван, рабочий стол могут стоять посреди комнаты; остальное — к стене (зазор на плане —
    // неточность рамки).
    const free = (type === 'dining-table' && offset > 300) || ((type === 'sofa' || type === 'desk') && offset > 400);
    let depth = Math.round(fit.across[1] - Math.max(0, fit.across[0]));
    if (!free) depth = Math.round(fit.across[1]);
    depth = Math.max(Math.min(depth, MAX_DEPTH[type] ?? depth), MIN_DEPTH[type] ?? 0);
    const f: WallFurniture = {
      id: '', type, room: room.id, wall: fit.wall.letter,
      centerMm: Math.round((from + to) / 2), widthMm: width, depthMm: Math.max(100, depth),
      ...(free ? { offsetMm: Math.round(offset) } : {}),
    };
    if (type === 'bed') {
      const want = width - 150;
      f.opts = { mattressMm: MATTRESS.reduce((x, y) => (Math.abs(y - want) < Math.abs(x - want) ? y : x)) };
    }
    if (type === 'kitchen') f.opts = { countertopMm: 900, items: defaultKitchenItems(width) };
    if (type === 'tv') f.opts = { tvCenterMm: room.type === 'bedroom' ? 1100 : 1200, standTopMm: 500 };
    if (type === 'desk') f.heightMm = 750;
    // Кровать уже 700 или короче 1500 — рамка модели не по предмету.
    if (type === 'bed' && (width < 700 || f.depthMm < 1500)) continue;
    // Повтор того же предмета (модель назвала дважды) — пропускаем.
    if (res.some((g) => g.type === type && g.room === room.id && g.wall === f.wall && Math.abs(g.centerMm - f.centerMm) < Math.max(g.widthMm, f.widthMm) / 2)) continue;
    res.push(f);
  }
  const counters = new Map<string, number>();
  for (const f of res) {
    const n = (counters.get(f.type) ?? 0) + 1;
    counters.set(f.type, n);
    f.id = `${f.type}-${n}`;
  }
  return res;
}

/** На плане нарисована мебель (а не только сантехника, как на БТИ). */
export function hasDrawnFurniture(furniture: WallFurniture[]): boolean {
  return furniture.length >= 3 && furniture.some((f) => !PLUMBING.includes(f.type) && f.type !== 'panel');
}

/**
 * Тип помещения по мебели — для помещений без названия на плане (тип угадан по планировке):
 * гарнитур — кухня, ванна или душ — санузел, только унитаз — туалет, кровать — спальня,
 * диван или ТВ — гостиная, стол — кабинет. Переименовывает только перетипизированные.
 */
export function typesFromFurniture(rooms: Room[], furniture: WallFurniture[], guessed: string[]): Room[] {
  const counters = new Map<RoomType, number>();
  for (const r of rooms) if (!guessed.includes(r.id)) counters.set(r.type, (counters.get(r.type) ?? 0) + 1);
  return rooms.map((r) => {
    const has = (t: FurnitureType) => furniture.some((f) => f.room === r.id && f.type === t);
    // «Туалет» с ванной или душем — санузел, даже если тип прочитан с плана (БТИ: только номер).
    if (r.type === 'wc' && (has('bath') || has('shower'))) {
      const auto = TYPE_NAMES.wc!;
      return { ...r, type: 'bathroom', name: r.name.startsWith(auto) ? TYPE_NAMES.bathroom! + r.name.slice(auto.length) : r.name };
    }
    if (!guessed.includes(r.id)) return r;
    let type: RoomType | undefined;
    let name: string | undefined;
    if (has('kitchen')) {
      type = 'kitchen';
      if ((has('sofa') || has('tv')) && areaM2(r.polygon) >= 18) name = 'Кухня-гостиная';
    } else if (has('bath') || has('shower')) type = 'bathroom';
    else if (has('toilet')) type = 'wc';
    else if (has('washer') && areaM2(r.polygon) < 8) type = 'laundry';
    else if (has('bed')) type = 'bedroom';
    else if (has('sofa') || has('tv')) type = 'living';
    else if (has('desk')) type = 'office';
    if (!type || (type === r.type && !name)) return r;
    const n = (counters.get(type) ?? 0) + 1;
    counters.set(type, n);
    return { ...r, type, name: name ?? `${TYPE_NAMES[type] ?? 'Помещение'}${n > 1 ? ' ' + n : ''}` };
  });
}

const WET_ROOMS: RoomType[] = ['bathroom', 'wc', 'laundry', 'boiler', 'sauna'];
const DRY_ROOMS: RoomType[] = ['living', 'bedroom', 'kids', 'office', 'hall', 'corridor', 'balcony'];

/** Предмет в помещении такого типа правдоподобен (иначе — ошибка модели или подписи). */
function plausible(f: WallFurniture, type: RoomType, hasKitchen: boolean): boolean {
  if (f.type === 'washer') return !['bedroom', 'kids', 'living', 'office', 'balcony'].includes(type);
  // Мойка на кухне — часть гарнитура; без гарнитура — не наша раковина у зеркала.
  if (f.type === 'sink-mirror' && (type === 'kitchen' || hasKitchen)) return false;
  if (PLUMBING.includes(f.type)) return !DRY_ROOMS.includes(type) && type !== 'kitchen';
  if (f.type === 'kitchen') return !WET_ROOMS.includes(type) && type !== 'bedroom' && type !== 'kids';
  return !WET_ROOMS.includes(type);
}

export interface DrawnFurniture {
  /** Помещения с уточнёнными по мебели типами. */
  rooms: Room[];
  furniture: WallFurniture[];
  /** На плане нарисована мебель — её берём за основу и не придумываем свою. */
  drawn: boolean;
  /** Сколько находок модели отброшено как неправдоподобные. */
  dropped: number;
}

/** Убрать неправдоподобное для типов помещений (вызывать после того, как пользователь подтвердил типы). */
export function plausibleFurniture(rooms: Room[], furniture: WallFurniture[]): WallFurniture[] {
  const typeOf = new Map(rooms.map((r) => [r.id, r.type]));
  return furniture.filter((f) => {
    const t = typeOf.get(f.room);
    return t !== undefined && plausible(f, t, furniture.some((g) => g.room === f.room && g.type === 'kitchen'));
  });
}

/** Мебель с плана целиком: рамки → мебель, типы помещений по ней, отбраковка неправдоподобного. */
export function drawnFurniture(rooms: Room[], items: VlmFurniture[], frame: ImageFrame, guessed: string[] = []): DrawnFurniture {
  const raw = furnitureFromBoxes(rooms, items, frame);
  const typed = typesFromFurniture(rooms, raw, guessed);
  const furniture = plausibleFurniture(typed, raw);
  return { rooms: typed, furniture, drawn: hasDrawnFurniture(furniture), dropped: raw.length - furniture.length };
}
