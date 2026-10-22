// Геометрия планировки: стены помещений, буквы углов, проёмы на стенах, зоны открывания дверей.
//
// Соглашения:
// - многоугольник помещения приводится к обходу по часовой стрелке на листе (ось Y вниз);
// - углы маркируются буквами A, B, C… по часовой стрелке от левого верхнего;
// - стена i идёт от угла i к углу i+1; если стоять в помещении лицом к стене, угол i — слева.
//   Поэтому координата «по стене» в развёртке растёт слева направо от угла i.

import type { Door, Plan, Pt, Room, Window } from './model.js';

export interface Wall {
  index: number;
  /** Буква левого угла (если смотреть на стену из помещения). */
  letter: string;
  /** Буква правого угла. */
  endLetter: string;
  a: Pt;
  b: Pt;
  lengthMm: number;
  /** Единичный вектор от a к b. */
  dir: Pt;
  /** Единичная нормаль внутрь помещения. */
  inward: Pt;
}

export interface WallOpening {
  kind: 'door' | 'window';
  id: string;
  /** Левая и правая граница проёма по стене, мм от левого угла. */
  fromMm: number;
  toMm: number;
  door?: Door;
  window?: Window;
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function signedArea(poly: Pt[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    s += p.x * q.y - q.x * p.y;
  }
  return s / 2;
}

/** По часовой стрелке на листе (Y вниз), начиная с левого верхнего угла. */
export function normalizePolygon(poly: Pt[]): Pt[] {
  let pts = signedArea(poly) < 0 ? [...poly].reverse() : [...poly];
  let start = 0;
  pts.forEach((p, i) => {
    const s = pts[start]!;
    if (p.x + p.y < s.x + s.y - 1e-6 || (Math.abs(p.x + p.y - (s.x + s.y)) < 1e-6 && p.y < s.y)) start = i;
  });
  pts = [...pts.slice(start), ...pts.slice(0, start)];
  return pts;
}

export function roomWalls(room: Room): Wall[] {
  const pts = normalizePolygon(room.polygon);
  return pts.map((a, i) => {
    const b = pts[(i + 1) % pts.length]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const dir = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    return {
      index: i,
      letter: LETTERS[i]!,
      endLetter: LETTERS[(i + 1) % pts.length]!,
      a,
      b,
      lengthMm: len,
      dir,
      // Для обхода по часовой стрелке при оси Y вниз внутренняя сторона — поворот dir на +90°.
      inward: { x: -dir.y, y: dir.x },
    };
  });
}

export function wallByRef(room: Room, ref: number | string): Wall {
  const walls = roomWalls(room);
  const w = typeof ref === 'number' ? walls[ref] : walls.find((x) => x.letter === ref.toUpperCase());
  if (!w) throw new Error(`Помещение «${room.name}»: нет стены ${ref}`);
  return w;
}

/** Проекция точки на стену: положение вдоль стены и расстояние от неё (+ внутрь помещения). */
export function projectToWall(w: Wall, p: Pt): { posMm: number; offsetMm: number } {
  const v = { x: p.x - w.a.x, y: p.y - w.a.y };
  return { posMm: v.x * w.dir.x + v.y * w.dir.y, offsetMm: v.x * w.inward.x + v.y * w.inward.y };
}

/** Точка на стене (pos вдоль, offset внутрь помещения) в координатах плана. */
export function wallPoint(w: Wall, posMm: number, offsetMm = 0): Pt {
  return {
    x: w.a.x + w.dir.x * posMm + w.inward.x * offsetMm,
    y: w.a.y + w.dir.y * posMm + w.inward.y * offsetMm,
  };
}

/** Углы мебели на плане: от стены (с отступом) на глубину. */
export function furnitureCorners(w: Wall, f: { centerMm: number; widthMm: number; depthMm: number; offsetMm?: number }): Pt[] {
  const o = f.offsetMm ?? 0;
  return [
    wallPoint(w, f.centerMm - f.widthMm / 2, o), wallPoint(w, f.centerMm + f.widthMm / 2, o),
    wallPoint(w, f.centerMm + f.widthMm / 2, o + f.depthMm), wallPoint(w, f.centerMm - f.widthMm / 2, o + f.depthMm),
  ];
}

/** Центр мебели на плане. */
export function furnitureCenter(w: Wall, f: { centerMm: number; depthMm: number; offsetMm?: number }): Pt {
  return wallPoint(w, f.centerMm, (f.offsetMm ?? 0) + f.depthMm / 2);
}

/** Ближайшая стена помещения к точке проёма (точка лежит в толщине стены, снаружи помещения). */
export function wallOfPoint(room: Room, p: Pt, maxDistMm = 400): { wall: Wall; posMm: number } | undefined {
  let best: { wall: Wall; posMm: number; d: number } | undefined;
  for (const w of roomWalls(room)) {
    const { posMm, offsetMm } = projectToWall(w, p);
    if (posMm < 0 || posMm > w.lengthMm) continue;
    const d = Math.abs(offsetMm);
    if (d <= maxDistMm && (!best || d < best.d)) best = { wall: w, posMm, d };
  }
  return best && { wall: best.wall, posMm: best.posMm };
}

/** Проёмы на стенах помещения. */
export function roomOpenings(plan: Plan, room: Room): Map<number, WallOpening[]> {
  const res = new Map<number, WallOpening[]>();
  const add = (o: WallOpening, wall: Wall) => {
    res.set(wall.index, [...(res.get(wall.index) ?? []), o].sort((a, b) => a.fromMm - b.fromMm));
  };
  for (const d of plan.doors) {
    const hit = wallOfPoint(room, d.at);
    if (hit) add({ kind: 'door', id: d.id, fromMm: hit.posMm - d.widthMm / 2, toMm: hit.posMm + d.widthMm / 2, door: d }, hit.wall);
  }
  for (const win of plan.windows) {
    const hit = wallOfPoint(room, win.at);
    if (hit) add({ kind: 'window', id: win.id, fromMm: hit.posMm - win.widthMm / 2, toMm: hit.posMm + win.widthMm / 2, window: win }, hit.wall);
  }
  return res;
}

/** Помещения по обе стороны двери. */
export function doorRooms(plan: Plan, d: Door): Room[] {
  return plan.rooms.filter((r) => wallOfPoint(r, d.at) !== undefined);
}

export interface DoorSides {
  /** Сторона ручки (притвор) в координатах стены этого помещения. */
  latch: 'from' | 'to';
  /** Участок стены, который закрывает открытое полотно (только в помещении, куда открывается дверь). */
  leafZone?: [number, number];
}

/**
 * Где ручка и куда ложится полотно — для конкретного помещения.
 * Петли задаются со стороны помещения swingInto; для соседнего помещения сторона находится через
 * физическую точку притвора.
 */
export function doorSides(plan: Plan, room: Room, o: WallOpening): DoorSides {
  const d = o.door!;
  if (d.swingInto === room.id) {
    // Смотрим на стену изнутри: «левые петли» = левая граница проёма.
    const latch = d.hinge === 'left' ? 'to' : 'from';
    // Портал — полотна нет, за ним ничего не прячется.
    if (d.portal) return { latch };
    const leafZone: [number, number] = d.hinge === 'left' ? [o.fromMm - d.widthMm, o.fromMm] : [o.toMm, o.toMm + d.widthMm];
    return { latch, leafZone };
  }
  const other = plan.rooms.find((r) => r.id === d.swingInto);
  if (!other) return { latch: d.hinge === 'left' ? 'from' : 'to' };
  // Дверь может не лежать на стене соседнего помещения (комнату сдвинули) — тогда сторона по петлям.
  const hit = wallOfPoint(other, d.at);
  const own = wallOfPoint(room, d.at);
  if (!hit || !own) return { latch: d.hinge === 'left' ? 'from' : 'to' };
  const latchPos = d.hinge === 'left' ? hit.posMm + d.widthMm / 2 : hit.posMm - d.widthMm / 2;
  const latchPt = wallPoint(hit.wall, latchPos);
  const w = roomWalls(room)[own.wall.index]!;
  const p = projectToWall(w, latchPt).posMm;
  return { latch: Math.abs(p - o.fromMm) < Math.abs(p - o.toMm) ? 'from' : 'to' };
}

export function centroid(poly: Pt[]): Pt {
  const a = signedArea(poly);
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    const f = p.x * q.y - q.x * p.y;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
  }
  return { x: cx / (6 * a), y: cy / (6 * a) };
}

