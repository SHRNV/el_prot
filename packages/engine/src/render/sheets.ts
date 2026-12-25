// Комплект листов A3 в оформлении СПДС (см. docs/DRAWING.md).
// Каждый лист — SVG 420×297 мм; единица координат — мм на бумаге.

import { areaM2, centroid, furnitureCorners, normalizePolygon, offsetPolygon, pointInPolygon, roomOpenings, roomWalls, wallByRef, wallPoint, type Wall } from '../plan/geometry.js';
import type { Plan, Pt, Room, WallFurniture } from '../plan/model.js';
import type { ElectricPoint, Placement } from '../placement/engine.js';
import type { PointKind } from '../placement/rules.js';
import type { PanelResult } from '../panel/build.js';
import { KIND_NAMES, LINE, ceilingLightPlan, spotLightPlan, frontIcon, planSymbol } from './ugo.js';
import { LABEL_SIZE, boxOf, idRange, overlap, placeLabels, symbolExtent, type Box, type LabelRequest, type PlacedLabel } from './labels.js';
import { briefSummary, resolveBrief, type Brief } from '../plan/brief.js';
import { circuitIdOf } from '../placement/circuits.js';
import type { Routing } from '../placement/routing.js';

export interface ProjectMeta {
  /** Шифр (обозначение документа). */
  code?: string;
  object?: string;
  organization?: string;
  author?: string;
  stage?: string;
}

const W = 420;
const H = 297;
const FRAME = { x0: 20, y0: 5, x1: 415, y1: 292 };
const MODULE_MM = 71;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = (n: number) => String(Math.round(n));
const level = (mm: number) => `${mm >= 0 ? '+' : '−'}${(Math.abs(mm) / 1000).toFixed(3).replace('.', ',')}`;

function text(x: number, y: number, s: string, size = 2.5, anchor: 'start' | 'middle' | 'end' = 'start', cls = ''): string {
  return `<text x="${x.toFixed(2)}" y="${y.toFixed(2)}" font-size="${size}" text-anchor="${anchor}"${cls ? ` class="${cls}"` : ''}>${esc(s)}</text>`;
}

/** Перенос строки по ширине (узкий шрифт: ≈ 0,47 высоты на символ). */
function wrap(s: string, widthMm: number, size: number): string[] {
  const max = Math.max(4, Math.floor(widthMm / (size * 0.47)));
  const words = s.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > max && cur) {
      lines.push(cur);
      cur = w;
    } else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

// ---------------------------------------------------------------- таблицы

interface Col { title: string; w: number; align?: 'start' | 'middle' | 'end' }

/** Таблица с переносом строк. Возвращает SVG и высоту; строки, не поместившиеся по высоте, — в rest. */
function table(x: number, y: number, cols: Col[], rows: string[][], maxH: number, size = 2.5): { svg: string; h: number; rest: string[][] } {
  const pad = 1;
  const lh = size * 1.25;
  const headLines = cols.map((c) => wrap(c.title, c.w - 2 * pad, size));
  const headH = Math.max(...headLines.map((l) => l.length)) * lh + 2 * pad + 1;
  const parts: string[] = [];
  let cy = y;
  let cx = x;
  cols.forEach((c, i) => {
    parts.push(`<rect x="${cx}" y="${cy}" width="${c.w}" height="${headH}" class="cell"/>`);
    headLines[i]!.forEach((ln, k) => parts.push(text(cx + c.w / 2, cy + pad + lh * (k + 0.8), ln, size, 'middle')));
    cx += c.w;
  });
  cy += headH;
  let used = 0;
  for (const r of rows) {
    const lines = cols.map((c, i) => wrap(r[i] ?? '', c.w - 2 * pad, size));
    const rh = Math.max(lh + 2 * pad, Math.max(...lines.map((l) => l.length)) * lh + 2 * pad);
    if (cy + rh > y + maxH) break;
    cx = x;
    cols.forEach((c, i) => {
      parts.push(`<rect x="${cx}" y="${cy}" width="${c.w}" height="${rh}" class="cell"/>`);
      const ax = c.align === 'middle' ? cx + c.w / 2 : c.align === 'end' ? cx + c.w - pad : cx + pad;
      lines[i]!.forEach((ln, k) => parts.push(text(ax, cy + pad + lh * (k + 0.8), ln, size, c.align ?? 'start')));
      cx += c.w;
    });
    cy += rh;
    used++;
  }
  return { svg: parts.join(''), h: cy - y, rest: rows.slice(used) };
}

// ---------------------------------------------------------------- рамка и основная надпись

interface StampInfo { meta: ProjectMeta; title: string; sheetNo: number; sheets: number; first: boolean }

function frame(s: StampInfo): string {
  const p: string[] = [];
  p.push(`<rect x="0" y="0" width="${W}" height="${H}" class="sheet-edge"/>`);
  p.push(`<rect x="${FRAME.x0}" y="${FRAME.y0}" width="${FRAME.x1 - FRAME.x0}" height="${FRAME.y1 - FRAME.y0}" class="frame"/>`);
  const code = s.meta.code ?? 'ЭП-001';
  if (s.first) {
    // Форма 3 (≈ размеры граф по ГОСТ Р 21.101): 185×55.
    const x0 = FRAME.x1 - 185;
    const y0 = FRAME.y1 - 55;
    const L = [10, 10, 10, 10, 15, 10];
    const xs = L.reduce<number[]>((a, w) => [...a, a[a.length - 1]! + w], [x0]);
    p.push(`<rect x="${x0}" y="${y0}" width="185" height="55" class="frame"/>`);
    for (let i = 1; i < 11; i++) p.push(`<line x1="${x0}" y1="${y0 + i * 5}" x2="${x0 + 65}" y2="${y0 + i * 5}" class="${i === 6 ? 'st-thick' : 'st'}"/>`);
    for (let i = 1; i < xs.length - 1; i++) p.push(`<line x1="${xs[i]}" y1="${y0}" x2="${xs[i]}" y2="${y0 + (i >= 2 ? 30 : 55)}" class="st"/>`);
    p.push(`<line x1="${x0 + 20}" y1="${y0 + 30}" x2="${x0 + 20}" y2="${y0 + 55}" class="st"/>`);
    p.push(`<line x1="${x0 + 45}" y1="${y0 + 30}" x2="${x0 + 45}" y2="${y0 + 55}" class="st"/>`);
    p.push(`<line x1="${x0 + 55}" y1="${y0 + 30}" x2="${x0 + 55}" y2="${y0 + 55}" class="st"/>`);
    p.push(`<line x1="${x0 + 65}" y1="${y0}" x2="${x0 + 65}" y2="${y0 + 55}" class="st-thick"/>`);
    ['Изм.', 'Кол.уч', 'Лист', '№ док.', 'Подп.', 'Дата'].forEach((t, i) => p.push(text(xs[i]! + L[i]! / 2, y0 + 29, t, 1.8, 'middle')));
    [['Разраб.', s.meta.author ?? '—'], ['Пров.', ''], ['', ''], ['Н. контр.', ''], ['ГИП', '']].forEach(([a, b], i) => {
      p.push(text(x0 + 1, y0 + 34 + i * 5, a!, 1.8));
      p.push(text(x0 + 21, y0 + 34 + i * 5, b!, 1.8));
    });
    const R0 = x0 + 65;
    p.push(`<line x1="${R0}" y1="${y0 + 15}" x2="${x0 + 185}" y2="${y0 + 15}" class="st-thick"/>`);
    p.push(`<line x1="${R0}" y1="${y0 + 30}" x2="${x0 + 185}" y2="${y0 + 30}" class="st-thick"/>`);
    p.push(`<line x1="${R0 + 70}" y1="${y0 + 15}" x2="${R0 + 70}" y2="${y0 + 55}" class="st-thick"/>`);
    p.push(`<line x1="${R0 + 70}" y1="${y0 + 20}" x2="${x0 + 185}" y2="${y0 + 20}" class="st"/>`);
    p.push(`<line x1="${R0 + 85}" y1="${y0 + 15}" x2="${R0 + 85}" y2="${y0 + 30}" class="st"/>`);
    p.push(`<line x1="${R0 + 100}" y1="${y0 + 15}" x2="${R0 + 100}" y2="${y0 + 30}" class="st"/>`);
    p.push(text(R0 + 60, y0 + 9.5, code, 5, 'middle', 'b'));
    wrap(s.meta.object ?? 'Квартира', 66, 3).slice(0, 3).forEach((ln, i) => p.push(text(R0 + 35, y0 + 20 + i * 3.6, ln, 3, 'middle')));
    wrap(s.title, 66, 3).slice(0, 5).forEach((ln, i) => p.push(text(R0 + 35, y0 + 35 + i * 3.6, ln, 3, 'middle')));
    p.push(text(R0 + 77.5, y0 + 18.8, 'Стадия', 1.8, 'middle'), text(R0 + 92.5, y0 + 18.8, 'Лист', 1.8, 'middle'), text(R0 + 107.5, y0 + 18.8, 'Листов', 1.8, 'middle'));
    p.push(text(R0 + 77.5, y0 + 27, s.meta.stage ?? 'Э', 3, 'middle'), text(R0 + 92.5, y0 + 27, String(s.sheetNo), 3, 'middle'), text(R0 + 107.5, y0 + 27, String(s.sheets), 3, 'middle'));
    wrap(s.meta.organization ?? 'el_prot · рекомендательный проект', 46, 2.5).slice(0, 4).forEach((ln, i) => p.push(text(R0 + 95, y0 + 38 + i * 3.2, ln, 2.5, 'middle')));
  } else {
    // Форма 6: 185×15.
    const x0 = FRAME.x1 - 185;
    const y0 = FRAME.y1 - 15;
    p.push(`<rect x="${x0}" y="${y0}" width="185" height="15" class="frame"/>`);
    [10, 20, 30, 40, 55, 65].forEach((d) => p.push(`<line x1="${x0 + d}" y1="${y0}" x2="${x0 + d}" y2="${y0 + 15}" class="st"/>`));
    p.push(`<line x1="${x0}" y1="${y0 + 5}" x2="${x0 + 65}" y2="${y0 + 5}" class="st"/><line x1="${x0}" y1="${y0 + 10}" x2="${x0 + 65}" y2="${y0 + 10}" class="st"/>`);
    p.push(`<line x1="${x0 + 175}" y1="${y0}" x2="${x0 + 175}" y2="${y0 + 15}" class="st-thick"/><line x1="${x0 + 175}" y1="${y0 + 7}" x2="${x0 + 185}" y2="${y0 + 7}" class="st"/>`);
    ['Изм.', 'Кол.уч', 'Лист', '№ док.', 'Подп.', 'Дата'].forEach((t, i) => p.push(text(x0 + [5, 15, 25, 35, 47.5, 60][i]!, y0 + 14, t, 1.8, 'middle')));
    p.push(text(x0 + 120, y0 + 9.5, code, 5, 'middle', 'b'));
    p.push(text(x0 + 180, y0 + 5, 'Лист', 1.8, 'middle'), text(x0 + 180, y0 + 12.6, String(s.sheetNo), 3, 'middle'));
  }
  return p.join('');
}

