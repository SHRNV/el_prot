// Правка помещений после распознавания: разделить помещение линией и объединить два соседних.
// Мебель, светильники, двери и щит переносятся вслед за контурами: мебель — к ближайшей стене
// нового помещения, точки — в то помещение, где оказались.

import { clipHalf, dilate, erode, traceOrthogonal } from '../import/raster.js';
import { normalizePolygon, pointInPolygon, projectToWall, roomWalls, signedArea, wallByRef, wallOfPoint, wallPoint } from './geometry.js';
import type { Plan, Pt, Room } from './model.js';

export type EditResult = { plan: Plan; error?: undefined } | { plan?: undefined; error: string };

const freeId = (plan: Plan): string => {
  let n = 1;
  while (plan.rooms.some((r) => r.id === `R${n}`)) n++;
  return `R${n}`;
};

const m2 = (poly: Pt[]) => Math.abs(signedArea(poly)) / 1e6;

/** Помещение, в котором точка (или ближайшее по стене). */
function roomAt(rooms: Room[], p: Pt): Room | undefined {
  return rooms.find((r) => pointInPolygon(p, normalizePolygon(r.polygon)))
    ?? rooms.map((r) => ({ r, w: wallOfPoint(r, p, 600) })).find((x) => x.w)?.r;
}

/**
 * Перенос ссылок после замены помещений: старые помещения (по id) → новые. Мебель — по точке у стены
 * к ближайшей стене нового помещения; светильники и щит — по точке; двери — по помещению, на стене
 * которого лежат (дверь между слитыми помещениями исчезает).
 */
function rehome(plan: Plan, old: Room[], fresh: Room[], dropDoorsBetween?: [string, string]): Plan {
  const rooms = plan.rooms.filter((r) => !old.some((o) => o.id === r.id)).concat(fresh);
  const oldIds = new Set(old.map((r) => r.id));
  const furniture = plan.furniture.flatMap((f) => {
    if (!oldIds.has(f.room)) return [f];
    const was = old.find((r) => r.id === f.room)!;
    let anchor: Pt;
    try { anchor = wallPoint(wallByRef(was, f.wall), f.centerMm, 0); } catch { return []; }
    const inner = (() => { try { return wallPoint(wallByRef(was, f.wall), f.centerMm, (f.offsetMm ?? 0) + f.depthMm / 2); } catch { return anchor; } })();
    const target = roomAt(fresh, inner) ?? roomAt(fresh, anchor);
    if (!target) return [];
    // Ближайшая стена нового помещения к точке крепления.
    let best: { letter: string; pos: number; d: number } | undefined;
    for (const w of roomWalls(target)) {
      const { posMm, offsetMm } = projectToWall(w, anchor);
      if (posMm < -50 || posMm > w.lengthMm + 50) continue;
      const d = Math.abs(offsetMm);
      if (!best || d < best.d) best = { letter: w.letter, pos: Math.min(Math.max(posMm, f.widthMm / 2), w.lengthMm - f.widthMm / 2), d };
    }
    if (!best) return [];
    return [{ ...f, room: target.id, wall: best.letter, centerMm: Math.round(best.pos) }];
  });
  const lights = plan.lights?.map((l) => (oldIds.has(l.room) ? { ...l, room: roomAt(fresh, l.at)?.id ?? l.room } : l));
  const doors = plan.doors.flatMap((d) => {
    const on = fresh.filter((r) => wallOfPoint(r, d.at, 400));
    if (dropDoorsBetween && !d.entrance) {
      // Дверь между слитыми помещениями: оба старых помещения на ней, а новое — одно.
      const was = old.filter((r) => wallOfPoint(r, d.at, 400)).map((r) => r.id);
      if (was.includes(dropDoorsBetween[0]) && was.includes(dropDoorsBetween[1])) return [];
    }
    if (!oldIds.has(d.swingInto)) return [d];
    return [{ ...d, swingInto: on[0]?.id ?? fresh[0]!.id }];
  });
  const panelAt = plan.panelAt && oldIds.has(plan.panelAt.room) ? { ...plan.panelAt, room: roomAt(fresh, plan.panelAt.at)?.id ?? fresh[0]!.id } : plan.panelAt;
  return { ...plan, rooms, furniture, lights, doors, panelAt };
}