export function perimeterMm(poly: Pt[]): number {
  return poly.reduce((s, p, i) => {
    const q = poly[(i + 1) % poly.length]!;
    return s + Math.hypot(q.x - p.x, q.y - p.y);
  }, 0);
}

export function areaM2(poly: Pt[]): number {
  return Math.abs(signedArea(poly)) / 1e6;
}

/** Контур, смещённый наружу на d мм (для толщины стен); углы — со скосом по биссектрисе. */
export function offsetPolygon(poly: Pt[], d: number): Pt[] {
  const pts = normalizePolygon(poly);
  const n = pts.length;
  return pts.map((p, i) => {
    const prev = pts[(i - 1 + n) % n]!;
    const next = pts[(i + 1) % n]!;
    const e1 = unit({ x: p.x - prev.x, y: p.y - prev.y });
    const e2 = unit({ x: next.x - p.x, y: next.y - p.y });
    // Наружная нормаль для обхода по часовой стрелке (ось Y вниз): поворот ребра на −90°.
    const n1 = { x: e1.y, y: -e1.x };
    const n2 = { x: e2.y, y: -e2.x };
    const b = unit({ x: n1.x + n2.x, y: n1.y + n2.y });
    const cos = b.x * n1.x + b.y * n1.y || 1;
    return { x: p.x + (b.x * d) / cos, y: p.y + (b.y * d) / cos };
  });
}

function unit(v: Pt): Pt {
  const l = Math.hypot(v.x, v.y) || 1;
  return { x: v.x / l, y: v.y / l };
}

export function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Расстояние от точки до ближайшей стены помещения. */
export function distanceToWalls(p: Pt, poly: Pt[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / (vx * vx + vy * vy || 1)));
    best = Math.min(best, Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy)));
  }
  return best;
}

/** Ближайшая к p точка внутри помещения, отстоящая от стен не меньше margin (сетка 50 мм). */
export function nearestInside(p: Pt, poly: Pt[], margin: number): Pt {
  if (pointInPolygon(p, poly) && distanceToWalls(p, poly) >= margin) return p;
  const xs = poly.map((q) => q.x);
  const ys = poly.map((q) => q.y);
  let best: Pt | undefined;
  let bd = Infinity;
  for (let x = Math.min(...xs); x <= Math.max(...xs); x += 50) {
    for (let y = Math.min(...ys); y <= Math.max(...ys); y += 50) {
      const q = { x, y };
      if (!pointInPolygon(q, poly) || distanceToWalls(q, poly) < margin) continue;
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < bd) { bd = d; best = q; }
    }
  }
  return best ?? centroid(poly);
}
