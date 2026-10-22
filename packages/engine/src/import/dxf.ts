// Чтение DXF (ASCII) без зависимостей: отрезки чертежа для подложки и замкнутые контуры
// как кандидаты в помещения. Поддерживаются LINE, LWPOLYLINE, POLYLINE/VERTEX, ARC, CIRCLE
// и вставки блоков INSERT (перенос, поворот, масштаб, вложенность).
//
// Оси: в DXF Y вверх, в плане — вниз. Координаты переводятся в мм по $INSUNITS
// и сдвигаются так, чтобы чертёж начинался около (0, 0).

import type { Pt } from '../plan/model.js';
import { centroid, pointInPolygon, signedArea } from '../plan/geometry.js';

export type Segment = [number, number, number, number];

export interface DxfDrawing {
  /** Отрезки в мм плана (ось Y вниз). */
  segments: Segment[];
  /** Замкнутые контуры в мм плана и их слои. */
  closed: Pt[][];
  closedLayers: string[];
  /** Слои и сколько на них отрезков. */
  layers: Record<string, number>;
  /** Единицы чертежа: мм на единицу DXF. */
  unitMm: number;
  /** Единицы угаданы, а не взяты из $INSUNITS — нужна проверка масштаба. */
  unitsGuessed: boolean;
}

interface Pair { code: number; value: string }

interface Entity {
  type: string;
  layer: string;
  data: Pair[];
  /** Для POLYLINE — вершины. */
  vertices?: Pt[];
}

interface Block { name: string; base: Pt; entities: Entity[] }

const UNIT_MM: Record<number, number> = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 };

function pairs(text: string): Pair[] {
  const lines = text.split(/\r?\n/);
  const res: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]!.trim());
    if (Number.isNaN(code)) continue;
    res.push({ code, value: lines[i + 1]!.trim() });
  }
  return res;
}

/** Разбор последовательности сущностей до ENDSEC/ENDBLK. */
function readEntities(ps: Pair[], start: number, stop: string[]): { entities: Entity[]; next: number } {
  const entities: Entity[] = [];
  let i = start;
  while (i < ps.length) {
    const p = ps[i]!;
    if (p.code === 0 && stop.includes(p.value)) break;
    if (p.code !== 0) { i++; continue; }
    const e: Entity = { type: p.value, layer: '0', data: [] };
    i++;
    while (i < ps.length && ps[i]!.code !== 0) {
      if (ps[i]!.code === 8) e.layer = ps[i]!.value;
      e.data.push(ps[i]!);
      i++;
    }
    if (e.type === 'POLYLINE') {
      e.vertices = [];
      while (i < ps.length && ps[i]!.code === 0 && ps[i]!.value === 'VERTEX') {
        i++;
        let x = 0;
        let y = 0;
        while (i < ps.length && ps[i]!.code !== 0) {
          if (ps[i]!.code === 10) x = Number(ps[i]!.value);
          if (ps[i]!.code === 20) y = Number(ps[i]!.value);
          i++;
        }
        e.vertices.push({ x, y });
      }
      if (i < ps.length && ps[i]!.value === 'SEQEND') {
        i++;
        while (i < ps.length && ps[i]!.code !== 0) i++;
      }
    }
    entities.push(e);
  }
  return { entities, next: i };
}

const num = (e: Entity, code: number, def = 0) => {
  const p = e.data.find((d) => d.code === code);
  return p ? Number(p.value) : def;
};
const str = (e: Entity, code: number) => e.data.find((d) => d.code === code)?.value ?? '';

interface Xf { a: number; b: number; c: number; d: number; e: number; f: number }
const ID: Xf = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const apply = (m: Xf, p: Pt): Pt => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });
const mul = (m: Xf, n: Xf): Xf => ({
  a: m.a * n.a + m.c * n.b, b: m.b * n.a + m.d * n.b,
  c: m.a * n.c + m.c * n.d, d: m.b * n.c + m.d * n.d,
  e: m.a * n.e + m.c * n.f + m.e, f: m.b * n.e + m.d * n.f + m.f,
});