// ---------------------------------------------------------------- размеры

/** Горизонтальная размерная цепочка с засечками 45° (ГОСТ 2.307). xs — в мм на бумаге, values — подписи. */
function dimChain(nodes: { x: number; v: number }[], y: number, extFromY: number): string {
  const p: string[] = [];
  const sorted = [...nodes].sort((a, b) => a.x - b.x);
  p.push(`<line x1="${sorted[0]!.x}" y1="${y}" x2="${sorted[sorted.length - 1]!.x}" y2="${y}" class="dim"/>`);
  for (const n of sorted) {
    p.push(`<line x1="${n.x}" y1="${extFromY}" x2="${n.x}" y2="${y + 1.5}" class="dim"/>`);
    p.push(`<line x1="${n.x - 0.9}" y1="${y + 0.9}" x2="${n.x + 0.9}" y2="${y - 0.9}" class="dim-tick"/>`);
  }
  let lastEnd = -Infinity;
  let up = true;
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!;
    const b = sorted[i]!;
    const val = fmt(b.v - a.v);
    const w = val.length * 2.2 * 0.5;
    const mid = (a.x + b.x) / 2;
    // Короткий участок — подпись выносим ниже, чередуя.
    const fits = b.x - a.x > w + 1.2;
    const collide = mid - w / 2 < lastEnd;
    const yy = fits && !collide ? y - 0.8 : (up ? y - 0.8 - 2.6 : y + 3.2);
    if (!fits || collide) up = !up;
    p.push(text(mid, yy, val, 2.2, 'middle'));
    lastEnd = mid + w / 2;
  }
  return p.join('');
}

/** Отметка уровня: треугольник + полка + значение (ГОСТ Р 21.101). */
function levelMark(x: number, y: number, mm: number, dir: 1 | -1 = 1): string {
  const t = 1.3;
  const shelf = 9 * dir;
  return `<path d="M${x},${y} l${-t / 2},${-t} h${t} z" class="lvl"/><line x1="${x}" y1="${y - t}" x2="${x}" y2="${y - t - 2.2}" class="thin"/>` +
    `<line x1="${x}" y1="${y - t - 2.2}" x2="${x + shelf}" y2="${y - t - 2.2}" class="thin"/>` +
    text(x + (dir > 0 ? 0.6 : -0.6), y - t - 2.8, level(mm), 2.2, dir > 0 ? 'start' : 'end');
}

// ---------------------------------------------------------------- план

export interface PlanView { s: number; ox: number; oy: number }

export function fitPlan(plan: Plan, box: { x: number; y: number; w: number; h: number }): PlanView {
  const pts = plan.rooms.flatMap((r) => r.polygon);
  const minX = Math.min(...pts.map((p) => p.x)) - 400;
  const minY = Math.min(...pts.map((p) => p.y)) - 400;
  const maxX = Math.max(...pts.map((p) => p.x)) + 400;
  const maxY = Math.max(...pts.map((p) => p.y)) + 400;
  const s = [50, 75, 100, 150, 200].find((k) => (maxX - minX) / k <= box.w && (maxY - minY) / k <= box.h) ?? 200;
  const ox = box.x + (box.w - (maxX - minX) / s) / 2 - minX / s;
  const oy = box.y + (box.h - (maxY - minY) / s) / 2 - minY / s;
  return { s, ox, oy };
}

const P = (v: PlanView, p: Pt) => ({ x: v.ox + p.x / v.s, y: v.oy + p.y / v.s });

function planBase(plan: Plan, v: PlanView): string {
  const parts: string[] = [];
  // Стены: контур каждого помещения, расширенный на толщину стены; помещения поверх — белые.
  for (const room of plan.rooms) {
    const o = offsetPolygon(room.polygon, 160).map((p) => P(v, p));
    parts.push(`<polygon points="${o.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}" class="walls"/>`);
  }
  for (const room of plan.rooms) {
    const poly = normalizePolygon(room.polygon).map((p) => P(v, p));
    parts.push(`<polygon points="${poly.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}" class="room"/>`);
  }
  for (const room of plan.rooms) {
    const openings = roomOpenings(plan, room);
    for (const w of roomWalls(room)) {
      for (const o of openings.get(w.index) ?? []) {
        // Проём: «вырезаем» стену до соседнего помещения или наружу.
        const depth = 260;
        const q = [wallPoint(w, o.fromMm, 0), wallPoint(w, o.toMm, 0), wallPoint(w, o.toMm, -depth), wallPoint(w, o.fromMm, -depth)].map((p) => P(v, p));
        parts.push(`<polygon points="${q.map((p) => `${p.x},${p.y}`).join(' ')}" class="room-cut"/>`);
        if (o.kind === 'window') {
          const c = [0, -60, -120].map((off) => [P(v, wallPoint(w, o.fromMm, off)), P(v, wallPoint(w, o.toMm, off))]);
          for (const [p1, p2] of c) parts.push(`<line x1="${p1!.x}" y1="${p1!.y}" x2="${p2!.x}" y2="${p2!.y}" class="win"/>`);
        } else if (o.door!.swingInto === room.id) {
          const d = o.door!;
          const hingeAt = d.hinge === 'left' ? o.fromMm : o.toMm;
          const freeAt = d.hinge === 'left' ? o.toMm : o.fromMm;
          const h = P(v, wallPoint(w, hingeAt, 0));
          const tip = P(v, wallPoint(w, hingeAt, d.widthMm));
          const fr = P(v, wallPoint(w, freeAt, 0));
          const r = d.widthMm / v.s;
          const sweep = d.hinge === 'left' ? 0 : 1;
          parts.push(`<path d="M${h.x},${h.y} L${tip.x},${tip.y} A${r},${r} 0 0 ${sweep} ${fr.x},${fr.y}" class="door${d.portal ? ' portal' : ''}"/>`);
        }
      }
    }
    for (const f of plan.furniture.filter((x) => x.room === room.id)) parts.push(furniturePlan(room, f, v));
  }
  for (const room of plan.rooms) {
    const c = P(v, centroid(normalizePolygon(room.polygon)));
    parts.push(text(c.x, c.y - 7, room.name, 3, 'middle', 'room-name'));
    parts.push(text(c.x, c.y - 4, `${areaM2(room.polygon).toFixed(1).replace('.', ',')} м²`, 2.2, 'middle', 'muted'));
    for (const w of roomWalls(room)) {
      const p = P(v, wallPoint(w, 0, 0));
      const q = { x: p.x + (w.dir.x + w.inward.x) * 1.6 - w.inward.x * 0, y: p.y + (w.dir.y + w.inward.y) * 1.6 };
      parts.push(text(q.x, q.y + 0.8, w.letter, 2, 'middle', 'corner'));
    }
  }
  return parts.join('');
}

