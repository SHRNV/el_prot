import { describe, expect, it } from 'vitest';
import { demoFlat, designProject, detectRooms, parseDxf, signedArea, writeDxf } from '../src/index.js';

const supply = { phases: 1 as const, allowedPowerKW: 15, earthing: 'TN-C-S' as const, overheadInput: false, ZeOhm: 0.4, inputBreakerA: 63 };

describe('экспорт DXF', () => {
  const r = designProject(demoFlat, supply);
  const dxf = writeDxf(demoFlat, r.placement, r.routing);

  it('слои подосновы и электрики, единицы — мм', () => {
    expect(dxf).toContain('$INSUNITS');
    for (const l of ['ROOMS', 'EL_POWER', 'EL_LIGHT', 'EL_ROUTES_POWER', 'EL_BOXES']) expect(dxf).toContain(l);
    expect(dxf.trim().endsWith('EOF')).toBe(true);
  });

  it('читается обратно: 5 помещений тех же площадей, мебель не принята за помещения', () => {
    const d = parseDxf(dxf);
    expect(d.unitMm).toBe(1);
    expect(d.unitsGuessed).toBe(false);
    const rooms = detectRooms(d);
    expect(rooms).toHaveLength(5);
    const areas = rooms.map((p) => Math.round(Math.abs(signedArea(p)) / 1e5) / 10).sort((a, b) => a - b);
    const expected = demoFlat.rooms.map((rm) => Math.round(Math.abs(signedArea(rm.polygon)) / 1e5) / 10).sort((a, b) => a - b);
    expect(areas).toEqual(expected);
  });
});

describe('чтение DXF', () => {
  const dxf = (body: string, units = 4) =>
    `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n${units}\n0\nENDSEC\n0\nSECTION\n2\nBLOCKS\n` +
    `0\nBLOCK\n2\nBOX\n10\n0\n20\n0\n0\nLINE\n8\nWALLS\n10\n0\n20\n0\n11\n1\n21\n0\n0\nENDBLK\n0\nENDSEC\n` +
    `0\nSECTION\n2\nENTITIES\n${body}0\nENDSEC\n0\nEOF\n`;

  it('LWPOLYLINE в метрах — пересчёт в мм и ось Y вниз', () => {
    const d = parseDxf(dxf('0\nLWPOLYLINE\n8\nПомещения\n90\n4\n70\n1\n10\n0\n20\n0\n10\n4\n20\n0\n10\n4\n20\n3\n10\n0\n20\n3\n', 6));
    expect(d.unitMm).toBe(1000);
    const rooms = detectRooms(d);
    expect(rooms).toHaveLength(1);
    expect(Math.abs(signedArea(rooms[0]!)) / 1e6).toBeCloseTo(12);
    // Верх чертежа (y = 3 м) — сверху на плане.
    expect(Math.min(...rooms[0]!.map((p) => p.y))).toBe(1000);
  });

  it('вставка блока с поворотом и масштабом', () => {
    const d = parseDxf(dxf('0\nINSERT\n8\n0\n2\nBOX\n10\n100\n20\n0\n41\n500\n42\n500\n50\n90\n'));
    expect(d.segments).toHaveLength(1);
    const [x1, , x2] = d.segments[0]!;
    // Отрезок длиной 1 × 500, повёрнутый на 90°, — вертикальный.
    expect(Math.abs(x2 - x1)).toBeLessThan(1);
  });

  it('без $INSUNITS единицы угадываются по размеру', () => {
    const body = '0\nLINE\n8\n0\n10\n0\n20\n0\n11\n12000\n21\n0\n';
    const d = parseDxf(`0\nSECTION\n2\nENTITIES\n${body}0\nENDSEC\n0\nEOF\n`);
    expect(d.unitsGuessed).toBe(true);
    expect(d.unitMm).toBe(1);
  });
});
