// Черновая расстановка мебели по практике монтажа: от неё зависят точки электрики (розетки
// и выключатели у кровати, ТВ-зона, розетки над столешницей, стиральная машина). Мебель черновая —
// её двигают и удаляют в редакторе.
//
// Для каждого помещения по его типу — набор предметов; каждый ставится к стене перебором позиций
// с оценкой. Ограничения: не заходить в зону открывания дверей и проход перед ними, не загораживать
// окна высокой мебелью, оставлять проходы (перед шкафом, у изножья кровати, у стульев), не выходить
// за контур помещения.

import type { KitchenItem, Plan, Pt, Room, WallFurniture, FurnitureType } from '../plan/model.js';
import { normalizePolygon, pointInPolygon, roomOpenings, roomWalls, wallByRef, wallPoint, type Wall } from '../plan/geometry.js';
import { resolveBrief, type Brief } from '../plan/brief.js';
import { bedCenterOffset } from './rules.js';

interface Box { x0: number; y0: number; x1: number; y1: number }

export interface FurnishOptions {
  /** Не трогать помещения, где мебель уже есть (по умолчанию да). */
  keepExisting?: boolean;
  /** Только щит у входа — мебель взята с чертежа, свою не придумываем. */
  panelOnly?: boolean;
}

/** Типовая раскладка гарнитура под длину (от левого края). */
export function defaultKitchenItems(width: number): KitchenItem[] {
  const items: KitchenItem[] = [];
  let x = 0;
  const push = (kind: KitchenItem['kind'], w: number) => {
    if (x + w > width) return;
    items.push({ kind, fromMm: x, widthMm: w });
    x += w;
  };
  // Обязательны мойка и плита; холодильник — если гарнитур от 1,8 м (иначе стоит отдельно);
  // посудомойка — на остаток (600 или узкая 450).
  if (width >= 1800) push('fridge', 600);
  push('sink', 600);
  const spare = width - x - 600;
  if (spare >= 600) push('dishwasher', 600);
  else if (spare >= 450) push('dishwasher', 450);
  const hobAt = x;
  push('hob', 600);
  if (items.some((i) => i.kind === 'hob')) items.push({ kind: 'oven', fromMm: hobAt, widthMm: 600 });
  if (width - x >= 300) push('cabinet', width - x);
  return items;
}

/**
 * Расставить основную мебель. Уже стоящая (с чертежа или от пользователя) остаётся и учитывается:
 * в каждом помещении добавляется только недостающая основная мебель по его типу. keepExisting: false —
 * всё заново. Стиральная машина — одна на квартиру: санузел, иначе в гарнитур, иначе прихожая.
 */
export function furnishPlan(plan: Plan, opts: FurnishOptions = {}): WallFurniture[] {
  const keep = opts.keepExisting ?? true;
  const brief = resolveBrief(plan.brief);
  const res: WallFurniture[] = keep ? [...plan.furniture] : plan.furniture.filter((f) => f.type === 'panel');
  if (!opts.panelOnly) {
    for (const room of plan.rooms) {
      const existing = res.filter((f) => f.room === room.id && f.type !== 'panel');
      res.push(...furnishRoom(plan, room, brief, existing));
    }
    placeWasher(plan, res);
  }
  if (!res.some((f) => f.type === 'panel')) {
    const panel = placePanel(plan, res);
    if (panel) res.push(panel);
  }
  // Номера — уникальные (повторная расстановка не должна совпасть с уже стоящей мебелью).
  const used = new Set<string>();
  for (const f of res) {
    let id = f.id;
    for (let k = 2; used.has(id); k++) id = `${f.id}-${k}`;
    f.id = id;
    used.add(id);
  }
  return res;
}

const hasWasher = (list: WallFurniture[]) =>
  list.some((f) => f.type === 'washer' || (f.type === 'kitchen' && f.opts?.items?.some((i) => i.kind === 'washer')));