function furniturePlan(room: Room, f: WallFurniture, v: PlanView): string {
  const w = wallByRef(room, f.wall);
  const q = furnitureCorners(w, f).map((p) => P(v, p));
  return `<polygon points="${q.map((p) => `${p.x},${p.y}`).join(' ')}" class="furn"/>`;
}

function pointPlanXY(plan: Plan, p: ElectricPoint): { at: Pt; wall?: Wall } {
  const room = plan.rooms.find((r) => r.id === p.room)!;
  if (p.ceiling) return { at: p.ceiling };
  const w = roomWalls(room)[p.wall!]!;
  return { at: wallPoint(w, p.posMm!, 0), wall: w };
}

function symbolAt(plan: Plan, v: PlanView, p: ElectricPoint): string {
  const { at, wall } = pointPlanXY(plan, p);
  const o = P(v, at);
  if (p.kind === 'ceiling-light') return p.lightKind === 'spot' ? spotLightPlan(o.x, o.y) : ceilingLightPlan(o.x, o.y);
  if (!wall) return '';
  // В откосе символ ставим с внешней стороны стены.
  const inward = p.reveal ? { x: -wall.inward.x, y: -wall.inward.y } : wall.inward;
  const dir = p.reveal ? { x: -wall.dir.x, y: -wall.dir.y } : wall.dir;
  const shift = p.reveal ? -120 / v.s : 0;
  return `<g class="sym" transform="matrix(${dir.x},${dir.y},${inward.x},${inward.y},${o.x + wall.inward.x * shift},${o.y + wall.inward.y * shift})">${planSymbol(p.kind)}</g>`;
}

/** Кластеры модулей одного блока: стена, высота, шаг ≤ 80 мм. */
function clusters(points: ElectricPoint[]): ElectricPoint[][] {
  const key = (p: ElectricPoint) => (p.reveal ? 1e6 + p.reveal.fromSillMm : p.heightMm ?? 0);
  const wallPts = points.filter((p) => p.wall !== undefined).sort((a, b) =>
    a.room.localeCompare(b.room) || a.wall! - b.wall! || key(a) - key(b) || a.posMm! - b.posMm!);
  const res: ElectricPoint[][] = [];
  for (const p of wallPts) {
    const last = res[res.length - 1];
    const q = last?.[last.length - 1];
    if (q && q.room === p.room && q.wall === p.wall && q.heightMm === p.heightMm && !!q.reveal === !!p.reveal &&
      (q.reveal?.fromSillMm ?? 0) === (p.reveal?.fromSillMm ?? 0) && Math.abs(p.posMm! - q.posMm!) <= 80) last!.push(p);
    else res.push([p]);
  }
  return res;
}

const hLabel = (p: ElectricPoint) => p.reveal ? `откос +${p.reveal.fromSillMm}` : `h ${p.heightMm}`;

/** Рамка значка точки на бумаге. */
function symbolBox(plan: Plan, v: PlanView, p: ElectricPoint): Box | null {
  const { at, wall } = pointPlanXY(plan, p);
  const o = P(v, at);
  if (p.kind === 'ceiling-light') { const r = p.lightKind === 'spot' ? 1.3 : 2.2; return { x0: o.x - r, y0: o.y - r, x1: o.x + r, y1: o.y + r }; }
  const e = symbolExtent(p.kind);
  if (!wall || !e) return null;
  const k = p.reveal ? -1 : 1;
  const shift = p.reveal ? -120 / v.s : 0;
  const q = (u: number, d: number) => ({ x: o.x + wall.inward.x * shift + k * (wall.dir.x * u + wall.inward.x * d), y: o.y + wall.inward.y * shift + k * (wall.dir.y * u + wall.inward.y * d) });
  return boxOf([q(e.u0, e.v0), q(e.u1, e.v1)]);
}

/** Подписи точек листа: visible — все значки листа, labelled — те, что подписываем. */
export function planLabelLayout(plan: Plan, v: PlanView, visible: ElectricPoint[], labelled: ElectricPoint[]): { labels: PlacedLabel[]; symbols: Box[] } {
  const symbols = visible.map((p) => symbolBox(plan, v, p)).filter((b): b is Box => !!b);
  const hard = [...symbols];
  const polys = new Map(plan.rooms.map((r) => [r.id, normalizePolygon(r.polygon).map((p) => P(v, p))]));
  for (const room of plan.rooms) {
    const c = P(v, centroid(normalizePolygon(room.polygon)));
    const w = Math.max(room.name.length * 3 * 0.5, 9);
    hard.push({ x0: c.x - w / 2, x1: c.x + w / 2, y0: c.y - 9.6, y1: c.y - 3.4 });
    for (const w of roomWalls(room)) {
      const p = P(v, wallPoint(w, 0, 0));
      const q = { x: p.x + (w.dir.x + w.inward.x) * 1.6, y: p.y + (w.dir.y + w.inward.y) * 1.6 };
      hard.push({ x0: q.x - 0.7, x1: q.x + 0.7, y0: q.y - 0.9, y1: q.y + 0.9 });
    }
  }
  if (plan.panelAt) {
    const o = P(v, plan.panelAt.at);
    hard.push({ x0: o.x - 2.6, x1: o.x + 2.6, y0: o.y - 4, y1: o.y + 1.1 });
  }
  // Контуры мебели — тонкие линии, пересекать можно, но лучше не надо.
  const soft: Pt[] = [];
  for (const f of plan.furniture) {
    const room = plan.rooms.find((r) => r.id === f.room);
    if (!room) continue;
    const q = furnitureCorners(wallByRef(room, f.wall), f).map((p) => P(v, p));
    q.forEach((a, i) => {
      const b = q[(i + 1) % q.length]!;
      const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.5);
      for (let k = 0; k < n; k++) soft.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
    });
  }
  const reqs: LabelRequest[] = [];
  for (const cl of clusters(labelled)) {
    const first = cl[0]!;
    const { wall } = pointPlanXY(plan, first);
    const boxes = cl.map((p) => symbolBox(plan, v, p)).filter((b): b is Box => !!b);
    if (!wall || boxes.length === 0) continue;
    const a = P(v, pointPlanXY(plan, first).at);
    const b = P(v, pointPlanXY(plan, cl[cl.length - 1]!).at);
    const k = first.reveal ? -1 : 1;
    const poly = polys.get(first.room)!;
    const shift = first.reveal ? 120 / v.s : 0;
    reqs.push({
      text: `${idRange(cl)} · ${hLabel(first)}`,
      at: { x: (a.x + b.x) / 2 - wall.inward.x * shift, y: (a.y + b.y) / 2 - wall.inward.y * shift },
      dir: wall.dir,
      out: { x: k * wall.inward.x, y: k * wall.inward.y },
      symbol: boxOf(boxes.flatMap((q) => [{ x: q.x0, y: q.y0 }, { x: q.x1, y: q.y1 }])),
      // Откос подписывается снаружи стены, остальное — внутри своего помещения.
      allowed: (q) => first.reveal
        ? ![...polys.values()].some((pp) => overlap(q, boxOf(pp)) > 0)
        : [[q.x0, q.y0], [q.x1, q.y0], [q.x0, q.y1], [q.x1, q.y1]].every(([x, y]) => pointInPolygon({ x: x!, y: y! }, poly)),
    });
  }
  return { labels: placeLabels(reqs, hard, soft), symbols };
}

