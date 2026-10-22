// Трассировка по практике монтажа:
// - кабели идут по потолку в гофре, не ближе 200 мм от стены, к точке — вертикальным опуском;
// - свет и розетки разветвляются в распаечной коробке на потолке (по коробке на линию);
// - силовые линии (варочная, духовка, кондиционер, стиралка и т. п.) — целым кабелем от щита до прибора;
// - модули одного блока соединяются перемычкой, опуск — один на блок;
// - слаботочка (витая пара, ТВ) — звездой от слаботочного шкафа;
// - гофра: красная — свет и слаботочка, чёрная — силовые линии.

import { nearestInside, normalizePolygon, projectToWall, roomWalls, wallPoint, type Wall } from '../plan/geometry.js';
import type { Plan, Pt, Room } from '../plan/model.js';
import { DIRECT_GROUPS, circuitIdOf, panelLocation } from './circuits.js';
import type { ElectricPoint, Placement } from './engine.js';

/** Отступ трассы от стены на потолке, мм (не ближе 150, лучше 200–250). */
export const CEILING_OFFSET_MM = 200;
/** Запас на разделку на каждый конец кабеля, м. */
const END_SLACK_M = 0.3;
/** Перемычка между соседними модулями блока, м. */
const JUMPER_M = 0.15;
/** Высота центра щита от пола, мм. */
const PANEL_HEIGHT_MM = 1700;

export interface JunctionBox {
  id: string;
  circuit: string;
  room: string;
  at: Pt;
}

export type RunKind = 'trunk' | 'branch' | 'direct' | 'control' | 'utp' | 'coax';

export interface CableRun {
  id: string;
  /** Линия щита; для слаботочки — 'LV'. */
  circuit: string;
  kind: RunKind;
  /** Жил: 3, для перекрёстного выключателя 5 (четыре провода). */
  cores: 3 | 5;
  /** Ломаная по потолку в координатах плана. */
  path: Pt[];
  /** Подъём от щита и опуск к точке, мм. */
  riseMm: number;
  dropMm: number;
  lengthM: number;
  /** Куда идёт: коробка или первая точка блока. */
  to: string;
  conduit: 'red' | 'black';
}

export interface Routing {
  panel: Pt;
  boxes: JunctionBox[];
  runs: CableRun[];
  /** По линиям щита: общий метраж и длина самого дальнего пути (для ΔU и петли). */
  byCircuit: Record<string, { totalM: number; maxPathM: number }>;
  lowVoltage: { utpM: number; coaxM: number };
  conduit: { redM: number; blackM: number };
}

const manhattan = (a: Pt, b: Pt) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const lPath = (a: Pt, b: Pt): Pt[] => [a, { x: b.x, y: a.y }, b];
const m1 = (mm: number) => Math.ceil(mm / 100) / 10;

interface Cluster { pts: ElectricPoint[]; ceil: Pt; dropMm: number; room: Room }

function clusterOf(plan: Plan, pts: ElectricPoint[]): Cluster[] {
  const res: Cluster[] = [];
  const height = (p: ElectricPoint) => {
    if (p.reveal) return (plan.windows.find((w) => w.id === p.reveal!.window)?.sillMm ?? 850) + p.reveal.fromSillMm;
    return p.heightMm ?? 0;
  };
  const sorted = [...pts].sort((a, b) => a.room.localeCompare(b.room) || (a.wall ?? -1) - (b.wall ?? -1) || height(a) - height(b) || (a.posMm ?? 0) - (b.posMm ?? 0));
  for (const p of sorted) {
    const room = plan.rooms.find((r) => r.id === p.room)!;
    const ceiling = room.ceilingMm ?? plan.ceilingMm;
    const last = res[res.length - 1];
    const q = last?.pts[last.pts.length - 1];
    if (q && p.wall !== undefined && q.room === p.room && q.wall === p.wall && height(q) === height(p) && !!q.reveal === !!p.reveal &&
      Math.abs((p.posMm ?? 0) - (q.posMm ?? 0)) <= 80) {
      last!.pts.push(p);
      continue;
    }
    if (p.ceiling) {
      res.push({ pts: [p], ceil: p.ceiling, dropMm: 0, room });
    } else {
      const w = roomWalls(room)[p.wall!]!;
      res.push({ pts: [p], ceil: wallPoint(w, p.posMm!, CEILING_OFFSET_MM), dropMm: Math.max(0, ceiling - height(p)), room });
    }
  }
  return res;
}