/**
 * Разделить помещение линией от a до b: линия почти горизонтальная — разрез по горизонтали на её
 * высоте, иначе по вертикали. Между частями — проход без двери (портал) во всю ширину разреза.
 */
export function splitRoomByLine(plan: Plan, roomId: string, a: Pt, b: Pt): EditResult {
  const room = plan.rooms.find((r) => r.id === roomId);
  if (!room) return { error: 'Нет такого помещения' };
  const poly = normalizePolygon(room.polygon);
  const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
  const axis = horizontal ? 'y' : 'x';
  // Линия рядом с углом помещения (продолжение стены) прилипает к нему: без щепки в пару мм
  // и с проходом ровно между стенами.
  let at = Math.round((a[axis] + b[axis]) / 2 / 10) * 10;
  const near = poly.map((p) => p[axis]).filter((v) => Math.abs(v - at) <= 150).sort((u, v) => Math.abs(u - at) - Math.abs(v - at))[0];
  if (near !== undefined) at = near;
  const low = clipHalf(poly, axis, at, true);
  const high = clipHalf(poly, axis, at, false);
  if (low.length < 4 || high.length < 4 || m2(low) < 0.5 || m2(high) < 0.5) return { error: 'Линия разреза должна пересекать помещение, части — от 0,5 м²' };
  // Большая часть остаётся прежним помещением.
  const [keep, other] = m2(low) >= m2(high) ? [low, high] : [high, low];
  const id = freeId(plan);
  const fresh: Room[] = [
    { ...room, polygon: keep },
    { id, name: 'Новое помещение', type: room.type, polygon: other, ...(room.ceilingMm ? { ceilingMm: room.ceilingMm } : {}) },
  ];
  const next = rehome(plan, [room], fresh);
  // Проход между частями — по всей ширине разреза.
  const along = horizontal ? 'x' : 'y';
  const onCut = low.filter((p) => Math.abs(p[axis] - at) < 1).map((p) => p[along]);
  if (onCut.length >= 2) {
    const lo = Math.min(...onCut);
    const hi = Math.max(...onCut);
    const mid = (lo + hi) / 2;
    let k = 1;
    while (next.doors.some((d) => d.id === `D${k}`)) k++;
    const doorId = `D${k}`;
    next.doors = [...next.doors, {
      id: doorId, at: horizontal ? { x: Math.round(mid), y: at } : { x: at, y: Math.round(mid) },
      widthMm: Math.max(600, Math.round((hi - lo - 100) / 10) * 10), swingInto: id, hinge: 'left', portal: true,
    }];
  }
  return { plan: next };
}

/** Ближайшее расстояние между контурами двух помещений (по вершинам и рёбрам). */
function gapBetween(a: Pt[], b: Pt[]): number {
  const segDist = (p: Pt, s: Pt, e: Pt) => {
    const vx = e.x - s.x;
    const vy = e.y - s.y;
    const t = Math.max(0, Math.min(1, ((p.x - s.x) * vx + (p.y - s.y) * vy) / (vx * vx + vy * vy || 1)));
    return Math.hypot(p.x - (s.x + t * vx), p.y - (s.y + t * vy));
  };
  let best = Infinity;
  for (const [P, Q] of [[a, b], [b, a]] as const) {
    for (const p of P) Q.forEach((s, i) => { best = Math.min(best, segDist(p, s, Q[(i + 1) % Q.length]!)); });
  }
  return best;
}

/** Помещения, с которыми можно объединить (через стену до 600 мм). */
export function roomNeighborsOf(plan: Plan, roomId: string): Room[] {
  const room = plan.rooms.find((r) => r.id === roomId);
  if (!room) return [];
  const p = normalizePolygon(room.polygon);
  return plan.rooms.filter((r) => r.id !== roomId && gapBetween(p, normalizePolygon(r.polygon)) <= 600);
}

/**
 * Объединить два соседних помещения: контур — общий, перегородка между ними (до 600 мм) — внутрь.
 * Остаётся первое (его название и тип), второе исчезает; дверь между ними — тоже.
 */