function planLabels(plan: Plan, v: PlanView, visible: ElectricPoint[], labelled = visible): string {
  return planLabelLayout(plan, v, visible, labelled).labels.map((l) =>
    (l.leader ? `<line x1="${l.leader[0].x.toFixed(2)}" y1="${l.leader[0].y.toFixed(2)}" x2="${l.leader[1].x.toFixed(2)}" y2="${l.leader[1].y.toFixed(2)}" class="leader"/>` : '') +
    text(l.x, l.y, l.text, LABEL_SIZE, 'middle', 'mark')).join('');
}

/** Линии управления светом: от выключателя к светильникам его группы (пунктир). */
function controlLines(plan: Plan, v: PlanView, pts: ElectricPoint[]): string {
  const parts: string[] = [];
  const lamps = pts.filter((p) => p.group === 'light' && p.lightGroup);
  for (const sw of pts.filter((p) => /switch/.test(p.kind) && p.lightGroup)) {
    const a = P(v, pointPlanXY(plan, sw).at);
    for (const l of lamps.filter((x) => x.lightGroup === sw.lightGroup)) {
      const b = P(v, pointPlanXY(plan, l).at);
      const mx = (a.x + b.x) / 2 + (b.y - a.y) * 0.15;
      const my = (a.y + b.y) / 2 - (b.x - a.x) * 0.15;
      parts.push(`<path d="M${a.x},${a.y} Q${mx},${my} ${b.x},${b.y}" class="ctl"/>`);
    }
  }
  return parts.join('');
}

function legend(x: number, y: number, kinds: PointKind[], title = 'Условные обозначения'): string {
  const p: string[] = [text(x, y, title, 2.5, 'start', 'b')];
  kinds.forEach((k, i) => {
    const yy = y + 4 + i * 5.2;
    if (k === 'ceiling-light') p.push(ceilingLightPlan(x + 3, yy + 1.2, 1.8));
    else p.push(`<g class="sym" transform="translate(${x + 3},${yy - 0.6})">${planSymbol(k)}</g>`);
    p.push(text(x + 9, yy + 1.8, KIND_NAMES[k], 2.2));
  });
  return p.join('');
}

// ---------------------------------------------------------------- развёртки

interface ElevBox { room: Room; wall: Wall; pts: ElectricPoint[]; w: number; h: number }

function elevation(plan: Plan, e: ElevBox, x: number, y: number, s: number): string {
  const { room, wall } = e;
  const Hc = room.ceilingMm ?? plan.ceilingMm;
  const L = wall.lengthMm;
  const X = (mm: number) => x + mm / s;
  const Y = (mm: number) => y + (Hc - mm) / s;
  const p: string[] = [];
  p.push(text(x, y - 7, `Развёртка стены ${wall.letter}–${wall.endLetter}`, 3, 'start', 'b'));
  p.push(text(x + 52, y - 7, `М 1:${s}`, 2.5, 'start', 'muted'));
  // Подоснова: стена, проёмы, мебель — тонкими линиями.
  p.push(`<rect x="${X(0)}" y="${Y(Hc)}" width="${L / s}" height="${Hc / s}" class="elev-wall"/>`);
  p.push(`<line x1="${X(-150)}" y1="${Y(0)}" x2="${X(L + 150)}" y2="${Y(0)}" class="floor"/>`);
  for (const f of plan.furniture.filter((q) => q.room === room.id && wallByRef(room, q.wall).index === wall.index)) {
    for (const part of furnitureFront(f, Hc)) {
      p.push(`<rect x="${X(f.centerMm - f.widthMm / 2)}" y="${Y(part.top)}" width="${f.widthMm / s}" height="${(part.top - part.bottom) / s}" class="furn"/>`);
    }
  }
  const openings = roomOpenings(plan, room).get(wall.index) ?? [];
  for (const o of openings) {
    const top = o.kind === 'window' ? o.window!.topMm : 2100;
    const bottom = o.kind === 'window' ? o.window!.sillMm : 0;
    p.push(`<rect x="${X(o.fromMm)}" y="${Y(top)}" width="${(o.toMm - o.fromMm) / s}" height="${(top - bottom) / s}" class="opening"/>`);
    p.push(text(X((o.fromMm + o.toMm) / 2), Y(top) + 3, o.id, 2, 'middle', 'muted'));
  }
  // Точки и выноски.
  const mod = MODULE_MM / s;
  const cls = clusters(e.pts);
  const boxes: { x0: number; x1: number; y: number }[] = [];
  const nodes = new Map<number, number>();
  nodes.set(0, 0);
  nodes.set(L, L);
  for (const o of openings) {
    nodes.set(Math.round(o.fromMm), o.fromMm);
    nodes.set(Math.round(o.toMm), o.toMm);
  }
  for (const cl of cls) {
    const first = cl[0]!;
    let hmm = first.heightMm ?? 0;
    if (first.reveal) hmm = (plan.windows.find((w) => w.id === first.reveal!.window)?.sillMm ?? 0) + first.reveal.fromSillMm;
    for (const q of cl) p.push(`<g class="front">${frontIcon(q.kind, X(q.posMm!), Y(hmm), mod)}</g>`);
    if (!first.reveal) nodes.set(Math.round(first.posMm!), first.posMm!);
    // Выноска: позиции на полке, отметка высоты под полкой.
    const ax = X(first.posMm!);
    const ay = Y(hmm) - mod / 2;
    const label = idRange(cl);
    const lw = Math.max(label.length * 2 * 0.5, 13);
    let ly = ay - 4;
    while (boxes.some((b) => Math.abs(b.y - ly) < 5.2 && b.x0 < ax + lw + 1 && b.x1 > ax - 1)) ly -= 5.4;
    boxes.push({ x0: ax, x1: ax + lw, y: ly });
    p.push(`<path d="M${ax},${ay} L${ax + 1.5},${ly} H${ax + 1.5 + lw}" class="leader"/>`);
    p.push(text(ax + 2, ly - 0.7, label, 2, 'start'));
    p.push(text(ax + 2, ly + 2.4, first.reveal ? `откос +${fmt(first.reveal.fromSillMm)}` : level(hmm), 1.9, 'start', 'muted'));
  }
  // Цепочка от угла слева: к откосам и первым модулям блоков (привязка «Д»).
  const chain = [...nodes.values()].sort((a, b) => a - b).filter((v, i, arr) => i === 0 || v - arr[i - 1]! > 5).map((mm) => ({ x: X(mm), v: mm }));
  p.push(dimChain(chain, Y(0) + 7, Y(0) + 1));
  p.push(dimChain([{ x: X(0), v: 0 }, { x: X(L), v: L }], Y(0) + 13, Y(0) + 8));
  p.push(text(X(0) - 1.5, Y(0) + 2.5, wall.letter, 3, 'end', 'corner b'));
  p.push(text(X(L) + 1.5, Y(0) + 2.5, wall.endLetter, 3, 'start', 'corner b'));
  p.push(levelMark(X(L) + 3, Y(0), 0) + levelMark(X(L) + 3, Y(Hc), Hc));
  return p.join('');
}