export function parseDxf(text: string): DxfDrawing {
  const ps = pairs(text);
  // Заголовок: единицы.
  let insunits = 0;
  for (let i = 0; i < ps.length - 1; i++) {
    if (ps[i]!.code === 9 && ps[i]!.value === '$INSUNITS') {
      insunits = Number(ps[i + 1]!.value);
      break;
    }
  }
  // Блоки.
  const blocks = new Map<string, Block>();
  let entities: Entity[] = [];
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]!;
    if (p.code === 0 && p.value === 'SECTION' && ps[i + 1]?.code === 2) {
      const name = ps[i + 1]!.value;
      if (name === 'BLOCKS') {
        let j = i + 2;
        while (j < ps.length && !(ps[j]!.code === 0 && ps[j]!.value === 'ENDSEC')) {
          if (ps[j]!.code === 0 && ps[j]!.value === 'BLOCK') {
            let bname = '';
            let bx = 0;
            let by = 0;
            j++;
            while (j < ps.length && ps[j]!.code !== 0) {
              if (ps[j]!.code === 2) bname = ps[j]!.value;
              if (ps[j]!.code === 10) bx = Number(ps[j]!.value);
              if (ps[j]!.code === 20) by = Number(ps[j]!.value);
              j++;
            }
            const r = readEntities(ps, j, ['ENDBLK']);
            blocks.set(bname, { name: bname, base: { x: bx, y: by }, entities: r.entities });
            j = r.next + 1;
          } else j++;
        }
        i = j;
      } else if (name === 'ENTITIES') {
        entities = readEntities(ps, i + 2, ['ENDSEC']).entities;
      }
    }
  }

  const segs: { s: Segment; layer: string }[] = [];
  const closed: Pt[][] = [];
  const closedLayers: string[] = [];
  const emitPoly = (pts: Pt[], isClosed: boolean, layer: string, m: Xf) => {
    const t = pts.map((p) => apply(m, p));
    for (let k = 0; k + 1 < t.length; k++) segs.push({ s: [t[k]!.x, t[k]!.y, t[k + 1]!.x, t[k + 1]!.y], layer });
    if (isClosed && t.length > 2) {
      segs.push({ s: [t[t.length - 1]!.x, t[t.length - 1]!.y, t[0]!.x, t[0]!.y], layer });
      closed.push(t);
      closedLayers.push(layer);
    }
  };
  const walk = (list: Entity[], m: Xf, depth: number) => {
    if (depth > 8) return;
    for (const e of list) {
      switch (e.type) {
        case 'LINE':
          emitPoly([{ x: num(e, 10), y: num(e, 20) }, { x: num(e, 11), y: num(e, 21) }], false, e.layer, m);
          break;
        case 'LWPOLYLINE': {
          const xs = e.data.filter((d) => d.code === 10).map((d) => Number(d.value));
          const ys = e.data.filter((d) => d.code === 20).map((d) => Number(d.value));
          emitPoly(xs.map((x, k) => ({ x, y: ys[k] ?? 0 })), (num(e, 70) & 1) === 1, e.layer, m);
          break;
        }
        case 'POLYLINE':
          emitPoly(e.vertices ?? [], (num(e, 70) & 1) === 1, e.layer, m);
          break;
        case 'ARC':
        case 'CIRCLE': {
          const cx = num(e, 10);
          const cy = num(e, 20);
          const r = num(e, 40);
          const a0 = e.type === 'ARC' ? num(e, 50) : 0;
          let a1 = e.type === 'ARC' ? num(e, 51) : 360;
          if (a1 < a0) a1 += 360;
          const n = Math.max(4, Math.ceil((a1 - a0) / 15));
          const pts: Pt[] = [];
          for (let k = 0; k <= n; k++) {
            const a = ((a0 + ((a1 - a0) * k) / n) * Math.PI) / 180;
            pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
          }
          emitPoly(pts, false, e.layer, m);
          break;
        }
        case 'INSERT': {
          const b = blocks.get(str(e, 2));
          if (!b) break;
          const sx = num(e, 41, 1);
          const sy = num(e, 42, 1);
          const rot = (num(e, 50) * Math.PI) / 180;
          const cos = Math.cos(rot);
          const sin = Math.sin(rot);
          // Вставка: T(точка) · R · S · T(−база).
          const local: Xf = { a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy, e: num(e, 10), f: num(e, 20) };
          const base: Xf = { ...ID, e: -b.base.x, f: -b.base.y };
          walk(b.entities, mul(m, mul(local, base)), depth + 1);
          break;
        }
      }
    }
  };
  walk(entities, ID, 0);

  // Единицы: $INSUNITS, а если их нет — по размеру чертежа (квартира 5–40 м).
  let unitMm = UNIT_MM[insunits] ?? 0;
  const all = segs.flatMap(({ s }) => [s[0], s[2]]);
  const allY = segs.flatMap(({ s }) => [s[1], s[3]]);
  const span = all.length ? Math.max(Math.max(...all) - Math.min(...all), Math.max(...allY) - Math.min(...allY)) : 0;
  let unitsGuessed = false;
  if (!unitMm) {
    unitsGuessed = true;
    unitMm = span > 2000 ? 1 : span > 200 ? 10 : 1000;
  }
  // В мм, ось Y вниз, начало около (0, 0) с полем 1 м.
  const minX = all.length ? Math.min(...all) : 0;
  const maxY = allY.length ? Math.max(...allY) : 0;
  const T = (x: number, y: number): Pt => ({ x: Math.round((x - minX) * unitMm + 1000), y: Math.round((maxY - y) * unitMm + 1000) });
  const layers: Record<string, number> = {};
  const segments: Segment[] = segs.map(({ s, layer }) => {
    layers[layer] = (layers[layer] ?? 0) + 1;
    const a = T(s[0], s[1]);
    const b = T(s[2], s[3]);
    return [a.x, a.y, b.x, b.y];
  });
  return { segments, closed: closed.map((poly) => poly.map((p) => T(p.x, p.y))), closedLayers, layers, unitMm, unitsGuessed };
}