export function mergeRoomsInPlan(plan: Plan, keepId: string, dropId: string): EditResult {
  const A = plan.rooms.find((r) => r.id === keepId);
  const B = plan.rooms.find((r) => r.id === dropId);
  if (!A || !B) return { error: 'Нет такого помещения' };
  const pa = normalizePolygon(A.polygon);
  const pb = normalizePolygon(B.polygon);
  const gap = gapBetween(pa, pb);
  if (gap > 600) return { error: `«${B.name}» не граничит с «${A.name}»` };
  // Растр 20 мм: оба контура, затем закрытие щели между ними.
  const g = 20;
  const all = [...pa, ...pb];
  const pad = Math.ceil(gap / g) + 4;
  const x0 = Math.min(...all.map((p) => p.x)) - pad * g;
  const y0 = Math.min(...all.map((p) => p.y)) - pad * g;
  const W = Math.ceil((Math.max(...all.map((p) => p.x)) - x0) / g) + pad;
  const H = Math.ceil((Math.max(...all.map((p) => p.y)) - y0) / g) + pad;
  let m: Uint8Array = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = { x: x0 + (x + 0.5) * g, y: y0 + (y + 0.5) * g };
    if (pointInPolygon(c, pa) || pointInPolygon(c, pb)) m[y * W + x] = 1;
  }
  const k = Math.ceil(gap / g) + 2;
  if (gap > g / 2) m = erode(dilate(m, W, H, k, k), W, H, k, k);
  const cells = traceOrthogonal(m, W, H, 1, 1);
  if (cells.length < 4) return { error: 'Не удалось построить общий контур' };
  const polygon = cells.map((p) => ({ x: Math.round(x0 + p.x * g), y: Math.round(y0 + p.y * g) }));
  return { plan: rehome(plan, [A, B], [{ ...A, polygon }], [keepId, dropId]) };
}

// ---------------------------------------------------------------- проёмы: вид

/** Вид проёма для проверки: дверь между помещениями, проход без двери, вход, балконная дверь, окно. */
export type OpeningKind = 'door' | 'opening' | 'entrance' | 'balcony' | 'window';

export const OPENING_NAMES: Record<OpeningKind, string> = {
  door: 'Дверь', opening: 'Проход без двери', entrance: 'Входная дверь', balcony: 'Балконная дверь', window: 'Окно',
};

/** Помещения, на стенах которых лежит проём. */
export function openingRooms(plan: Plan, at: Pt): Room[] {
  return plan.rooms.filter((r) => wallOfPoint(r, at) !== undefined);
}

export function openingKind(plan: Plan, id: string): OpeningKind | undefined {
  if (plan.windows.some((w) => w.id === id)) return 'window';
  const d = plan.doors.find((x) => x.id === id);
  if (!d) return undefined;
  if (d.entrance) return 'entrance';
  if (d.portal) return 'opening';
  return openingRooms(plan, d.at).length < 2 ? 'balcony' : 'door';
}

const nextFree = (prefix: string, used: string[]) => {
  let n = 1;
  while (used.includes(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
};

/**
 * Сменить вид проёма. Окно ↔ дверь — проём переходит из списка в список (то же место и ширина);
 * дверь открывается в помещение, на стене которого стоит (у двери между помещениями — в то же).
 */
export function setOpeningKind(plan: Plan, id: string, kind: OpeningKind): Plan {
  const win = plan.windows.find((w) => w.id === id);
  const door = plan.doors.find((d) => d.id === id);
  const at = win?.at ?? door?.at;
  const widthMm = win?.widthMm ?? door?.widthMm;
  if (!at || widthMm === undefined) return plan;
  const rooms = openingRooms(plan, at);
  if (kind === 'window') {
    if (win) return plan;
    const w = { id: nextFree('W', plan.windows.map((x) => x.id)), at, widthMm, sillMm: 850, topMm: 2300 };
    return { ...plan, doors: plan.doors.filter((d) => d.id !== id), windows: [...plan.windows, w] };
  }
  const base = door ?? { id: nextFree('D', plan.doors.map((x) => x.id)), at, widthMm, swingInto: rooms[0]?.id ?? 'outside', hinge: 'left' as const };
  const next = { ...base, entrance: kind === 'entrance' || undefined, portal: kind === 'opening' || undefined };
  if (!next.entrance) delete next.entrance;
  if (!next.portal) delete next.portal;
  // Вход один: прежний вход становится балконной дверью.
  const doors = plan.doors
    .filter((d) => d.id !== base.id)
    .map((d) => (kind === 'entrance' && d.entrance ? (({ entrance, ...rest }) => rest)(d) : d));
  return { ...plan, windows: plan.windows.filter((w) => w.id !== id), doors: [...doors, next] };
}