function furnitureFront(f: WallFurniture, ceiling: number): { bottom: number; top: number }[] {
  switch (f.type) {
    case 'kitchen': {
      const top = f.opts?.countertopMm ?? 900;
      return [{ bottom: 0, top }, { bottom: top + 600, top: Math.min(ceiling, top + 1400) }];
    }
    case 'wardrobe': return [{ bottom: 0, top: ceiling }];
    case 'bed': return [{ bottom: 0, top: 500 }, { bottom: 500, top: f.opts?.highHeadboard ? 1300 : 1000 }];
    case 'tv': return [{ bottom: 0, top: f.opts?.standTopMm ?? 500 }, { bottom: (f.opts?.tvCenterMm ?? 1200) - 350, top: (f.opts?.tvCenterMm ?? 1200) + 350 }];
    case 'sofa': return [{ bottom: 0, top: 850 }];
    case 'desk': return [{ bottom: (f.heightMm ?? 750) - 30, top: f.heightMm ?? 750 }];
    case 'dining-table': return [];
    case 'bath': return [{ bottom: 0, top: 600 }];
    case 'sink-mirror': return [{ bottom: 650, top: 850 }, { bottom: 1000, top: 1800 }];
    case 'washer': return [{ bottom: 0, top: 850 }];
    case 'towel-rail': return [{ bottom: 500, top: 1300 }];
    case 'panel': return [{ bottom: 1400, top: 2000 }];
    default: return [{ bottom: 0, top: f.heightMm ?? 800 }];
  }
}

// ---------------------------------------------------------------- сборка комплекта

type SheetBody = (no: number, total: number) => string;
interface Sheet { title: string; body: SheetBody }

