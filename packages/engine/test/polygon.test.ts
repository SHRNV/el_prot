import { describe, expect, it } from 'vitest';
import {
  designProject, distanceToWalls, normalizePolygon, offsetPolygon, pointInPolygon, renderProject, roomWalls, type Plan,
} from '../src/index.js';

// Г-образная комната 5×5 м с вырезом 2×2 м в правом нижнем углу и коридор под ней.
const L = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 3000 }, { x: 3000, y: 3000 }, { x: 3000, y: 5000 }, { x: 0, y: 5000 }];
const plan: Plan = {
  id: 'l', name: 'Г-образная', ceilingMm: 2700,
  rooms: [
    { id: 'G', name: 'Гостиная', type: 'living', polygon: L },
    { id: 'H', name: 'Коридор', type: 'corridor', polygon: [{ x: 0, y: 5100 }, { x: 5000, y: 5100 }, { x: 5000, y: 6500 }, { x: 0, y: 6500 }] },
  ],
  doors: [
    { id: 'D1', at: { x: 1500, y: 5050 }, widthMm: 800, swingInto: 'G', hinge: 'left' },
    { id: 'D0', at: { x: 4500, y: 6550 }, widthMm: 900, swingInto: 'H', hinge: 'right', entrance: true },
  ],
  windows: [{ id: 'W1', at: { x: 2500, y: -50 }, widthMm: 1500, sillMm: 850, topMm: 2300 }],
  furniture: [{ id: 'sofa', type: 'sofa', room: 'G', wall: 'F', centerMm: 2500, widthMm: 2000, depthMm: 900 }],
};

describe('геометрия многоугольников', () => {
  it('Г-образная комната: 6 стен с буквами A…F, правильные длины', () => {
    const walls = roomWalls(plan.rooms[0]!);
    expect(walls.map((w) => w.letter).join('')).toBe('ABCDEF');
    expect(walls.map((w) => Math.round(w.lengthMm))).toEqual([5000, 3000, 2000, 2000, 3000, 5000]);
  });

  it('смещение контура наружу на толщину стены сохраняет прямые углы', () => {
    const o = offsetPolygon(L, 100);
    expect(o).toHaveLength(6);
    expect(o[0]!.x).toBeCloseTo(-100);
    expect(o[0]!.y).toBeCloseTo(-100);
    // Внутренний угол выреза сдвигается внутрь выреза (наружу от комнаты).
    expect(o.find((p) => Math.abs(p.x - 3100) < 1e-6 && Math.abs(p.y - 3100) < 1e-6)).toBeDefined();
  });

  it('точка в вырезе — снаружи комнаты', () => {
    expect(pointInPolygon({ x: 4000, y: 4000 }, normalizePolygon(L))).toBe(false);
    expect(pointInPolygon({ x: 1000, y: 4000 }, normalizePolygon(L))).toBe(true);
  });
});

describe('расчёт по Г-образной комнате', () => {
  const r = designProject(plan, { phases: 1, allowedPowerKW: 10, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4 });
  const poly = normalizePolygon(L);

  it('светильник и коробки — внутри комнаты, не в вырезе', () => {
    const light = r.placement.points.find((p) => p.room === 'G' && p.kind === 'ceiling-light')!;
    expect(pointInPolygon(light.ceiling!, poly)).toBe(true);
    for (const b of r.routing.boxes.filter((x) => x.room === 'G')) {
      expect(pointInPolygon(b.at, poly)).toBe(true);
      expect(distanceToWalls(b.at, poly)).toBeGreaterThanOrEqual(300);
    }
  });

  it('розетки по периметру: не меньше 1 на 4 м', () => {
    const n = r.placement.points.filter((p) => p.room === 'G' && /socket/.test(p.kind) && !p.reveal).length;
    expect(n).toBeGreaterThanOrEqual(Math.ceil(20000 / 4000));
  });

  it('листы строятся без ошибок', () => {
    const html = renderProject(plan, r.placement, r.panel!, {}, r.routing);
    expect(html).toContain('Развёртка стены F–A');
  });
});
