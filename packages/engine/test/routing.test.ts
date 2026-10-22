import { describe, expect, it } from 'vitest';
import { CEILING_OFFSET_MM, demoFlat, designProject, normalizePolygon, placePoints, renderProject, routePlan, type SupplyInput } from '../src/index.js';

const supply: SupplyInput = { phases: 1, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4, inputBreakerA: 63 };
const plan = { ...demoFlat, panelAt: { room: 'H', at: { x: 6300, y: 6400 } } };
const placement = placePoints(plan);
const routing = routePlan(plan, placement);

describe('трассировка', () => {
  it('по коробке на каждую линию света и розеток; силовые — без коробок', () => {
    const boxed = routing.boxes.map((b) => b.circuit).sort();
    expect(boxed).toEqual(['B-L', 'B-S', 'H-L', 'H-S', 'K-L', 'K-S', 'L-L', 'L-S', 'WC-L', 'WC-S']);
    for (const cid of ['K-HOB', 'K-OVEN', 'WC-WASHER', 'L-AC']) {
      expect(routing.runs.filter((r) => r.circuit === cid).every((r) => r.kind === 'direct')).toBe(true);
    }
  });

  it('коробка стоит внутри своего помещения, не ближе 300 мм к стенам', () => {
    for (const b of routing.boxes) {
      const poly = normalizePolygon(plan.rooms.find((r) => r.id === b.room)!.polygon);
      expect(b.at.x).toBeGreaterThanOrEqual(Math.min(...poly.map((p) => p.x)) + 300);
      expect(b.at.x).toBeLessThanOrEqual(Math.max(...poly.map((p) => p.x)) - 300);
      expect(b.at.y).toBeGreaterThanOrEqual(Math.min(...poly.map((p) => p.y)) + 300);
      expect(b.at.y).toBeLessThanOrEqual(Math.max(...poly.map((p) => p.y)) - 300);
    }
  });

  it('трасса по потолку идёт в 200 мм от стены, а точка — вертикальным опуском', () => {
    expect(CEILING_OFFSET_MM).toBe(200);
    const wallIds = new Set(placement.points.filter((p) => p.wall !== undefined).map((p) => p.id));
    const branch = routing.runs.find((r) => r.kind === 'branch' && wallIds.has(r.to))!;
    expect(branch.dropMm).toBeGreaterThan(0);
    expect(branch.path.length).toBe(3); // L-образная трасса
  });

  it('выключатель санузла в прихожей питается от коробки линии санузла', () => {
    const sw = placement.points.find((p) => p.lightGroup === 'WC:main' && /switch/.test(p.kind))!;
    expect(routing.runs.find((r) => r.to === sw.id)?.circuit).toBe('WC-L');
  });

  it('перекрёстный выключатель — 5-жильным кабелем', () => {
    const cross = placement.points.find((p) => p.kind === 'cross-switch')!;
    expect(routing.runs.find((r) => r.to === cross.id)?.cores).toBe(5);
  });

  it('слаботочка звездой: витая пара к каждой RJ45, домофону — две пары', () => {
    const utp = placement.points.filter((p) => p.kind === 'utp');
    const runs = routing.runs.filter((r) => r.kind === 'utp');
    expect(runs.length).toBe(utp.length + placement.points.filter((p) => p.kind === 'intercom').length);
    expect(routing.lowVoltage.utpM).toBeGreaterThan(20);
    expect(routing.lowVoltage.coaxM).toBeGreaterThan(10);
  });
});

describe('метраж в расчёте', () => {
  const r = designProject(plan, supply);
  it('длина для ΔU — самый дальний путь, кабель в спецификации — сумма трасс', () => {
    const ls = r.panel!.circuits.find((c) => c.id === 'L-S')!;
    expect(ls.cable.lengthM).toBe(r.routing.byCircuit['L-S']!.maxPathM);
    expect(r.routing.byCircuit['L-S']!.totalM).toBeGreaterThan(ls.cable.lengthM);
    const total = r.panel!.cable.reduce((s, c) => s + c.meters, 0);
    expect(total).toBeGreaterThan(250);
    expect(total).toBeLessThan(800);
    expect(r.panel!.cable.map((c) => c.mark)).toContain('5×1.5');
  });

  it('листы: план прокладки, кабельный журнал и коробки в спецификации', () => {
    const html = renderProject(plan, r.placement, r.panel!, {}, r.routing);
    expect(html).toContain('План прокладки электрических сетей');
    expect(html).toContain('Кабельный журнал');
    expect(html).toContain('Коробка распаечная на потолок');
    expect(html).toContain('U/UTP кат. 5e');
  });
});