/** Стиральная машина, если её нет: в санузел; не влезает — в гарнитур вместо шкафа; иначе в прихожую. */
function placeWasher(plan: Plan, res: WallFurniture[]): void {
  if (hasWasher(res)) return;
  const spec: Spec = { type: 'washer', width: 600, depth: 600, front: 400 };
  for (const type of ['bathroom', 'laundry'] as const) {
    for (const room of plan.rooms.filter((r) => r.type === type)) {
      const ctx = makeCtx(plan, room);
      blockExisting(ctx, res.filter((f) => f.room === room.id));
      const f = place(ctx, spec);
      if (f) { res.push(f); return; }
    }
  }
  // Под столешницу гарнитура — вместо шкафа шириной от 600.
  for (let i = 0; i < res.length; i++) {
    const k = res[i]!;
    if (k.type !== 'kitchen' || !k.opts?.items) continue;
    const cab = k.opts.items.find((it) => it.kind === 'cabinet' && it.widthMm >= 600);
    if (!cab) continue;
    const items = k.opts.items.flatMap((it) => (it !== cab ? [it] : [
      { kind: 'washer' as const, fromMm: it.fromMm, widthMm: 600 },
      ...(it.widthMm - 600 >= 300 ? [{ kind: 'cabinet' as const, fromMm: it.fromMm + 600, widthMm: it.widthMm - 600 }] : []),
    ]));
    res[i] = { ...k, opts: { ...k.opts, items } };
    return;
  }
  for (const type of ['kitchen', 'hall', 'corridor'] as const) {
    for (const room of plan.rooms.filter((r) => r.type === type)) {
      const ctx = makeCtx(plan, room);
      blockExisting(ctx, res.filter((f) => f.room === room.id));
      const f = place(ctx, spec);
      if (f) { res.push(f); return; }
    }
  }
}

/** Уже стоящая мебель — препятствие (с проходом 300 мм спереди). */
function blockExisting(ctx: Ctx, list: WallFurniture[]): void {
  for (const f of list) {
    let w: Wall;
    try { w = wallByRef(ctx.room, f.wall); } catch { continue; }
    ctx.blocked.push(boxOf(w, f.centerMm, f.widthMm, (f.offsetMm ?? 0) + f.depthMm, 0, f.type === 'panel' ? 0 : 300));
  }
}

// ---------------------------------------------------------------- помещение

interface Ctx {
  plan: Plan;
  room: Room;
  walls: Wall[];
  poly: Pt[];
  blocked: Box[];
  /** Окна по стенам: [от, до] вдоль стены. */
  windows: Map<number, [number, number][]>;
  doors: Map<number, [number, number][]>;
  out: WallFurniture[];
}

interface Spec {
  type: FurnitureType;
  width: number;
  depth: number;
  /** Занимаемая площадь сверх самого предмета: по бокам (тумбы) и спереди (проход). */
  side?: number;
  front?: number;
  /** Можно ли под окном (стол, гарнитур с мойкой). */
  underWindow?: boolean;
  /** Ширина может уменьшаться до min (шкаф, гарнитур). */
  minWidth?: number;
  heightMm?: number;
  opts?: WallFurniture['opts'];
  /** Оценка позиции: стена, центр, ширина. Больше — лучше; null — нельзя. */
  score?: (w: Wall, c: number, width: number) => number | null;
}

function boxOf(w: Wall, c: number, width: number, depth: number, side = 0, front = 0): Box {
  const pts = [
    wallPoint(w, c - width / 2 - side, 0), wallPoint(w, c + width / 2 + side, 0),
    wallPoint(w, c + width / 2 + side, depth + front), wallPoint(w, c - width / 2 - side, depth + front),
  ];
  return { x0: Math.min(...pts.map((p) => p.x)), y0: Math.min(...pts.map((p) => p.y)), x1: Math.max(...pts.map((p) => p.x)), y1: Math.max(...pts.map((p) => p.y)) };
}

const overlap = (a: Box, b: Box) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 1 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 1;

function insideRoom(ctx: Ctx, b: Box): boolean {
  const e = 2;
  return [{ x: b.x0 + e, y: b.y0 + e }, { x: b.x1 - e, y: b.y0 + e }, { x: b.x1 - e, y: b.y1 - e }, { x: b.x0 + e, y: b.y1 - e }, { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }]
    .every((p) => pointInPolygon(p, ctx.poly));
}

function makeCtx(plan: Plan, room: Room): Ctx {
  const walls = roomWalls(room);
  const poly = normalizePolygon(room.polygon);
  const blocked: Box[] = [];
  const windows = new Map<number, [number, number][]>();
  const doors = new Map<number, [number, number][]>();
  for (const [wi, list] of roomOpenings(plan, room)) {
    const w = walls[wi]!;
    for (const o of list) {
      if (o.kind === 'door') {
        doors.set(wi, [...(doors.get(wi) ?? []), [o.fromMm, o.toMm]]);
        // Зона открывания (полотно в эту сторону) или проход перед дверью.
        const width = o.toMm - o.fromMm;
        const depth = o.door?.swingInto === room.id && !o.door.portal ? width + 100 : 700;
        blocked.push(boxOf(w, (o.fromMm + o.toMm) / 2, width + 100, depth));
      } else {
        windows.set(wi, [...(windows.get(wi) ?? []), [o.fromMm, o.toMm]]);
      }
    }
  }
  return { plan, room, walls, poly, blocked, windows, doors, out: [] };
}

