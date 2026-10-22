import { describe, expect, it } from 'vitest';
import {
  buildPanel, circuitsFromPlacement, doorSides, normalizePolygon, placePoints, roomOpenings, roomWalls, type Plan,
} from '../src/index.js';
import { flat } from '../examples/flat-plan.js';

const room = (id: string) => flat.rooms.find((r) => r.id === id)!;
const placement = placePoints(flat);
const pts = (roomId: string) => placement.points.filter((p) => p.room === roomId);

describe('геометрия', () => {
  it('углы по часовой стрелке от левого верхнего', () => {
    const poly = normalizePolygon([{ x: 0, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 0 }]);
    expect(poly[0]).toEqual({ x: 0, y: 0 });
    expect(poly[1]).toEqual({ x: 100, y: 0 });
    const walls = roomWalls({ id: 'r', name: 'r', type: 'living', polygon: poly });
    expect(walls.map((w) => w.letter)).toEqual(['A', 'B', 'C', 'D']);
    expect(walls[0]!.inward).toEqual({ x: -0, y: 1 }); // верхняя стена — нормаль вниз, внутрь
  });

  it('проём находится на стенах обоих помещений', () => {
    const hall = roomOpenings(flat, room('H'));
    const living = roomOpenings(flat, room('L'));
    expect([...hall.values()].flat().map((o) => o.id)).toContain('D2');
    expect([...living.values()].flat().map((o) => o.id)).toContain('D2');
  });

  it('сторона ручки совпадает физически по обе стороны двери', () => {
    const living = room('L');
    const hall = room('H');
    const oL = [...roomOpenings(flat, living).values()].flat().find((o) => o.id === 'D2')!;
    const oH = [...roomOpenings(flat, hall).values()].flat().find((o) => o.id === 'D2')!;
    const sL = doorSides(flat, living, oL);
    const sH = doorSides(flat, hall, oH);
    // В гостиной полотно ложится на стену, в прихожей зоны полотна нет.
    expect(sL.leafZone).toBeDefined();
    expect(sH.leafZone).toBeUndefined();
    // Притвор D2 — у x = 4600: в гостиной это правый край проёма на стене CD, в прихожей — левый на стене AB.
    expect(sL.latch).toBe('to');
    expect(sH.latch).toBe('from');
  });
});

describe('расстановка по практике монтажа', () => {
  it('нет точек за пределами стен и за открытыми дверями', () => {
    const bad = placement.warnings.filter((w) => /выходит за стену|полотно двери|зоны 0–2/.test(w.text));
    expect(bad).toEqual([]);
  });

  it('выключатели: 900 мм, первый модуль в 150 мм от проёма', () => {
    const doorSwitches = placement.points.filter((p) => /switch/.test(p.kind) && p.dRef?.startsWith('откоса D'));
    expect(doorSwitches.length).toBeGreaterThan(5);
    for (const s of doorSwitches) expect(s.heightMm).toBe(900);
    const firstModules = doorSwitches.filter((s) => s.dMm === 150);
    expect(firstModules.length).toBeGreaterThanOrEqual(6);
  });

  it('свет прихожей из 3 точек: 2 проходных + 1 перекрёстный', () => {
    const hallMain = placement.points.filter((p) => p.lightGroup === 'H:main' && /switch/.test(p.kind));
    expect(hallMain.map((p) => p.kind).sort()).toEqual(['cross-switch', 'pass-switch', 'pass-switch']);
  });

  it('свет гостиной из 4 точек (дверь, портал, диван, откос у стола)', () => {
    const main = placement.points.filter((p) => p.lightGroup === 'L:main' && /switch/.test(p.kind));
    expect(main).toHaveLength(4);
    expect(main.filter((p) => p.kind === 'pass-switch')).toHaveLength(2);
    expect(main.filter((p) => p.kind === 'cross-switch')).toHaveLength(2);
  });

  it('санузел: свет и терморегулятор снаружи, вытяжка — внутри', () => {
    const light = placement.points.find((p) => p.lightGroup === 'WC:main' && /switch/.test(p.kind))!;
    expect(light.room).toBe('H');
    const thermo = placement.points.find((p) => p.kind === 'thermostat')!;
    expect(thermo.room).toBe('H');
    expect(thermo.posMm).toBe(light.posMm); // на одной оси
    const fan = placement.points.find((p) => p.lightGroup === 'WC:fan' && /switch/.test(p.kind))!;
    expect(fan.room).toBe('WC');
  });

  it('кровать: розетки над тумбами на 700, светильники на 1000, выключатели на 1200', () => {
    const b = pts('B');
    expect(b.filter((p) => /socket/.test(p.kind) && p.heightMm === 700)).toHaveLength(4);
    expect(b.filter((p) => p.kind === 'lamp-outlet' && p.heightMm === 1000)).toHaveLength(2);
    expect(b.filter((p) => /switch/.test(p.kind) && p.heightMm === 1200)).toHaveLength(3);
  });

  it('кухня: не меньше 4 розеток над столешницей на 1100, варочная и духовка — силовые выводы', () => {
    const k = pts('K');
    expect(k.filter((p) => p.appliance === 'countertop' && p.heightMm === 1100).length).toBeGreaterThanOrEqual(4);
    expect(k.filter((p) => p.kind === 'power-outlet').map((p) => p.group).sort()).toEqual(['hob', 'oven']);
  });

  it('у каждой точки на стене есть координата Д', () => {
    for (const p of placement.points) {
      if (p.wall !== undefined) expect(p.dMm, p.id).toBeTypeOf('number');
    }
  });

  it('розеток в жилых комнатах не меньше 1 на 4 м периметра', () => {
    for (const id of ['L', 'B']) {
      const r = room(id);
      const per = roomWalls(r).reduce((s, w) => s + w.lengthMm, 0);
      const n = pts(id).filter((p) => /socket/.test(p.kind) && !p.reveal).length;
      expect(n).toBeGreaterThanOrEqual(Math.ceil(per / 4000));
    }
  });
});