/** Коробка: «медиана» точек линии, внутри помещения линии с отступом 300 мм от стен. */
function boxSpot(clusters: Cluster[], room: Room): Pt {
  const xs = clusters.map((c) => c.ceil.x).sort((a, b) => a - b);
  const ys = clusters.map((c) => c.ceil.y).sort((a, b) => a - b);
  const mx = xs[Math.floor(xs.length / 2)]!;
  const my = ys[Math.floor(ys.length / 2)]!;
  // Внутри помещения (в т. ч. Г-образного) и не ближе 300 мм к стенам.
  const p = nearestInside({ x: mx, y: my }, normalizePolygon(room.polygon), 300);
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

/** Точка щита на потолке: в 200 мм от стены, на которой висит щит. */
function panelOnCeiling(plan: Plan): { at: Pt; wall?: Wall } {
  const p = panelLocation(plan);
  let best: { w: Wall; pos: number; d: number } | undefined;
  for (const room of plan.rooms) {
    for (const w of roomWalls(room)) {
      const { posMm, offsetMm } = projectToWall(w, p);
      if (posMm < 0 || posMm > w.lengthMm || offsetMm < -300) continue;
      const d = Math.abs(offsetMm);
      if (!best || d < best.d) best = { w, pos: posMm, d };
    }
  }
  if (!best || best.d > 600) return { at: p };
  return { at: wallPoint(best.w, best.pos, CEILING_OFFSET_MM), wall: best.w };
}

export function routePlan(plan: Plan, placement: Placement): Routing {
  const pc = panelOnCeiling(plan);
  const panel = pc.at;
  // От щита сначала уходим от его стены вглубь, потом вдоль — трассы не жмутся к стене.
  const fromPanel = (b: Pt): Pt[] => {
    if (pc.wall && Math.abs(pc.wall.dir.x) > Math.abs(pc.wall.dir.y)) return [panel, { x: panel.x, y: b.y }, b];
    return lPath(panel, b);
  };
  const boxes: JunctionBox[] = [];
  const runs: CableRun[] = [];
  const byCircuit: Routing['byCircuit'] = {};
  let utp = 0;
  let coax = 0;
  const panelCeiling = plan.ceilingMm;
  const rise = Math.max(0, panelCeiling - PANEL_HEIGHT_MM);

  const byId = new Map<string, ElectricPoint[]>();
  for (const p of placement.points) {
    if (p.kind === 'blank') continue;
    const cid = circuitIdOf(plan, p);
    if (cid === null) {
      // Слаботочка — звездой от слаботочного шкафа (рядом со щитом).
      if (p.kind === 'utp' || p.kind === 'tv' || p.kind === 'intercom') {
        const [cl] = clusterOf(plan, [p]);
        const len = m1(manhattan(panel, cl!.ceil) + rise + cl!.dropMm) + 2 * END_SLACK_M;
        const n = p.kind === 'intercom' ? 2 : 1; // домофон: 2 витые пары
        if (p.kind === 'tv') coax += len; else utp += len * n;
        runs.push({ id: `LV.${p.id}`, circuit: 'LV', kind: p.kind === 'tv' ? 'coax' : 'utp', cores: 3, path: fromPanel(cl!.ceil), riseMm: rise, dropMm: cl!.dropMm, lengthM: round1(len * n), to: p.id, conduit: 'red' });
      }
      continue;
    }
    byId.set(cid, [...(byId.get(cid) ?? []), p]);
  }

  for (const [cid, pts] of byId) {
    const clusters = clusterOf(plan, pts);
    const direct = cid === 'CTRL' || pts.every((p) => DIRECT_GROUPS.includes(p.group));
    const conduit: 'red' | 'black' = cid.endsWith('-L') || cid === 'CTRL' ? 'red' : 'black';
    const ownRoomId = cid.split('-')[0]!;
    const ownRoom = plan.rooms.find((r) => r.id === ownRoomId) ?? clusters[0]!.room;
    let total = 0;
    let maxPath = 0;
    const jumpers = clusters.reduce((s, c) => s + (c.pts.length - 1) * JUMPER_M, 0);
    if (direct) {
      // Целым кабелем от щита до каждого прибора (силовые 4 и 6 мм² — без соединений).
      for (const c of clusters) {
        const len = m1(manhattan(panel, c.ceil) + rise + c.dropMm) + 2 * END_SLACK_M;
        runs.push({ id: `${cid}.${runs.length}`, circuit: cid, kind: cid === 'CTRL' ? 'control' : 'direct', cores: 3, path: fromPanel(c.ceil), riseMm: rise, dropMm: c.dropMm, lengthM: round1(len), to: c.pts[0]!.id, conduit });
        total += len;
        maxPath = Math.max(maxPath, len);
      }
    } else {
      const at = boxSpot(clusters, ownRoom);
      const box: JunctionBox = { id: `К-${cid}`, circuit: cid, room: ownRoom.id, at };
      boxes.push(box);
      const trunk = m1(manhattan(panel, at) + rise) + 2 * END_SLACK_M;
      runs.push({ id: `${cid}.trunk`, circuit: cid, kind: 'trunk', cores: 3, path: fromPanel(at), riseMm: rise, dropMm: 0, lengthM: round1(trunk), to: box.id, conduit });
      total += trunk;
      let farBranch = 0;
      for (const c of clusters) {
        const cross = c.pts.some((p) => p.kind === 'cross-switch');
        const len = m1(manhattan(at, c.ceil) + c.dropMm) + 2 * END_SLACK_M;
        runs.push({ id: `${cid}.${runs.length}`, circuit: cid, kind: 'branch', cores: cross ? 5 : 3, path: lPath(at, c.ceil), riseMm: 0, dropMm: c.dropMm, lengthM: round1(len), to: c.pts[0]!.id, conduit });
        total += len;
        farBranch = Math.max(farBranch, len);
      }
      maxPath = trunk + farBranch;
    }
    byCircuit[cid] = { totalM: round1(total + jumpers), maxPathM: round1(maxPath) };
  }

  const redM = runs.filter((r) => r.conduit === 'red').reduce((s, r) => s + r.lengthM, 0);
  const blackM = runs.filter((r) => r.conduit === 'black').reduce((s, r) => s + r.lengthM, 0);
  return {
    panel, boxes, runs, byCircuit,
    lowVoltage: { utpM: Math.ceil(utp), coaxM: Math.ceil(coax) },
    conduit: { redM: Math.ceil(redM), blackM: Math.ceil(blackM) },
  };
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}