const hits = (list: [number, number][] | undefined, a: number, b: number) => (list ?? []).some(([f, t]) => Math.min(b, t) - Math.max(a, f) > 1);

/** Поставить предмет: перебор стен и позиций, лучшая оценка. */
function place(ctx: Ctx, spec: Spec, walls = ctx.walls): WallFurniture | null {
  let best: { w: Wall; c: number; width: number; s: number } | undefined;
  for (const w of walls) {
    const widths = [spec.width];
    if (spec.minWidth) {
      for (let x = spec.width - 200; x >= spec.minWidth; x -= 200) widths.push(x);
    }
    for (const width of widths) {
      if (width + 2 * (spec.side ?? 0) > w.lengthMm + 1) continue;
      for (let c = width / 2 + (spec.side ?? 0); c <= w.lengthMm - width / 2 - (spec.side ?? 0) + 0.1; c += 50) {
        const a = c - width / 2;
        const b = c + width / 2;
        if (hits(ctx.doors.get(w.index), a - 50, b + 50)) continue;
        if (!spec.underWindow && hits(ctx.windows.get(w.index), a, b)) continue;
        const box = boxOf(w, c, width, spec.depth, spec.side ?? 0, spec.front ?? 0);
        if (!insideRoom(ctx, boxOf(w, c, width, spec.depth, spec.side ?? 0, 0))) continue;
        if (ctx.blocked.some((x) => overlap(x, box))) continue;
        const s = spec.score ? spec.score(w, c, width) : 0;
        if (s === null) continue;
        // При прочих равных — шире и дальше от дверей.
        const total = s + width / 10000;
        if (!best || total > best.s) best = { w, c, width, s: total };
      }
      if (best) break; // нашлось на полной ширине — уже не сужаем
    }
  }
  if (!best) return null;
  const f: WallFurniture = {
    id: `auto-${ctx.room.id}-${spec.type}-${ctx.out.length + 1}`,
    type: spec.type, room: ctx.room.id, wall: best.w.index, centerMm: Math.round(best.c), widthMm: Math.round(best.width), depthMm: spec.depth,
    ...(spec.heightMm ? { heightMm: spec.heightMm } : {}),
    ...(spec.opts ? { opts: spec.opts } : {}),
  };
  ctx.blocked.push(boxOf(best.w, best.c, best.width, spec.depth, spec.side ?? 0, spec.front ?? 0));
  ctx.out.push(f);
  return f;
}

const wallsWith = (ctx: Ctx, kind: 'windows' | 'doors') => new Set([...ctx[kind].keys()]);
/** Стена соседняя (перпендикулярная, через угол) к стене j. */
const adjacent = (ctx: Ctx, w: Wall, j: number) => {
  const n = ctx.walls.length;
  return (w.index + 1) % n === j || (w.index - 1 + n) % n === j;
};
/** Противоположная стена: параллельная, смотрит навстречу. */
const opposite = (a: Wall, b: Wall) => a.inward.x * b.inward.x + a.inward.y * b.inward.y < -0.99;
/** Расстояние между параллельными стенами. */
const gap = (a: Wall, b: Wall) => Math.abs((b.a.x - a.a.x) * a.inward.x + (b.a.y - a.a.y) * a.inward.y);
/** Позиция на стене b напротив точки c стены a. */
const facing = (a: Wall, c: number, b: Wall) => {
  const p = wallPoint(a, c, 0);
  return (p.x - b.a.x) * b.dir.x + (p.y - b.a.y) * b.dir.y;
};