export function renderProject(plan: Plan, placement: Placement, panel: PanelResult, meta: ProjectMeta = {}, routing?: Routing): string {
  const sheets: Sheet[] = [];
  const area = { x: FRAME.x0 + 6, y: FRAME.y0 + 14, w: FRAME.x1 - FRAME.x0 - 12, h: FRAME.y1 - FRAME.y0 - 14 - 22 };

  // --- Планы
  const LIGHT_KINDS: PointKind[] = ['ceiling-light', 'lamp-outlet', 'switch', 'pass-switch', 'cross-switch'];
  const isLightSheet = (p: ElectricPoint) => p.kind === 'ceiling-light' || p.kind === 'lamp-outlet' || /switch/.test(p.kind) || (p.kind === 'cable-outlet' && p.group === 'light');
  const planBox = { x: area.x, y: area.y, w: area.w - 92, h: area.h - 10 };
  const v = fitPlan(plan, planBox);
  const lightPts = placement.points.filter(isLightSheet);
  const powerPts = placement.points.filter((p) => !isLightSheet(p) && p.kind !== 'blank');
  const panelMark = (() => {
    if (!plan.panelAt) return '';
    const o = P(v, plan.panelAt.at);
    return `<rect x="${o.x - 2.5}" y="${o.y - 1}" width="5" height="2" class="panel"/>` + text(o.x, o.y - 2, 'ЩК', 2.2, 'middle', 'b');
  })();
  sheets.push({
    title: 'План освещения',
    body: () => text(area.x, area.y - 5, `План расположения светильников и выключателей. М 1:${v.s}`, 3.5, 'start', 'b') +
      planBase(plan, v) + controlLines(plan, v, lightPts) + lightPts.map((p) => symbolAt(plan, v, p)).join('') + planLabels(plan, v, lightPts, lightPts.filter((p) => p.kind !== 'ceiling-light')) +
      legend(FRAME.x1 - 92, area.y + 4, [...LIGHT_KINDS, 'cable-outlet']) +
      text(FRAME.x1 - 92, area.y + 52, 'Пунктир — связь выключателя со светильниками', 2, 'start', 'muted') +
      text(FRAME.x1 - 92, area.y + 56, 'его группы. Подписи: позиции · высота, мм.', 2, 'start', 'muted'),
  });
  const POWER_KINDS: PointKind[] = ['socket', 'usb-socket', 'socket-ip44', 'power-outlet', 'cable-outlet', 'tv', 'utp', 'thermostat', 'intercom'];
  sheets.push({
    title: 'План розеток и силового оборудования',
    body: () => text(area.x, area.y - 5, `План расположения розеток и силового электрооборудования. М 1:${v.s}`, 3.5, 'start', 'b') +
      planBase(plan, v) + powerPts.map((p) => symbolAt(plan, v, p)).join('') + planLabels(plan, v, powerPts) + panelMark +
      legend(FRAME.x1 - 92, area.y + 4, POWER_KINDS) +
      text(FRAME.x1 - 92, area.y + 58, 'Подписи: позиции · высота от чистого пола, мм;', 2, 'start', 'muted') +
      text(FRAME.x1 - 92, area.y + 62, '«откос» — от подоконника. ЩК — щит квартирный.', 2, 'start', 'muted'),
  });

  // --- План прокладки сетей и кабельный журнал (по трассировке)
  if (routing) {
    sheets.push({
      title: 'План прокладки сетей',
      body: () => text(area.x, area.y - 5, `План прокладки электрических сетей по потолку. М 1:${v.s}`, 3.5, 'start', 'b') +
        planBase(plan, v) + routesSvg(plan, v, routing) + panelMark +
        routeLegend(FRAME.x1 - 92, area.y + 4, routing),
    });
    const rows = routing.runs.map((r) => {
      const c = panel.circuits.find((x) => x.id === r.circuit);
      const mark = r.circuit === 'LV' ? (r.kind === 'coax' ? 'RG-6 (ТВ)' : 'U/UTP кат. 5e') : `ВВГнг(А)-LS ${r.cores === 5 ? 5 : c?.cable.cores ?? 3}×${c?.cable.sectionMm2 ?? 1.5}`;
      const from = r.kind === 'branch' ? `К-${r.circuit}` : r.circuit === 'LV' ? 'слаботочный шкаф' : 'ЩК';
      const to = r.kind === 'trunk' ? `К-${r.circuit}` : r.to;
      const what = { trunk: 'питание коробки', branch: 'ответвление', direct: 'целым кабелем от щита', control: 'управление реле', utp: 'витая пара', coax: 'ТВ' }[r.kind];
      return [r.circuit === 'LV' ? '—' : r.circuit, `${from} → ${to}`, mark, String(r.lengthM), r.conduit === 'red' ? 'красная' : 'чёрная', what];
    });
    let rest = rows;
    let part = 1;
    while (rest.length > 0) {
      const cols: Col[] = [{ title: 'Линия', w: 30 }, { title: 'Трасса: начало → конец', w: 70 }, { title: 'Марка, жилы × сечение', w: 70 }, { title: 'Длина, м', w: 20, align: 'middle' }, { title: 'Гофра', w: 24, align: 'middle' }, { title: 'Примечание', w: 130 }];
      const t = table(area.x, area.y + 2, cols, rest, area.h - 50);
      const title = `Кабельный журнал${part > 1 ? ` (продолжение ${part})` : ''}`;
      sheets.push({ title, body: () => text(area.x, area.y - 5, title, 3.5, 'start', 'b') + t.svg });
      if (t.rest.length === rest.length) break;
      rest = t.rest;
      part++;
    }
  }

  // --- Развёртки и ведомости по помещениям (помещение — отдельный лист)
  for (const room of plan.rooms) {
    const pts = placement.points.filter((p) => p.room === room.id);
    const walls = roomWalls(room).filter((w) => pts.some((p) => p.wall === w.index));
    if (walls.length > 0) {
      const Hc = room.ceilingMm ?? plan.ceilingMm;
      const scale = [20, 25, 30, 40, 50].find((s) => packs(walls.map((w) => ({ w: w.lengthMm / s + 30, h: Hc / s + 34 })), area.w, area.h - 40)) ?? 50;
      const boxes = walls.map((w) => ({ room, wall: w, pts: pts.filter((p) => p.wall === w.index), w: w.lengthMm / scale + 30, h: Hc / scale + 34 }));
      const place = packPositions(boxes, area.w, area.h - 40);
      sheets.push({
        title: `${room.name}. Развёртки стен`,
        body: () => text(area.x, area.y - 5, `${room.name}. Развёртки стен`, 3.5, 'start', 'b') +
          // Ниже развёрток (они занимают area.h − 40), над основной надписью.
          roomKeyPlan(plan, room, FRAME.x1 - 70, FRAME.y1 - 57, 60, 36) +
          boxes.map((b, i) => elevation(plan, b, area.x + place[i]!.x + 6, area.y + place[i]!.y + 14, scale)).join('') +
          text(area.x, FRAME.y1 - 60, 'Высоты — от уровня чистого пола (±0,000); точки в откосах — от подоконника. Размеры — мм, цепочка — от угла к центру первого модуля блока.', 2.2, 'start', 'muted'),
      });
    }
    // Ведомость точек помещения.
    const rows = pts.map((p) => [
      p.id, KIND_NAMES[p.kind], p.ceiling ? 'потолок' : p.reveal ? `откос ${p.reveal.window}` : `${p.wallLetter}`,
      p.ceiling ? '—' : p.reveal ? `+${p.reveal.fromSillMm} от подок.` : String(p.heightMm),
      p.dMm !== undefined && !p.reveal ? `${p.dMm} от ${p.dRef}` : '—',
      p.purpose + (p.assumption ? ' (допущение)' : ''), circuitIdOf(plan, p) ?? 'слаботочка',
    ]);
    let rest = rows;
    let part = 1;
    while (rest.length > 0) {
      const chunk = rest;
      const cols: Col[] = [
        { title: 'Поз.', w: 16 }, { title: 'Наименование', w: 78 }, { title: 'Стена', w: 16, align: 'middle' },
        { title: 'Высота В, мм', w: 22, align: 'middle' }, { title: 'Привязка Д, мм', w: 40 }, { title: 'Назначение', w: 150 }, { title: 'Линия', w: 22, align: 'middle' },
      ];
      const t = table(area.x, area.y + 2, cols, chunk, area.h - 50);
      rest = t.rest;
      const title = `${room.name}. Ведомость электроточек${part > 1 ? ` (продолжение ${part})` : ''}`;
      sheets.push({ title, body: () => text(area.x, area.y - 5, title, 3.5, 'start', 'b') + t.svg });
      part++;
      if (t.rest.length === chunk.length) break;
    }
  }

  // --- Схема щита (табличная форма)
  {
    const rows = panel.circuits.map((c) => [
      c.id, c.phase, `${c.breaker.curve}${c.breaker.ratingA} ${c.breaker.poles === 2 ? '1P+N' : `${c.breaker.poles}P`}`,
      c.rcdGroupId ? `${c.rcdGroupId}: ${c.rcd.sensitivityMa} мА, тип ${c.rcd.type}` : '—',
      `ВВГнг(А)-LS ${c.cable.cores}×${c.cable.sectionMm2}`, String(c.cable.lengthM), String(c.voltageDropPct),
      (c.installedPowerW / 1000).toFixed(2), c.currentA.toFixed(1), c.name,
    ]);
    const cols: Col[] = [
      { title: 'Группа', w: 22 }, { title: 'Фаза', w: 13, align: 'middle' }, { title: 'Автомат', w: 22, align: 'middle' }, { title: 'УЗО / диф', w: 40 },
      { title: 'Кабель', w: 40 }, { title: 'L, м', w: 13, align: 'middle' }, { title: 'ΔU, %', w: 13, align: 'middle' },
      { title: 'Pу, кВт', w: 15, align: 'middle' }, { title: 'Iр, А', w: 14, align: 'middle' }, { title: 'Потребитель', w: 140 },
    ];
    let rest = rows;
    let part = 1;
    const head = [
      `Ввод: ${panel.supply.phases}ф, ${panel.supply.earthing}. Вводной автомат C${panel.supply.inputBreaker.ratingA} ${panel.supply.inputBreaker.poles}P.`,
      `Аппаратура ввода: ${panel.supply.devices.map((d) => d.name).join('; ')}.`,
      `УЗО: ${panel.rcdGroups.filter((g) => g.device === 'rcd').map((g) => `${g.id} ${g.ratingA} А ${g.sensitivityMa} мА тип ${g.type} (${g.circuitIds.join(', ')})`).join('; ') || '—'}.`,
      `Мощность: установленная ${panel.installedKW} кВт, расчётная ${panel.designKW} кВт, разрешённая ${panel.allowedKW} кВт. Корпус щита — ${panel.modules.enclosure} модулей (занято ${panel.modules.used}).`,
    ];
    while (rest.length > 0) {
      const top = part === 1 ? head.flatMap((h) => wrap(h, area.w, 2.5)) : [];
      const t = table(area.x, area.y + 2 + top.length * 3.6 + 2, cols, rest, area.h - 50 - top.length * 3.6);
      const title = `Щит квартирный ЩК. Схема электрическая принципиальная (табличная форма)${part > 1 ? `, продолжение` : ''}`;
      sheets.push({ title: 'Схема щита ЩК', body: () => text(area.x, area.y - 5, title, 3.5, 'start', 'b') + top.map((l, i) => text(area.x, area.y + 3 + i * 3.6, l, 2.5)).join('') + t.svg });
      if (t.rest.length === rest.length) break;
      rest = t.rest;
      part++;
    }
  }

  // --- Спецификация
  {
    const rows = specification(placement, panel, resolveBrief(plan.brief), routing).map((r, i) => [String(i + 1), r.name, r.type, r.unit, r.qty, r.note]);
    const cols: Col[] = [
      { title: 'Поз.', w: 12, align: 'middle' }, { title: 'Наименование и техническая характеристика', w: 150 }, { title: 'Тип, марка', w: 60 },
      { title: 'Ед. изм.', w: 16, align: 'middle' }, { title: 'Кол.', w: 16, align: 'middle' }, { title: 'Примечание', w: 90 },
    ];
    let rest = rows;
    while (rest.length > 0) {
      const t = table(area.x, area.y + 2, cols, rest, area.h - 50);
      sheets.push({ title: 'Спецификация оборудования, изделий и материалов', body: () => text(area.x, area.y - 5, 'Спецификация оборудования, изделий и материалов', 3.5, 'start', 'b') + t.svg });
      if (t.rest.length === rest.length) break;
      rest = t.rest;
    }
  }

  // --- Общие данные — первым листом, с ведомостью листов.
  const all: Sheet[] = [{ title: 'Общие данные', body: () => '' }, ...sheets];
  all[0]!.body = () => {
    const list = all.map((s, i) => [String(i + 1), s.title, '']);
    const t = table(area.x, area.y + 4, [{ title: 'Лист', w: 14, align: 'middle' }, { title: 'Наименование', w: 120 }, { title: 'Примечание', w: 30 }], list, area.h - 60, 2.5);
    const notes = [
      'Проект рекомендательный: выполнен по практике электромонтажа; нормы ПУЭ-7, СП 256.1325800, ГОСТ Р 50571 — нижняя граница. Перед монтажом проверить с электриком.',
      'Высоты установки — от уровня чистого пола (±0,000). Точки в оконных откосах — от подоконника. Привязка «Д» — от ближайшего угла или откоса проёма до центра первого модуля блока.',
      'Углы помещений обозначены буквами A, B, C… по часовой стрелке от левого верхнего угла.',
      'Кабели — ВВГнг(А)-LS: освещение 3×1,5; розетки, лоджии и кондиционеры 3×2,5; духовой шкаф 3×4; варочная панель 3×6 (или по расчёту). Силовые кабели 4 и 6 мм² — без соединений от щита до прибора.',
      'Прокладка — по потолку в гофре ПНД: красная — освещение и слаботочка, чёрная — силовые линии; не ближе 150 мм от стены. Распаечные коробки — на потолке, соединения — самозажимными клеммниками.',
      'Санузел: линии 1P+N, УЗО 10 мА (если позволяет утечка), ДСУП — медь 4 мм² к коробке уравнивания потенциалов.',
      'Щит заводской сборки с паспортом, автоматы на гребёнке; у каждого УЗО — своя нейтральная шина.',
      'Значения с пометкой «допущение» в ведомостях — решения программы, а не правила источников: согласовать с заказчиком.',
    ];
    const nx = area.x + 175;
    const lines = notes.flatMap((n, i) => wrap(`${i + 1}. ${n}`, area.w - 175 - 4, 2.5).map((l) => l));
    const brief = resolveBrief(plan.brief);
    const climate = plan.rooms.map((r) => {
      const f = [r.ac && 'кондиционер', r.floorHeating && 'тёплый пол', r.breather && 'бризер', r.humidifier && 'увлажнитель', r.curtains && 'электрокарниз'].filter(Boolean);
      return f.length ? `${r.name}: ${f.join(', ')}` : '';
    }).filter(Boolean);
    const src = [...briefSummary(brief), ...climate];
    const srcY = area.y + 4 + t.h + 10;
    const srcLines = src.flatMap((l) => wrap(l, 80, 2.2));
    const half = Math.ceil(srcLines.length / 2);
    const srcSvg = text(area.x, srcY, 'Исходные данные (анкета заказчика)', 2.8, 'start', 'b') +
      srcLines.map((l, i) => text(area.x + (i < half ? 0 : 84), srcY + 5 + (i % half) * 3.2, l, 2.2)).join('');
    return text(area.x, area.y - 5, 'Общие данные', 3.5, 'start', 'b') + text(area.x, area.y + 1.5, 'Ведомость листов', 2.8, 'start', 'b') + t.svg + srcSvg +
      text(nx, area.y + 1.5, 'Общие указания', 2.8, 'start', 'b') + lines.map((l, i) => text(nx, area.y + 7 + i * 3.6, l, 2.5)).join('') +
      legend(nx, area.y + 12 + lines.length * 3.6, ['ceiling-light', 'lamp-outlet', 'switch', 'pass-switch', 'cross-switch', 'socket', 'usb-socket', 'socket-ip44', 'power-outlet', 'cable-outlet', 'tv', 'utp', 'thermostat', 'intercom'], 'Условные обозначения (ГОСТ 21.210-2014)');
  };

  const total = all.length;
  const svgs = all.map((s, i) => {
    const no = i + 1;
    return `<svg class="a3" viewBox="0 0 ${W} ${H}" width="${W}mm" height="${H}mm" xmlns="http://www.w3.org/2000/svg">${frame({ meta, title: s.title, sheetNo: no, sheets: total, first: no === 1 })}${s.body(no, total)}</svg>`;
  });
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(plan.name)} — электрика</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=PT+Sans+Narrow:wght@400;700&display=swap" rel="stylesheet">
<style>${SHEET_CSS}</style></head><body>${svgs.join('\n')}</body></html>`;
}

/** Схема расположения помещения на плане (мини-план с выделением). */
function roomKeyPlan(plan: Plan, room: Room, x: number, y: number, w: number, h: number): string {
  const pts = plan.rooms.flatMap((r) => r.polygon);
  const minX = Math.min(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const maxX = Math.max(...pts.map((p) => p.x));
  const maxY = Math.max(...pts.map((p) => p.y));
  const k = Math.min(w / (maxX - minX), h / (maxY - minY));
  const T = (p: Pt) => `${(x + (p.x - minX) * k).toFixed(2)},${(y + (p.y - minY) * k).toFixed(2)}`;
  return plan.rooms.map((r) => `<polygon points="${normalizePolygon(r.polygon).map(T).join(' ')}" class="${r.id === room.id ? 'key-on' : 'key'}"/>`).join('') +
    roomWalls(room).map((wl) => {
      const p = wallPoint(wl, 0, 0);
      return text(x + (p.x - minX) * k, y + (p.y - minY) * k + 2.2, wl.letter, 2, 'middle', 'corner');
    }).join('');
}

function packs(boxes: { w: number; h: number }[], W0: number, H0: number): boolean {
  const pos = packPositions(boxes, W0, H0);
  return pos.every((p, i) => p.y + boxes[i]!.h <= H0 + 0.01);
}

/** Раскладка «полками» слева направо, сверху вниз. */
function packPositions(boxes: { w: number; h: number }[], W0: number, _H0: number): { x: number; y: number }[] {
  const res: { x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const b of boxes) {
    if (x + b.w > W0 && x > 0) {
      x = 0;
      y += rowH;
      rowH = 0;
    }
    res.push({ x, y });
    x += b.w;
    rowH = Math.max(rowH, b.h);
  }
  return res;
}

interface SpecRow { name: string; type: string; unit: string; qty: string; note: string }

function specification(placement: Placement, panel: PanelResult, brief: Brief, routing?: Routing): SpecRow[] {
  const rows: SpecRow[] = [];
  const count = (k: PointKind) => placement.points.filter((p) => p.kind === k).length;
  const add = (name: string, n: number, note = '', unit = 'шт.', type = '') => { if (n > 0) rows.push({ name, type, unit, qty: String(n), note }); };
  for (const k of ['socket', 'usb-socket', 'socket-ip44', 'switch', 'pass-switch', 'cross-switch', 'tv', 'utp', 'thermostat', 'intercom'] as PointKind[]) {
    const kidsNote = brief.household.kids > 0 && /socket/.test(k) ? 'со шторками (дети)' : '';
    add(KIND_NAMES[k], count(k), k === 'thermostat' ? 'родной от производителя тёплого пола' : k === 'switch' ? 'без подсветки' : kidsNote);
  }
  add('Вывод кабеля с клеммником', count('cable-outlet') + count('lamp-outlet') + count('power-outlet'));
  add('Светильник потолочный (основной / вспомогательный свет)', count('ceiling-light'), '≥ 500 лк, 4000 K');
  const wallModules = placement.points.filter((p) => p.wall !== undefined && p.kind !== 'lamp-outlet' && p.kind !== 'cable-outlet' && p.kind !== 'intercom').length;
  add('Заглушка в рамку (под кабель-канал)', count('blank'), 'канал Ø40 между блоками за ТВ и под тумбой');
  add('Подрозетник', wallModules, 'для бетона / для ГКЛ — по месту; в откосах — для ГКЛ');
  // Рамки — по блокам (считать по каждой точке).
  const frames = new Map<number, number>();
  for (const cl of clusters(placement.points.filter((p) => p.wall !== undefined && /socket|switch|tv|utp|thermostat|blank/.test(p.kind)))) {
    // Рамки бывают до 4–5 постов: длинный ряд — это несколько рамок подряд.
    for (let i = 0; i < cl.length; i += 4) {
      const n = Math.min(4, cl.length - i);
      frames.set(n, (frames.get(n) ?? 0) + 1);
    }
  }
  for (const [n, q] of [...frames.entries()].sort((a, b) => a[0] - b[0])) add(`Рамка ${n}-постовая`, q, n === 1 ? 'плюс запас' : '');
  for (const c of panel.cable) {
    rows.push({ name: `Кабель силовой ${c.mark} мм², не распространяющий горение, с низким дымо- и газовыделением`, type: `ВВГнг(А)-LS ${c.mark}`, unit: 'м', qty: String(c.meters), note: 'оценка: длина до дальней точки × 1,2' });
  }
  if (routing) {
    rows.push({ name: 'Кабель витая пара', type: 'U/UTP кат. 5e', unit: 'м', qty: String(Math.ceil(routing.lowVoltage.utpM * 1.05)), note: 'звездой от слаботочного шкафа; домофон — 2 пары' });
    rows.push({ name: 'Кабель телевизионный коаксиальный', type: 'RG-6', unit: 'м', qty: String(Math.ceil(routing.lowVoltage.coaxM * 1.05)), note: '' });
    rows.push({ name: 'Труба гофрированная ПНД красная', type: 'Ø20', unit: 'м', qty: String(Math.ceil(routing.conduit.redM * 1.05)), note: 'свет и слаботочка' });
    rows.push({ name: 'Труба гофрированная ПНД чёрная', type: 'Ø20 / Ø25 для 6–10 мм²', unit: 'м', qty: String(Math.ceil(routing.conduit.blackM * 1.05)), note: 'силовые линии' });
    rows.push({ name: 'Коробка распаечная на потолок 100×100×50', type: '', unit: 'шт.', qty: String(routing.boxes.length), note: 'по коробке на линию; соединения — самозажимными клеммниками' });
    rows.push({ name: 'Клипса для гофры', type: '', unit: 'шт.', qty: String(Math.ceil((routing.conduit.redM + routing.conduit.blackM) * 2.2)), note: 'шаг ≈ 0,5 м' });
  } else {
    const total = panel.cable.reduce((s, c) => s + c.meters, 0);
    rows.push({ name: 'Труба гофрированная ПНД', type: 'Ø20 красная / чёрная', unit: 'м', qty: String(total), note: 'красная — свет и слаботочка, чёрная — силовые' });
  }
  // Щит
  const bk = new Map<string, number>();
  for (const c of panel.circuits) {
    if (c.rcdGroupId && panel.rcdGroups.find((g) => g.id === c.rcdGroupId)?.device === 'rcbo') continue;
    const k = `Автоматический выключатель ${c.breaker.curve}${c.breaker.ratingA} ${c.breaker.poles}P`;
    bk.set(k, (bk.get(k) ?? 0) + 1);
  }
  for (const [k, n] of bk) rows.push({ name: k, type: '', unit: 'шт.', qty: String(n), note: '' });
  const rc = new Map<string, number>();
  for (const g of panel.rcdGroups) {
    const k = g.device === 'rcd' ? `УЗО ${g.ratingA} А ${g.sensitivityMa} мА тип ${g.type} 2P` : `Дифавтомат ${panel.circuits.find((c) => c.id === g.circuitIds[0])?.breaker.curve ?? 'C'}${g.ratingA} ${g.sensitivityMa} мА тип ${g.type} ${g.poles === 4 ? '4P' : '1P+N'}`;
    rc.set(k, (rc.get(k) ?? 0) + 1);
  }
  for (const [k, n] of rc) rows.push({ name: k, type: '', unit: 'шт.', qty: String(n), note: '' });
  for (const d of panel.supply.devices) rows.push({ name: d.name, type: '', unit: 'шт.', qty: '1', note: d.note ?? '' });
  const afdd = panel.circuits.filter((c) => c.afdd);
  if (afdd.length) rows.push({ name: 'Устройство защиты от дугового пробоя (УЗДП) 16 А', type: '', unit: 'шт.', qty: String(afdd.length), note: `линии ${afdd.map((c) => c.id).join(', ')}` });
  rows.push({ name: `Корпус щита ${panel.modules.enclosure} модулей с DIN-рейками, нейтральными и PE-шинами`, type: '', unit: 'шт.', qty: '1', note: 'заводской сборки' });
  return rows;
}

/** Трассы на плане: линии по потолку, коробки (ГОСТ 21.210, табл. 4: коробка ответвительная). */
function routesSvg(plan: Plan, v: PlanView, r: Routing): string {
  const parts: string[] = [];
  const order = [...r.runs].sort((a, b) => (a.circuit === 'LV' ? 0 : 1) - (b.circuit === 'LV' ? 0 : 1));
  for (const run of order) {
    const pts = run.path.map((p) => P(v, p));
    const cls = run.circuit === 'LV' ? 'rt lv' : run.conduit === 'red' ? 'rt red' : 'rt black';
    parts.push(`<polyline points="${pts.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}" class="${cls}"/>`);
    const end = pts[pts.length - 1]!;
    if (run.kind !== 'trunk') parts.push(`<circle cx="${end.x}" cy="${end.y}" r="0.45" class="drop ${run.conduit}"/>`);
  }
  for (const b of r.boxes) {
    const o = P(v, b.at);
    parts.push(`<circle cx="${o.x}" cy="${o.y}" r="1.2" class="box"/>`);
    parts.push(text(o.x + 1.6, o.y - 1, b.circuit, 1.7, 'start', 'mark'));
  }
  return parts.join('');
}

function routeLegend(x: number, y: number, r: Routing): string {
  const row = (i: number, cls: string, label: string) =>
    `<line x1="${x}" y1="${y + 4 + i * 5}" x2="${x + 8}" y2="${y + 4 + i * 5}" class="rt ${cls}"/>` + text(x + 10, y + 5 + i * 5, label, 2.2);
  return text(x, y, 'Условные обозначения', 2.5, 'start', 'b') +
    row(0, 'red', 'Свет: гофра ПНД красная') + row(1, 'black', 'Силовые линии: гофра ПНД чёрная') + row(2, 'lv', 'Слаботочка: витая пара, ТВ') +
    `<circle cx="${x + 4}" cy="${y + 19}" r="1.2" class="box"/>` + text(x + 10, y + 20, 'Коробка распаечная на потолке', 2.2) +
    `<circle cx="${x + 4}" cy="${y + 24}" r="0.45" class="drop black"/>` + text(x + 10, y + 25, 'Опуск к точке (вертикальная штроба)', 2.2) +
    text(x, y + 33, `Трассы — по потолку, ${200} мм от стен.`, 2, 'start', 'muted') +
    text(x, y + 37, `Коробок: ${r.boxes.length}. Гофра: красная ${r.conduit.redM} м, чёрная ${r.conduit.blackM} м.`, 2, 'start', 'muted') +
    text(x, y + 41, `Витая пара ${r.lowVoltage.utpM} м, ТВ-кабель ${r.lowVoltage.coaxM} м.`, 2, 'start', 'muted');
}

const SHEET_CSS = `
:root{--bg:#e9e8e3;--paper:#fff;--ink:#111;--muted:#555;--base:#8a8a85;--fill:#d9d8d2}
@media (prefers-color-scheme:dark){:root{--bg:#232321}}
html,body{margin:0;background:var(--bg)}
body{padding:16px;display:flex;flex-direction:column;align-items:center;gap:16px}
svg.a3{width:100%;max-width:1400px;height:auto;background:var(--paper);color:var(--ink);box-shadow:0 1px 4px #0003;
font-family:"PT Sans Narrow","GOST type B","Arial Narrow",sans-serif;fill:var(--ink)}
svg.a3 text{fill:var(--ink);stroke:none}
.b{font-weight:700}.muted{fill:var(--muted)!important}.corner{fill:var(--muted)!important;font-style:italic}
.sheet-edge{fill:none;stroke:#bbb;stroke-width:${LINE.hair}}
.frame{fill:none;stroke:var(--ink);stroke-width:0.5}.st{stroke:var(--ink);stroke-width:${LINE.thin}}.st-thick{stroke:var(--ink);stroke-width:0.5}
.cell{fill:none;stroke:var(--ink);stroke-width:${LINE.thin}}
.walls{fill:var(--fill);stroke:none}.room{fill:var(--paper);stroke:var(--base);stroke-width:${LINE.thin}}.room-cut{fill:var(--paper);stroke:none}
.win{stroke:var(--base);stroke-width:${LINE.hair}}
.door{fill:none;stroke:var(--base);stroke-width:${LINE.hair}}.door.portal{stroke-dasharray:1 0.8}
.furn{fill:none;stroke:#b6b5ae;stroke-width:${LINE.hair}}
.room-name{font-weight:700;fill:#444!important}
.sym{color:var(--ink);stroke:var(--ink);stroke-width:${LINE.main};fill:none;stroke-linecap:round}
.sym-t{font-family:"PT Sans Narrow","Arial Narrow",sans-serif;font-weight:700}
.mark{fill:var(--ink)}
.ctl{fill:none;stroke:#777;stroke-width:${LINE.hair};stroke-dasharray:0.8 0.6}
.panel{fill:var(--ink)}
.elev-wall{fill:none;stroke:var(--base);stroke-width:${LINE.thin}}.floor{stroke:var(--ink);stroke-width:0.35}
.opening{fill:#f4f4f1;stroke:var(--base);stroke-width:${LINE.hair}}
.front{color:var(--ink);stroke:var(--ink);stroke-width:0.18;fill:none}
.front .mod{fill:var(--paper)}.front .mod.power{fill:#fde7e7}.front .ip44{fill:#e3eefb}
.leader{fill:none;stroke:var(--ink);stroke-width:${LINE.hair}}
.dim{stroke:var(--ink);stroke-width:${LINE.hair}}.dim-tick{stroke:var(--ink);stroke-width:0.25}
.lvl{fill:none;stroke:var(--ink);stroke-width:${LINE.hair}}.thin{stroke:var(--ink);stroke-width:${LINE.hair}}
.rt{fill:none;stroke-linejoin:round}.rt.red{stroke:#d23c3c;stroke-width:0.25}.rt.black{stroke:#111;stroke-width:0.35}.rt.lv{stroke:#2c9a5a;stroke-width:0.18;stroke-dasharray:1.2 0.8}
.box{fill:var(--paper);stroke:var(--ink);stroke-width:0.3}.drop{stroke:none}.drop.red{fill:#d23c3c}.drop.black{fill:#111}
.key{fill:none;stroke:var(--base);stroke-width:${LINE.hair}}.key-on{fill:#dfe9f7;stroke:var(--ink);stroke-width:0.25}
@media print{html,body{background:#fff;padding:0;gap:0;display:block}svg.a3{width:420mm;height:297mm;max-width:none;box-shadow:none;page-break-after:always;break-after:page}}
@page{size:A3 landscape;margin:0}
`;
