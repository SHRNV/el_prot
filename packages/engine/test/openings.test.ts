import { describe, expect, it } from 'vitest';
import type { Room } from '../src/index.js';
import { openingsAgent, parseVlmOpenings, reconcileOpenings } from '../src/import/openings.js';
import { recognizeRaster, type RasterImage } from '../src/import/raster.js';
import type { RecognizedPlan } from '../src/import/recognize.js';

// Картинка 10 000 × 10 000 мм: 1 единица рамки (0–1000) = 10 мм.
const frame = { x0: 0, y0: 0, widthMm: 10000, heightMm: 10000 };
const room = (id: string, type: Room['type'], x: number, y: number, w: number, h: number): Room => ({
  id, name: id, type, polygon: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
});
const box = (label: string, x1: number, y1: number, x2: number, y2: number) => parseVlmOpenings(JSON.stringify({ openings: [{ label, bbox_2d: [x1 / 10, y1 / 10, x2 / 10, y2 / 10] }] }));

/** Прихожая 0…2000 и гостиная 2000…6000 по x, обе 0…3000 по y; наружная стена — y = 3000. */
function plan(): RecognizedPlan {
  return {
    rooms: [room('H', 'hall', 0, 0, 2000, 3000), room('L', 'living', 2000, 0, 4000, 3000)],
    doors: [
      { id: 'D1', at: { x: 1000, y: 3000 }, widthMm: 900, swingInto: 'H', hinge: 'left', entrance: true },
      { id: 'D2', at: { x: 2000, y: 1500 }, widthMm: 800, swingInto: 'L', hinge: 'left' },
      { id: 'D3', at: { x: 3000, y: 3000 }, widthMm: 800, swingInto: 'L', hinge: 'left', entrance: true },
    ],
    windows: [],
    mmPerPx: 10, scaleSource: 'areas', warnings: [],
  };
}

describe('агент «Проёмы»: ответ модели', () => {
  it('разбор: JSON в ```, синонимы типов, рамки за картинкой и без чисел отбрасываются', () => {
    const text = '```json\n{"openings":[{"label":"Front door","bbox_2d":[10,20,30,40]},{"label":"window","bbox_2d":[0,0,1200,10]},{"label":"wall","bbox_2d":[1,1,5,5]}]}\n```';
    expect(parseVlmOpenings(text)).toEqual([{ label: 'entrance', x1: 10, y1: 20, x2: 30, y2: 40 }]);
    const broken = '{"openings":[{"label":"door","bbox_2d":[100,100,150,]},{"label":"balcony door","bbox_2d":[200,300,250,330]}]}';
    expect(parseVlmOpenings(broken)).toEqual([{ label: 'balcony_door', x1: 200, y1: 300, x2: 250, y2: 330 }]);
    expect(parseVlmOpenings('не знаю')).toEqual([]);
  });

  it('один запрос «вход» с kind ent; сбой модели — пустой список', async () => {
    const kinds: string[] = [];
    const items = await openingsAgent(async (_p, kind) => { kinds.push(kind); return '{"openings":[{"label":"entrance","bbox_2d":[90,290,110,310]}]}'; });
    expect(kinds).toEqual(['ent']);
    expect(items).toHaveLength(1);
    expect(await openingsAgent(async () => { throw new Error('нет сервера'); })).toEqual([]);
  });
});

describe('агент «Проёмы»: сверка с геометрией', () => {
  it('«вход» в жилую комнату без подтверждения — окно; вход в прихожую остаётся', () => {
    const r = reconcileOpenings(plan(), [], frame);
    expect(r.doors.map((d) => d.id)).toEqual(['D1', 'D2']);
    expect(r.doors[0]!.entrance).toBe(true);
    expect(r.windows).toEqual([{ id: 'W1', at: { x: 3000, y: 3000 }, widthMm: 800, sillMm: 850, topMm: 2300 }]);
  });

  it('вход, найденный моделью, остаётся входом и в жилой комнате (дом: выход в сад)', () => {
    const r = reconcileOpenings(plan(), box('entrance', 2600, 2700, 3400, 3500), frame);
    expect(r.doors.filter((d) => d.entrance).map((d) => d.id)).toEqual(['D1', 'D3']);
    expect(r.windows).toHaveLength(0);
  });

  it('«вход» вплотную к окну той же стены — балконная дверь (дверь без входа)', () => {
    const p = plan();
    p.windows = [{ id: 'W1', at: { x: 4000, y: 3000 }, widthMm: 1500, sillMm: 850, topMm: 2300 }];
    const r = reconcileOpenings(p, [], frame);
    const d3 = r.doors.find((d) => d.id === 'D3')!;
    expect(d3.entrance).toBeUndefined();
    expect(d3.swingInto).toBe('L');
    expect(r.windows).toHaveLength(1);
  });

  it('окно в рамке входа модели: в прихожей — вход, в жилой — остаётся окном', () => {
    const p = plan();
    p.doors = p.doors.filter((d) => d.id === 'D2');
    p.windows = [
      { id: 'W1', at: { x: 1000, y: 3000 }, widthMm: 900, sillMm: 850, topMm: 2300 },
      { id: 'W2', at: { x: 4000, y: 3000 }, widthMm: 900, sillMm: 850, topMm: 2300 },
    ];
    p.warnings = ['Входная дверь не найдена — добавьте её инструментом «Дверь».'];
    const r = reconcileOpenings(p, [...box('entrance', 700, 2800, 1300, 3300), ...box('entrance', 3700, 2800, 4300, 3300)], frame);
    expect(r.doors.filter((d) => d.entrance).map((d) => d.at)).toEqual([{ x: 1000, y: 3000 }]);
    expect(r.windows.map((w) => w.id)).toEqual(['W2']);
    expect(r.warnings).toEqual([]);
  });

  it('без входа после сверки — предупреждение', () => {
    const p = plan();
    p.doors = p.doors.filter((d) => d.id !== 'D1');
    expect(reconcileOpenings(p, [], frame).warnings).toEqual(['Входная дверь не найдена — добавьте её инструментом «Дверь».']);
  });
});

/** Холст в пикселях: прямоугольники чернил (x0, y0, x1, y1 — включительно-исключительно). */
function canvas(W: number, H: number, rects: [number, number, number, number][]): RasterImage {
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  for (const [x0, y0, x1, y1] of rects) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * W + x) * 4; data[i] = data[i + 1] = data[i + 2] = 20; }
  }
  return { width: W, height: H, data };
}

describe('геометрия: блок «окно + балконная дверь»', () => {
  it('стекло на части проёма — окно и дверь без рамы рядом', () => {
    const t = 12;
    const walls: [number, number, number, number][] = [[20, 20, 420, 20 + t], [20, 20, 20 + t, 300], [420 - t, 20, 420, 300]];
    walls.push([20, 300 - t, 100, 300], [240, 300 - t, 420, 300]); // нижняя стена с проёмом 100…240
    for (const y of [300 - t, 294, 299]) walls.push([150, y, 240, y + 1]); // рама окна только на 150…240
    const r = recognizeRaster(canvas(440, 320, walls));
    const ext = r.openings.filter((o) => o.kind !== 'door').sort((a, b) => a.at.x - b.at.x);
    expect(ext.map((o) => o.kind)).toEqual(['entrance', 'window']);
    expect(ext[0]!.at.x).toBeLessThan(150);
    expect(ext[1]!.at.x).toBeGreaterThan(150);
  });
});