function furnishRoom(plan: Plan, room: Room, brief: Brief, existing: WallFurniture[] = []): WallFurniture[] {
  const ctx = makeCtx(plan, room);
  blockExisting(ctx, existing);
  const winWalls = wallsWith(ctx, 'windows');
  // Ширина помещения — по габариту: у Г-образного короткая стенка выступа — не ширина.
  const xs = ctx.poly.map((p) => p.x);
  const ys = ctx.poly.map((p) => p.y);
  const minDim = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  // Предмет этого типа уже стоит — берём его (стена — номером), иначе ставим.
  const put = (spec: Spec): WallFurniture | null => {
    const had = existing.find((f) => f.type === spec.type);
    if (had) {
      try { return { ...had, wall: wallByRef(room, had.wall).index }; } catch { return null; }
    }
    return place(ctx, spec);
  };
  const bedroomSet = (kids: boolean) => {
    const mattress = kids ? 900 : minDim >= 2800 ? 1600 : 1400;
    const ref = bedCenterOffset(mattress, 'window-wall');
    // Кровать изголовьем к стене без окна, рядом со стеной с окном: ось — по формуле от стены с окном.
    const bed = put({
      type: 'bed', width: mattress + 100, depth: 2100, side: kids ? 0 : 450, front: 600,
      opts: { mattressMm: mattress },
      score: (w, c) => {
        let s = 0;
        for (const j of winWalls) {
          if (!adjacent(ctx, w, j)) continue;
          const atStart = (w.index - 1 + ctx.walls.length) % ctx.walls.length === j;
          const want = atStart ? ref : w.lengthMm - ref;
          s = Math.max(s, 10 - Math.abs(c - want) / 200);
        }
        if (ctx.doors.has(w.index)) s -= 3;
        return s;
      },
    });
    // Шкаф — сбоку от кровати (стена, перпендикулярная изголовью), не у окна.
    put({
      type: 'wardrobe', width: 2400, minWidth: 1000, depth: 600, front: 500,
      score: (w) => (bed && adjacent(ctx, w, bed.wall as number) ? 3 : 0) + (winWalls.has(w.index) ? -5 : 0),
    });
    if (!kids && bed) {
      // ТВ напротив кровати, по её оси.
      const bw = ctx.walls[bed.wall as number]!;
      put({
        type: 'tv', width: 1200, minWidth: 800, depth: 400, front: 300,
        opts: { tvCenterMm: 1100, standTopMm: 500 },
        score: (w, c) => (opposite(w, bw) ? 10 - Math.abs(c - facing(bw, bed.centerMm, w)) / 300 : null),
      });
    }
    if (kids) put(deskSpec(ctx, winWalls));
  };
  const areaM2 = Math.abs(ctx.poly.reduce((acc, p, i) => { const q = ctx.poly[(i + 1) % ctx.poly.length]!; return acc + p.x * q.y - q.x * p.y; }, 0)) / 2e6;
  switch (room.type) {
    case 'bedroom':
    case 'kids': {
      bedroomSet(room.type === 'kids');
      break;
    }
    case 'office': {
      put(deskSpec(ctx, winWalls));
      put({ type: 'wardrobe', width: 1600, minWidth: 800, depth: 600, front: 500, score: (w) => (winWalls.has(w.index) ? -5 : 0) });
      break;
    }
    case 'living': {
      // Квартира без спальни (однушка, студия): комната — и спальня. Кровать, шкаф, ТВ напротив
      // кровати; диван — если комната большая и он помещается.
      if (!plan.rooms.some((r) => r.type === 'bedroom' || r.type === 'kids')) {
        bedroomSet(false);
        if (areaM2 >= 18) put({ type: 'sofa', width: 2000, minWidth: 1600, depth: 900, front: 600, score: (w) => (winWalls.has(w.index) ? -2 : 0) });
        if (!plan.rooms.some((r) => r.type === 'office')) put(deskSpec(ctx, winWalls));
        break;
      }
      // Диван и ТВ — на противоположных стенах, ТВ напротив центра дивана; экран не у окна (блики).
      let sofa: WallFurniture | null = null;
      sofa = put({
        type: 'sofa', width: 2200, minWidth: 1800, depth: 950, front: 300,
        score: (w, c) => {
          const tvWall = ctx.walls.find((x) => opposite(x, w) && gap(w, x) >= 2600);
          if (!tvWall) return null;
          const t = facing(w, c, tvWall);
          if (t < 800 || t > tvWall.lengthMm - 800) return null;
          if (hits(ctx.doors.get(tvWall.index), t - 900, t + 900)) return null;
          return 5 + Math.min(gap(w, tvWall), 4500) / 1000 - (winWalls.has(tvWall.index) ? 2 : 0) - Math.abs(c - w.lengthMm / 2) / 2000;
        },
      });
      if (sofa) {
        const sw = ctx.walls[sofa.wall as number]!;
        put({
          type: 'tv', width: 1600, minWidth: 1000, depth: 450, front: 300,
          opts: { tvCenterMm: 1200, standTopMm: 500 },
          score: (w, c) => (opposite(w, sw) ? 10 - Math.abs(c - facing(sw, sofa!.centerMm, w)) / 200 : null),
        });
      }
      if (!plan.rooms.some((r) => r.type === 'office')) put(deskSpec(ctx, winWalls));
      break;
    }
    case 'kitchen': {
      // Гарнитур — на самой длинной глухой стене; холодильник с края подальше от окна.
      const k = put({
        type: 'kitchen', width: 3600, minWidth: 1800, depth: 600, front: 900,
        score: (w) => (winWalls.has(w.index) ? -4 : 0) + w.lengthMm / 1000 + ([...winWalls].some((j) => adjacent(ctx, w, j)) ? 1 : 0),
      });
      if (k && !existing.some((f) => f.type === 'kitchen')) {
        const w = ctx.walls[k.wall as number]!;
        const items = defaultKitchenItems(k.widthMm);
        // Окно у начала стены — разворачиваем: мойка ближе к окну, холодильник у дальнего края.
        const winAtStart = [...winWalls].some((j) => (w.index - 1 + ctx.walls.length) % ctx.walls.length === j);
        k.opts = { countertopMm: 900, items: winAtStart ? items.map((i) => ({ ...i, fromMm: k.widthMm - i.fromMm - i.widthMm })) : items };
      }
      put({ type: 'dining-table', width: 1200, minWidth: 800, depth: 800, side: 0, front: 700, underWindow: true, score: (w) => (winWalls.has(w.index) ? 2 : 0) });
      break;
    }
    case 'bathroom': {
      const longest = Math.max(...ctx.walls.map((w) => w.lengthMm));
      if (longest >= 1700) put({ type: 'bath', width: 1700, minWidth: 1500, depth: 750, front: 300, score: (w) => (ctx.doors.has(w.index) ? -3 : 0) });
      else put({ type: 'shower', width: 900, depth: 900, front: 300 });
      put({ type: 'sink-mirror', width: 600, depth: 500, front: 400 });
      put({ type: 'toilet', width: 400, depth: 650, side: 200, front: 500 });
      // Стиральная машина — одна на квартиру, ставится после всех помещений (placeWasher).
      put({ type: 'towel-rail', width: 500, depth: 100, front: 200 });
      break;
    }
    case 'wc': {
      // Унитаз — у стены напротив двери.
      put({ type: 'toilet', width: 400, depth: 650, side: 150, front: 400, score: (w) => (ctx.doors.has(w.index) ? -5 : 0) });
      break;
    }
    case 'laundry': {
      if (!existing.some((f) => f.type === 'washer')) {
        place(ctx, { type: 'washer', width: 600, depth: 600, front: 500 });
        place(ctx, { type: 'washer', width: 600, depth: 600, front: 500 });
      }
      break;
    }
    case 'hall':
    case 'corridor': {
      // Шкаф, если коридор позволяет оставить проход 900 мм.
      const depth = Math.min(600, minDim - 900);
      if (depth >= 350) put({ type: 'wardrobe', width: 2000, minWidth: 800, depth, front: 0 });
      break;
    }
    default:
      break;
  }
  void brief;
  return ctx.out;
}

