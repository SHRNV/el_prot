// Экспорт в DXF (формат R12, единицы — мм): подоснова и электрика по слоям, чтобы дизайнер
// или проектировщик мог открыть план в AutoCAD / nanoCAD / ArchiCAD.
// Ось Y в DXF — вверх, поэтому Y плана инвертируется.

import { furnitureCorners, normalizePolygon, roomOpenings, roomWalls, wallByRef, wallPoint } from '../plan/geometry.js';
import type { Plan, Pt } from '../plan/model.js';
import type { Placement } from '../placement/engine.js';
import type { Routing } from '../placement/routing.js';

const LAYERS: [string, number][] = [
  ['ROOMS', 7], ['DOORS', 8], ['WINDOWS', 4], ['FURNITURE', 9], ['EL_LIGHT', 2], ['EL_POWER', 5], ['EL_LOWV', 3],
  ['EL_TEXT', 7], ['EL_ROUTES_LIGHT', 1], ['EL_ROUTES_POWER', 250], ['EL_BOXES', 6],
];

export function writeDxf(plan: Plan, placement?: Placement, routing?: Routing): string {
  const out: string[] = [];
  const w = (code: number, value: string | number) => out.push(String(code), typeof value === 'number' ? fmt(value) : value);
  const Y = (y: number) => -y;
  const poly = (layer: string, pts: Pt[], closed: boolean) => {
    w(0, 'POLYLINE'); w(8, layer); w(66, 1); w(10, 0); w(20, 0); w(30, 0); w(70, closed ? 1 : 0);
    for (const p of pts) { w(0, 'VERTEX'); w(8, layer); w(10, p.x); w(20, Y(p.y)); w(30, 0); }
    w(0, 'SEQEND'); w(8, layer);
  };
  const line = (layer: string, a: Pt, b: Pt) => { w(0, 'LINE'); w(8, layer); w(10, a.x); w(20, Y(a.y)); w(30, 0); w(11, b.x); w(21, Y(b.y)); w(31, 0); };
  const circle = (layer: string, c: Pt, r: number) => { w(0, 'CIRCLE'); w(8, layer); w(10, c.x); w(20, Y(c.y)); w(30, 0); w(40, r); };
  const textAt = (layer: string, p: Pt, h: number, s: string) => { w(0, 'TEXT'); w(8, layer); w(10, p.x); w(20, Y(p.y)); w(30, 0); w(40, h); w(1, s); };

  w(0, 'SECTION'); w(2, 'HEADER'); w(9, '$ACADVER'); w(1, 'AC1009'); w(9, '$INSUNITS'); w(70, 4); w(0, 'ENDSEC');
  w(0, 'SECTION'); w(2, 'TABLES'); w(0, 'TABLE'); w(2, 'LAYER'); w(70, LAYERS.length);
  for (const [name, color] of LAYERS) { w(0, 'LAYER'); w(2, name); w(70, 0); w(62, color); w(6, 'CONTINUOUS'); }
  w(0, 'ENDTAB'); w(0, 'ENDSEC');
  w(0, 'SECTION'); w(2, 'ENTITIES');

  for (const room of plan.rooms) {
    const p = normalizePolygon(room.polygon);
    poly('ROOMS', p, true);
    const cx = p.reduce((s, q) => s + q.x, 0) / p.length;
    const cy = p.reduce((s, q) => s + q.y, 0) / p.length;
    textAt('ROOMS', { x: cx, y: cy }, 200, room.name);
    const ops = roomOpenings(plan, room);
    for (const wall of roomWalls(room)) {
      for (const o of ops.get(wall.index) ?? []) {
        if (o.kind === 'window') line('WINDOWS', wallPoint(wall, o.fromMm, -50), wallPoint(wall, o.toMm, -50));
        else if (o.door!.swingInto === room.id) {
          const d = o.door!;
          const hinge = d.hinge === 'left' ? o.fromMm : o.toMm;
          line('DOORS', wallPoint(wall, hinge, 0), wallPoint(wall, hinge, d.widthMm));
        }
      }
    }
  }
  for (const f of plan.furniture) {
    const room = plan.rooms.find((r) => r.id === f.room);
    if (!room) continue;
    const wall = wallByRef(room, f.wall);
    poly('FURNITURE', furnitureCorners(wall, f), true);
  }
  for (const p of placement?.points ?? []) {
    if (p.kind === 'blank') continue;
    const room = plan.rooms.find((r) => r.id === p.room)!;
    const at = p.ceiling ?? wallPoint(roomWalls(room)[p.wall!]!, p.posMm!, p.reveal ? -150 : 60);
    const layer = p.group === 'light' || /switch/.test(p.kind) ? 'EL_LIGHT' : p.group === 'lowvoltage' && !/socket/.test(p.kind) ? 'EL_LOWV' : 'EL_POWER';
    circle(layer, at, p.ceiling ? 120 : 45);
    textAt('EL_TEXT', { x: at.x + 60, y: at.y - 60 }, 60, `${p.id} ${p.ceiling ? '' : p.reveal ? `откос+${p.reveal.fromSillMm}` : `h${p.heightMm}`}`.trim());
  }
  for (const r of routing?.runs ?? []) {
    if (r.circuit === 'LV') continue;
    poly(r.conduit === 'red' ? 'EL_ROUTES_LIGHT' : 'EL_ROUTES_POWER', r.path, false);
  }
  for (const b of routing?.boxes ?? []) {
    circle('EL_BOXES', b.at, 60);
    textAt('EL_TEXT', { x: b.at.x + 80, y: b.at.y - 80 }, 70, b.id);
  }
  w(0, 'ENDSEC'); w(0, 'EOF');
  return out.join('\n') + '\n';
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(3);
}