describe('группы и щит по планировке', () => {
  const circuits = circuitsFromPlacement(flat, placement);

  it('в каждой комнате свет и розетки — отдельно, кондиционеры, варочная и духовка — отдельно', () => {
    const ids = circuits.map((c) => c.id);
    for (const r of ['K', 'L', 'B', 'H']) {
      expect(ids).toContain(`${r}-L`);
      expect(ids).toContain(`${r}-S`);
    }
    expect(ids).toEqual(expect.arrayContaining(['L-AC', 'B-AC', 'K-HOB', 'K-OVEN', 'WC-WASHER', 'WC-FH']));
  });

  it('трёхфазный ввод: все линии помещения — на одной фазе', () => {
    const panel = buildPanel({ supply: { phases: 3, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4 }, circuits });
    const byRoom = new Map<string, Set<string>>();
    for (const c of panel.circuits) {
      const roomId = circuits.find((x) => x.id === c.id)!.room!;
      byRoom.set(roomId, new Set([...(byRoom.get(roomId) ?? []), c.phase]));
    }
    for (const [r, phases] of byRoom) expect(phases.size, r).toBe(1);
  });

  it('санузел: отключение L и N', () => {
    const panel = buildPanel({ supply: { phases: 1, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4, inputBreakerA: 63 }, circuits });
    for (const c of panel.circuits.filter((x) => x.id.startsWith('WC-'))) expect(c.breaker.poles).toBe(2);
  });
});

describe('устойчивость', () => {
  it('комната без мебели получает свет, выключатель и розетки', () => {
    const plan: Plan = {
      id: 't', name: 't', ceilingMm: 2700,
      rooms: [
        { id: 'R', name: 'Комната', type: 'bedroom', polygon: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }] },
        { id: 'H', name: 'Коридор', type: 'corridor', polygon: [{ x: 0, y: 3100 }, { x: 4000, y: 3100 }, { x: 4000, y: 4500 }, { x: 0, y: 4500 }] },
      ],
      doors: [{ id: 'D', at: { x: 1000, y: 3050 }, widthMm: 800, swingInto: 'R', hinge: 'left' }],
      windows: [],
      furniture: [],
    };
    const p = placePoints(plan);
    const r = p.points.filter((x) => x.room === 'R');
    expect(r.some((x) => x.kind === 'ceiling-light')).toBe(true);
    expect(r.some((x) => /switch/.test(x.kind))).toBe(true);
    expect(r.filter((x) => x.kind === 'socket').length).toBeGreaterThanOrEqual(4); // периметр 14 м
  });
});

describe('устойчивость к неаккуратной планировке', () => {
  it('комнату сдвинули, дверь больше не на её стене — расчёт не падает', async () => {
    const { demoFlat, designProject } = await import('../src/index.js');
    const rooms = demoFlat.rooms.map((r) => (r.id === 'B' ? { ...r, polygon: r.polygon.map((p) => ({ x: p.x - 300, y: p.y - 650 })) } : r));
    const r = designProject({ ...demoFlat, rooms }, { phases: 1, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4 });
    expect(r.placement.points.length).toBeGreaterThan(20);
  });
});

describe('пустой и неполный план', () => {
  it('без помещений расчёт не падает; мебель и свет удалённого помещения пропускаются', async () => {
    const { demoFlat, designProject } = await import('../src/index.js');
    const supply = { phases: 1, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4 } as const;
    const empty = designProject({ ...demoFlat, rooms: [], panelAt: undefined }, supply);
    expect(empty.placement.points).toHaveLength(0);
    expect(empty.panel).toBeNull();
    const noKitchen = designProject({ ...demoFlat, rooms: demoFlat.rooms.filter((r) => r.id !== 'K'), lights: [{ id: 'L1', room: 'K', at: { x: 1000, y: 1000 }, kind: 'spot' }] }, supply);
    expect(noKitchen.placement.points.some((p) => p.room === 'K')).toBe(false);
  });
});