/** Рабочий стол — у окна: на соседней с окном стене, ближе к окну. */
function deskSpec(ctx: Ctx, winWalls: Set<number>): Spec {
  return {
    type: 'desk', width: 1200, minWidth: 900, depth: 600, front: 700, heightMm: 750,
    score: (w, c) => {
      let s = -2;
      for (const j of winWalls) {
        if (!adjacent(ctx, w, j)) continue;
        const atStart = (w.index - 1 + ctx.walls.length) % ctx.walls.length === j;
        s = Math.max(s, 5 - (atStart ? c : w.lengthMm - c) / 1000);
      }
      return s;
    },
  };
}

/** Щит — в помещении с входной дверью, на стене у двери. */
function placePanel(plan: Plan, furniture: WallFurniture[]): WallFurniture | null {
  const entrance = plan.doors.find((d) => d.entrance);
  const room = entrance && plan.rooms.find((r) => r.id === entrance.swingInto);
  if (!room) return null;
  const ctx = makeCtx(plan, room);
  // Уже расставленное в этом помещении — тоже препятствие.
  blockExisting(ctx, furniture.filter((x) => x.room === room.id));
  const doorWall = [...ctx.doors.entries()].find(([wi, list]) => list.some(([a, b]) => {
    const w = ctx.walls[wi]!;
    const p = wallPoint(w, (a + b) / 2, 0);
    return Math.hypot(p.x - entrance!.at.x, p.y - entrance!.at.y) < 600;
  }));
  return place(ctx, {
    type: 'panel', width: 300, depth: 120, front: 0,
    score: (w, c) => {
      if (!doorWall) return 0;
      if (w.index !== doorWall[0]) return adjacent(ctx, w, doorWall[0]) ? 1 : -2;
      const [a, b] = doorWall[1][0]!;
      return 5 - Math.min(Math.abs(c - a), Math.abs(c - b)) / 500;
    },
  });
}
