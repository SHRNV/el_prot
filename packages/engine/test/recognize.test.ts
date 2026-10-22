import { describe, expect, it } from 'vitest';
import { areaM2, demoFlat, designProject, doorRooms, parseVlmJson, planFromRaster, recognizeRaster, roomTypeFromName, type Plan } from '../src/index.js';
import { rasterizeDemo } from './raster.test.js';

// Ответ Qwen3-VL 8B на похожий план (координаты у модели приблизительные).
const answer = '```json\n{"rooms":[{"name":"Кухня","area_m2":12.9,"x":200,"y":350},{"name":"Гостиная","area_m2":"20,7","x":500,"y":400},' +
  '{"name":"Спальня","area_m2":16.1,"x":750,"y":350},{"name":"С/у","area_m2":8.5,"x":200,"y":700},{"name":"Прихожая","area_m2":13.8,"x":600,"y":700}],' +
  '"dimensions":[{"value_mm":3400,"x1":100,"y1":50,"x2":400,"y2":50},{"value_mm":4600,"x1":400,"y1":50,"x2":900,"y2":50},' +
  '{"value_mm":3600,"x1":900,"y1":50,"x2":1300,"y2":50},{"value_mm":6400,"x1":1300,"y1":100,"x2":1300,"y2":900}]}\n```';

describe('ответ модели', () => {
  it('разбирает обёртку и числа с запятой', () => {
    const l = parseVlmJson(answer);
    expect(l.rooms).toHaveLength(5);
    expect(l.rooms[1]!.areaM2).toBeCloseTo(20.7);
    expect(l.dimensions).toHaveLength(4);
  });
  it('план БТИ: номера в помещениях берут названия из экспликации', () => {
    const l = parseVlmJson('{"rooms":[{"number":"1","area_m2":"8,0","x":200,"y":700},{"name":"2","x":500,"y":400}],' +
      '"explication":[{"number":1,"name":"Туалет","area_m2":8},{"number":"2","name":"Общая комната","area_m2":"20,7"}]}');
    expect(l.rooms.map((r) => [r.name, r.areaM2])).toEqual([['Туалет', 8], ['Общая комната', 20.7]]);
  });
  it('тип помещения по названию', () => {
    expect(roomTypeFromName('С/у')).toBe('bathroom');
    expect(roomTypeFromName('Санузел')).toBe('bathroom');
    expect(roomTypeFromName('Туалет')).toBe('wc');
    expect(roomTypeFromName('Детская')).toBe('kids');
    expect(roomTypeFromName('Жилая комната')).toBe('bedroom');
    expect(roomTypeFromName('Лоджия')).toBe('balcony');
  });
});

describe('план из картинки', () => {
  const raster = recognizeRaster(rasterizeDemo());
  const labels = parseVlmJson(answer);

  it('масштаб по площадям, типы по подписям', () => {
    const r = planFromRaster(raster, labels);
    expect(r.scaleSource).toBe('areas');
    // Картинка нарисована 20 мм/пикс, площади в подписях округлены.
    expect(r.mmPerPx).toBeGreaterThan(19);
    expect(r.mmPerPx).toBeLessThan(21);
    expect(r.rooms.map((x) => x.type).sort()).toEqual(['bathroom', 'bedroom', 'hall', 'kitchen', 'living']);
    const kitchen = r.rooms.find((x) => x.type === 'kitchen')!;
    expect(areaM2(kitchen.polygon)).toBeGreaterThan(12);
    expect(areaM2(kitchen.polygon)).toBeLessThan(13.8);
  });

  it('без подписей — типы по планировке: вход → прихожая, без окон → санузел, большая с окном → гостиная', () => {
    const r = planFromRaster(raster, null, { mmPerPx: 20 });
    const types = r.rooms.map((x) => x.type).sort();
    expect(types).toContain('hall');
    expect(types).toContain('bathroom');
    expect(types).toContain('living');
    expect(r.warnings.some((w) => w.includes('Тип угадан'))).toBe(true);
  });

  it('без площадей — масштаб по размерам', () => {
    const r = planFromRaster(raster, { rooms: labels.rooms.map(({ areaM2: _, ...l }) => l), dimensions: labels.dimensions });
    expect(r.scaleSource).toBe('dimensions');
    expect(Math.abs(r.mmPerPx / 20 - 1)).toBeLessThan(0.05);
  });

  it('двери: в комнату из прихожей, в санузел — наружу; вход и окна', () => {
    const r = planFromRaster(raster, labels);
    const id = (t: string) => r.rooms.find((x) => x.type === t)!.id;
    expect(r.doors.filter((d) => d.entrance)).toHaveLength(1);
    expect(r.windows).toHaveLength(3);
    const plan: Plan = { id: 'x', name: 'x', ceilingMm: 2700, rooms: r.rooms, doors: r.doors, windows: r.windows, furniture: [] };
    const wcDoor = r.doors.find((d) => doorRooms(plan, d).some((x) => x.type === 'bathroom'))!;
    expect(doorRooms(plan, wcDoor).map((x) => x.type).sort()).toEqual(['bathroom', 'hall']);
    expect(wcDoor.swingInto).toBe(id('hall'));
    expect(r.doors.some((d) => d.swingInto === id('bedroom'))).toBe(true);
  });

  it('распознанный план считается целиком', () => {
    const r = planFromRaster(raster, labels);
    const plan: Plan = { id: 'x', name: 'x', ceilingMm: 2700, rooms: r.rooms, doors: r.doors, windows: r.windows, furniture: [] };
    const p = designProject(plan, { phases: 1, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4 });
    expect(p.placement.points.length).toBeGreaterThan(30);
    expect(p.circuits.length).toBeGreaterThan(5);
    expect(demoFlat.rooms).toHaveLength(r.rooms.length);
  });
});

