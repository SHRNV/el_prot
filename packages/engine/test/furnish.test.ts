import { describe, expect, it } from 'vitest';
import {
  demoFlat, designProject, furnishPlan, normalizePolygon, pointInPolygon, roomOpenings, roomWalls, wallPoint, type Plan,
} from '../src/index.js';

const supply = { phases: 1 as const, allowedPowerKW: 15, earthing: 'TN-C-S' as const, overheadInput: false, ZeOhm: 0.4 };
const empty: Plan = { ...demoFlat, furniture: [] };

/** Прямоугольник предмета в координатах плана. */
function box(plan: Plan, f: Plan['furniture'][number]) {
  const room = plan.rooms.find((r) => r.id === f.room)!;
  const w = roomWalls(room)[f.wall as number]!;
  const pts = [wallPoint(w, f.centerMm - f.widthMm / 2, 0), wallPoint(w, f.centerMm + f.widthMm / 2, f.depthMm)];
  return { room, x0: Math.min(pts[0]!.x, pts[1]!.x), y0: Math.min(pts[0]!.y, pts[1]!.y), x1: Math.max(pts[0]!.x, pts[1]!.x), y1: Math.max(pts[0]!.y, pts[1]!.y) };
}

describe('черновая расстановка мебели', () => {
  const f = furnishPlan(empty);
  const plan = { ...empty, furniture: f };

  it('в каждом жилом помещении — своё: кровать, диван и ТВ, гарнитур, ванна и унитаз, щит', () => {
    const has = (room: string, type: string) => f.some((x) => x.room === room && x.type === type);
    expect(has('B', 'bed')).toBe(true);
    expect(has('L', 'sofa') && has('L', 'tv')).toBe(true);
    expect(has('K', 'kitchen')).toBe(true);
    expect(has('WC', 'bath') && has('WC', 'toilet')).toBe(true);
    expect(f.filter((x) => x.type === 'panel')).toHaveLength(1);
  });

  it('кровать — по формуле: ось в 1650 мм от стены с окном', () => {
    const bed = f.find((x) => x.type === 'bed')!;
    expect(bed.centerMm).toBe(1650);
  });

  it('всё внутри своих помещений, не пересекается и не стоит в проёме двери', () => {
    const boxes = f.map((x) => box(plan, x));
    for (const b of boxes) {
      const poly = normalizePolygon(b.room.polygon);
      for (const p of [{ x: b.x0 + 2, y: b.y0 + 2 }, { x: b.x1 - 2, y: b.y1 - 2 }]) expect(pointInPolygon(p, poly)).toBe(true);
    }
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const ov = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 1 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 1;
      expect(ov, `${f[i]!.type} и ${f[j]!.type}`).toBe(false);
    }
    for (const x of f) {
      const room = plan.rooms.find((r) => r.id === x.room)!;
      const doors = (roomOpenings(plan, room).get(x.wall as number) ?? []).filter((o) => o.kind === 'door');
      for (const d of doors) expect(Math.min(x.centerMm + x.widthMm / 2, d.toMm) - Math.max(x.centerMm - x.widthMm / 2, d.fromMm) <= 1).toBe(true);
    }
  });

  it('электрика по расставленной мебели: точки у кровати, ТВ-зона, кухня', () => {
    const r = designProject(plan, supply);
    const purposes = r.placement.points.map((p) => p.purpose).join('\n');
    expect(purposes).toMatch(/кроват|тумб/i);
    expect(r.placement.points.some((p) => p.kind === 'tv')).toBe(true);
    expect(purposes).toMatch(/столешниц/i);
  });

  it('стоящую мебель не трогает и не дублирует — добавляет только недостающую основную', () => {
    const bed = demoFlat.furniture.find((x) => x.type === 'bed')!;
    const res = furnishPlan({ ...empty, furniture: [bed] });
    const inB = res.filter((x) => x.room === 'B');
    expect(inB.filter((x) => x.type === 'bed')).toEqual([bed]);
    expect(inB.some((x) => x.type === 'wardrobe')).toBe(true);
    // ТВ — напротив стоящей кровати.
    const tv = inB.find((x) => x.type === 'tv');
    expect(tv).toBeTruthy();
    expect(new Set(res.map((x) => x.id)).size).toBe(res.length);
  });

  it('квартира без спальни: в комнате кровать; стиральная машина ставится сама', () => {
    const one = { ...empty, rooms: empty.rooms.map((r) => (r.type === 'bedroom' ? { ...r, type: 'office' as const } : r)) };
    const res = furnishPlan(one);
    const L = one.rooms.find((r) => r.type === 'living')!.id;
    expect(res.some((x) => x.room === L && x.type === 'bed')).toBe(true);
    expect(res.filter((x) => x.type === 'washer' || x.opts?.items?.some((i) => i.kind === 'washer'))).toHaveLength(1);
  });

  it('стиральная машина: в санузле нет места — в гарнитур вместо шкафа', () => {
    const tight = { ...empty, rooms: empty.rooms.filter((r) => r.type !== 'bathroom' && r.type !== 'laundry') };
    const res = furnishPlan(tight);
    const k = res.find((x) => x.type === 'kitchen' && x.opts?.items?.some((i) => i.kind === 'washer'))
      ?? res.find((x) => x.type === 'washer');
    expect(k).toBeTruthy();
  });
});

describe('ручной свет', () => {
  it('ручной основной свет заменяет автоматический, подсветка получает свою клавишу', () => {
    const plan: Plan = {
      ...demoFlat,
      lights: [
        { id: 'l1', room: 'L', at: { x: 4500, y: 1500 }, kind: 'spot' },
        { id: 'l2', room: 'L', at: { x: 7000, y: 1500 }, kind: 'spot' },
        { id: 'l3', room: 'L', at: { x: 3550, y: 2000 }, kind: 'strip' },
      ],
    };
    const r = designProject(plan, supply);
    const lights = r.placement.points.filter((p) => p.room === 'L' && p.kind === 'ceiling-light' && p.purpose !== 'Подвес над столом');
    expect(lights.map((p) => p.lightId).sort()).toEqual(['l1', 'l2']);
    const strip = r.placement.points.find((p) => p.lightId === 'l3')!;
    expect(strip.kind).toBe('cable-outlet');
    expect(strip.lightGroup).toBe('L:accent');
    // У подсветки — свой выключатель.
    expect(r.placement.points.some((p) => /switch/.test(p.kind) && p.lightGroup === 'L:accent')).toBe(true);
  });
});

describe('мебель с чертежа', () => {
  it('panelOnly — только щит у входа, своя мебель не появляется', async () => {
    const { demoFlat, furnishPlan } = await import('../src/index.js');
    const drawn = demoFlat.furniture.filter((f) => f.type === 'bed');
    const res = furnishPlan({ ...demoFlat, furniture: drawn }, { panelOnly: true });
    expect(res.filter((f) => f.type !== 'panel')).toEqual(drawn);
    expect(res.some((f) => f.type === 'panel')).toBe(true);
  });
});

describe('гарнитур по умолчанию', () => {
  it('в короткой кухне есть плита: посудомойка — только на остаток', async () => {
    const { defaultKitchenItems } = await import('../src/index.js');
    const kinds = (w: number) => defaultKitchenItems(w).map((i) => i.kind);
    expect(kinds(2066)).toEqual(['fridge', 'sink', 'hob', 'oven']);
    expect(kinds(2300)).toEqual(['fridge', 'sink', 'dishwasher', 'hob', 'oven']);
    expect(kinds(1500)).toEqual(['sink', 'hob', 'oven', 'cabinet']);
    expect(kinds(3000)).toContain('dishwasher');
  });
});