/**
 * Кандидаты в помещения: замкнутые контуры под прямыми углами (допуск 3°), площадью 1–150 м².
 * Повторы (тот же контур в другом слое, контур штриховки) убираются.
 */
export function detectRooms(d: DxfDrawing): Pt[][] {
  // Если в чертеже есть слой помещений — берём только его.
  const roomLayer = /room|помещ|area|зон|площад/i;
  const useLayer = d.closedLayers.some((l) => roomLayer.test(l));
  const cand: Pt[][] = [];
  d.closed.forEach((poly, idx) => {
    if (useLayer && !roomLayer.test(d.closedLayers[idx] ?? '')) return;
    const pts = dedupe(poly);
    if (pts.length < 4 || pts.length > 40) return;
    const area = Math.abs(signedArea(pts)) / 1e6;
    if (area < 1 || area > 150) return;
    const ortho = pts.every((p, i) => {
      const q = pts[(i + 1) % pts.length]!;
      const ang = Math.abs((Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI) % 90;
      return ang < 3 || ang > 87;
    });
    if (!ortho) return;
    const squared = squareUp(pts.map((p) => ({ x: Math.round(p.x / 10) * 10, y: Math.round(p.y / 10) * 10 })));
    const key = squared.map((p) => `${p.x},${p.y}`).sort().join(';');
    if (cand.some((r) => r.map((p) => `${p.x},${p.y}`).sort().join(';') === key)) return;
    cand.push(squared);
  });
  const area = (p: Pt[]) => Math.abs(signedArea(p));
  // 1. Контур дома: внутри него контуры, покрывающие больше половины площади.
  const outlines = new Set(cand.filter((r) => {
    const inner = cand.filter((o) => o !== r && area(o) < area(r) && contains(r, o));
    return inner.reduce((s, o) => s + area(o), 0) > 0.5 * area(r);
  }));
  const rooms = cand.filter((r) => !outlines.has(r));
  // 2. Мебель и прочее внутри помещения — не помещение.
  return rooms.filter((r) => !rooms.some((o) => o !== r && area(o) > area(r) && contains(o, r)));
}

function dedupe(poly: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 5) out.push(p);
  }
  if (out.length > 1 && Math.hypot(out[0]!.x - out[out.length - 1]!.x, out[0]!.y - out[out.length - 1]!.y) <= 5) out.pop();
  // Убираем вершины на прямой.
  return out.filter((p, i) => {
    const a = out[(i - 1 + out.length) % out.length]!;
    const b = out[(i + 1) % out.length]!;
    return Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) > 1000;
  });
}

/** Выравнивание почти горизонтальных/вертикальных рёбер до строгих. */
function squareUp(pts: Pt[]): Pt[] {
  const r = pts.map((p) => ({ ...p }));
  for (let i = 0; i < r.length; i++) {
    const p = r[i]!;
    const q = r[(i + 1) % r.length]!;
    if (Math.abs(q.y - p.y) < Math.abs(q.x - p.x)) q.y = p.y;
    else q.x = p.x;
  }
  return r;
}

/** Внутренний контур лежит внутри внешнего (по центру тяжести — Г-образные комнаты с вырезом не «съедают» соседа). */
function contains(outer: Pt[], inner: Pt[]): boolean {
  const c = centroid(inner);
  return pointInPolygon(c, outer);
}