describe('слияние кусков помещения', () => {
  it('два соседних куска сливаются в одно помещение, проём между ними исчезает', async () => {
    const { mergeRooms, recognizeRaster, signedArea } = await import('../src/index.js');
    const { rasterizeDemo } = await import('./raster.test.js');
    const r = recognizeRaster(rasterizeDemo());
    // Соседи по двери: найдём дверь и сольём её помещения.
    const door = r.openings.find((o) => o.kind === 'door')!;
    const [a, b] = door.rooms as [number, number];
    const into = r.rooms.map((_, i) => (i === b ? a : i));
    const m = mergeRooms(r, into);
    expect(m.rooms).toHaveLength(r.rooms.length - 1);
    const sum = Math.abs(signedArea(r.rooms[a]!.polygon)) + Math.abs(signedArea(r.rooms[b]!.polygon));
    const merged = m.rooms.map((x) => Math.abs(signedArea(x.polygon))).sort((x, y) => y - x)[0]!;
    expect(merged).toBeGreaterThanOrEqual(sum * 0.98);
    expect(m.openings.some((o) => o.kind === 'door' && o.rooms[0] === o.rooms[1])).toBe(false);
  });
});

// Сборка по надписям на маленьких «растрах»: помещения — многоугольники в пикселях, надписи —
// как у модели (рамки 0–1000). Масштаб задаём площадями подписей.
describe('сборка: подписи → помещения и масштаб', async () => {
  const { classifyText, planFromRaster, pointInPolygon, signedArea } = await import('../src/index.js');
  type RR = Parameters<typeof planFromRaster>[0];
  type Pt = { x: number; y: number };
  const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  /** Растр из многоугольников; lines — отрезки пунктира [x0, y0, x1, y1] (горизонтальные или вертикальные). */
  function fake(W: number, H: number, polys: Pt[][], lines: [number, number, number, number][] = []): RR {
    const roomMap = new Int32Array(W * H).fill(-1);
    polys.forEach((poly, i) => {
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (pointInPolygon({ x: x + 0.5, y: y + 0.5 }, poly)) roomMap[y * W + x] = i;
    });
    const mask = new Uint8Array(W * H);
    for (const [x0, y0, x1, y1] of lines) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) mask[y * W + x] = 1;
    const zero = () => new Uint8Array(W * H);
    return {
      rooms: polys.map((p) => ({ polygon: p, areaPx: Math.abs(signedArea(p)), center: { x: p.reduce((s, q) => s + q.x, 0) / p.length, y: p.reduce((s, q) => s + q.y, 0) / p.length } })),
      openings: [], wallThicknessPx: 10, thinWallPx: 4, outlined: false, skewDeg: 0,
      walls: zero(), outside: zero(), doorBridges: zero(), envelope: zero(), roomMap, lines: mask, width: W, height: H,
    };
  }
  const text = (W: number, H: number) => (t: string, x: number, y: number) => ({ text: t, x1: (x / W) * 1000 - 5, y1: (y / H) * 1000 - 5, x2: (x / W) * 1000 + 5, y2: (y / H) * 1000 + 5 });
  const m2 = (r: { polygon: Pt[] }) => Math.abs(signedArea(r.polygon)) / 1e6;
  const near = (rooms: { polygon: Pt[] }[], v: number) => rooms.some((r) => Math.abs(m2(r) / v - 1) < 0.05);

  it('надпись в рамке Г-образного помещения, но в контуре соседа — достаётся соседу', () => {
    const r = fake(900, 500, [
      [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 300 }, { x: 300, y: 300 }, { x: 300, y: 500 }, { x: 0, y: 500 }],
      rect(304, 304, 600, 500),
      rect(604, 0, 900, 500),
    ]);
    const t = text(900, 500);
    const p = planFromRaster(r, { rooms: [], dimensions: [], texts: [t('Гостиная 96,0 м²', 150, 150), t('Кухня 23,2 м²', 450, 400), t('Спальня 59,2 м²', 750, 250)] });
    expect(p.mmPerPx).toBeCloseTo(20, 0);
    const kitchen = p.rooms.find((x) => x.type === 'kitchen')!;
    expect(m2(kitchen)).toBeCloseTo(23.2, 0);
  });

  it('одна подпись из двух проходов OCR — один голос: дубль не перетягивает масштаб к паре мелких кусков', () => {
    const r = fake(600, 300, [rect(50, 50, 250, 200), rect(300, 100, 400, 192), rect(300, 200, 350, 250), rect(360, 200, 410, 250)]);
    const t = text(600, 300);
    const p = planFromRaster(r, { rooms: [], dimensions: [], texts: [t('12,0', 150, 125), t('3,7 м²', 350, 146), t('3,7 м²', 356, 150)] });
    expect(p.scaleSource).toBe('areas');
    expect(p.mmPerPx).toBeGreaterThan(19);
    expect(p.mmPerPx).toBeLessThan(21);
  });

  it('итог по квартире голосует за масштаб: сумма помещений ≈ общей площади (план БТИ)', () => {
    // Сошлась одна подпись (30), «17,8» — в помещении, разрезанном на два куска, «8,0» — в слитом.
    const r = fake(1000, 600, [rect(0, 0, 500, 600), rect(504, 0, 800, 300), rect(504, 304, 800, 600), rect(804, 0, 1000, 600)]);
    const t = text(1000, 600);
    const p = planFromRaster(r, { rooms: [], dimensions: [], texts: [t('30,0', 250, 300), t('62,0', 250, 200), t('17,8', 650, 150), t('8,0', 900, 300)] });
    expect(p.scaleSource).toBe('areas');
    expect(p.mmPerPx).toBeCloseTo(10, 0);
    // Куски помещения с «17,8» слиты.
    expect(near(p.rooms, 17.8)).toBe(true);
  });

  it('подпись, равная сумме остальных, — не итог, если сумма помещений с ней не сходится', () => {
    const r = fake(1100, 700, [
      rect(0, 0, 400, 250), rect(404, 0, 804, 250), rect(808, 0, 1008, 250),
      rect(0, 254, 500, 664), rect(504, 254, 604, 504), rect(608, 254, 808, 404), rect(812, 254, 1012, 454),
    ]);
    const t = text(1100, 700);
    const p = planFromRaster(r, { rooms: [], dimensions: [], texts: [
      t('Спальня 10м2', 200, 125), t('Спальня 10м2', 604, 125), t('Санузел 5м2', 908, 125),
      t('Кухня-гостиная 23м2', 250, 459), t('Тамбур 3м2', 708, 329), t('Крыльцо 4м2', 912, 354),
    ] });
    expect(p.mmPerPx).toBeCloseTo(10, 0);
    // Кусок 2,5 м² присоединён к кухне-гостиной до её 23 м².
    const kitchen = p.rooms.find((x) => x.name.startsWith('Кухня'))!;
    expect(m2(kitchen)).toBeCloseTo(23, 0);
  });

  it('слитая кухня-гостиная: две подписи в одном помещении голосуют суммой, помещение режется по линии', () => {
    const r = fake(820, 520, [rect(0, 0, 600, 350), rect(604, 0, 804, 500)], [[200, 0, 200, 350]]);
    const t = text(820, 520);
    const p = planFromRaster(r, { rooms: [], dimensions: [], texts: [t('Кухня 7,0', 100, 175), t('Гостиная 14,0', 400, 175), t('Холл 10,0', 704, 250)] });
    expect(p.scaleSource).toBe('areas');
    expect(near(p.rooms, 7)).toBe(true);
    expect(near(p.rooms, 14)).toBe(true);
  });

  it('зона в углу за пунктиром углом (ниша у входа) вырезается из помещения', () => {
    const r = fake(620, 420, [rect(0, 0, 400, 400), rect(404, 0, 604, 300)], [[250, 0, 250, 150], [250, 150, 400, 150]]);
    const t = text(620, 420);
    const p = planFromRaster(r, { rooms: [], dimensions: [], texts: [t('2,25', 325, 75), t('13,75', 150, 300), t('6,0', 504, 150)] });
    expect(p.mmPerPx).toBeCloseTo(10, 0);
    expect(near(p.rooms, 2.25)).toBe(true);
    expect(near(p.rooms, 13.75)).toBe(true);
  });

  it('название не теряет букву «м»', () => {
    expect(classifyText('Тамбур').word).toBe('Тамбур');
    expect(classifyText('Тамбур 3м2')).toMatchObject({ area: 3, word: 'Тамбур' });
    expect(classifyText('Кладовая 2,5 м²')).toMatchObject({ area: 2.5, word: 'Кладовая' });
  });
});
