import { describe, expect, it } from 'vitest';
import { askFurniture, dropLattice, furnitureFromBoxes, hasDrawnFurniture, mergeBoxes, parseVlmFurniture, plausibleFurniture, typesFromFurniture, wallByRef, type Room } from '../src/index.js';

// Картинка 10 000 × 10 000 мм: 1 единица рамки (0–1000) = 10 мм.
const frame = { x0: 0, y0: 0, widthMm: 10000, heightMm: 10000 };
const room = (id: string, x: number, y: number, w: number, h: number, type: Room['type'] = 'bedroom'): Room => ({
  id, name: id, type, polygon: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
});
const box = (label: string, x1: number, y1: number, x2: number, y2: number) => ({ label, x1: x1 / 10, y1: y1 / 10, x2: x2 / 10, y2: y2 / 10 });

describe('мебель с плана', () => {
  it('разбор ответа модели: JSON с items, массив, мусор и рамки за картинкой', () => {
    expect(parseVlmFurniture('```json\n{"items":[{"label":"Bed","bbox_2d":[1,2,300,400]},{"label":"sofa","bbox_2d":[0,0,1200,10]}]}\n```')).toEqual([{ label: 'bed', x1: 1, y1: 2, x2: 300, y2: 400 }]);
    expect(parseVlmFurniture('[{"label":"washing machine","bbox_2d":["10","10","50","50"]}]')[0]!.label).toBe('washing_machine');
    expect(parseVlmFurniture('нет мебели')).toEqual([]);
  });

  it('битый JSON — предметы по одному, рамка без числа пропускается', () => {
    const text = '```json\n{"items":[{"label":"bed","bbox_2d":[10,20,300,400]},{"label":"toilet","bbox_2d":[490,420,520,]},{"label":"sink","bbox_2d":[580,480,610,510]}]}\n```';
    expect(parseVlmFurniture(text)).toEqual([{ label: 'bed', x1: 10, y1: 20, x2: 300, y2: 400 }, { label: 'sink', x1: 580, y1: 480, x2: 610, y2: 510 }]);
  });

  it('решётка одинаковых рамок вплотную — вырожденный ответ, убирается; пара и разные размеры остаются', () => {
    const cell = (label: string, x: number, y: number) => ({ label, x1: x, y1: y, x2: x + 34, y2: y + 34 });
    const grid = [cell('armchair', 238, 348), cell('armchair', 272, 348), cell('armchair', 306, 348), cell('armchair', 238, 382)];
    const real = [{ label: 'sink', x1: 600, y1: 100, x2: 630, y2: 130 }, { label: 'sink', x1: 630, y1: 100, x2: 660, y2: 130 }, { label: 'bed', x1: 100, y1: 600, x2: 250, y2: 800 }];
    expect(dropLattice([...grid, ...real])).toEqual(real);
  });

  it('слияние ответов: тот же предмет — один, ТВ на тумбе у дивана — отдельно', () => {
    const merged = mergeBoxes([
      { label: 'bed', x1: 100, y1: 100, x2: 300, y2: 400 }, { label: 'bed', x1: 110, y1: 100, x2: 300, y2: 390 },
      { label: 'sofa', x1: 500, y1: 500, x2: 700, y2: 600 }, { label: 'tv', x1: 520, y1: 560, x2: 640, y2: 600 },
    ]);
    expect(merged.map((b) => b.label).sort()).toEqual(['bed', 'sofa', 'tv']);
    expect(merged.find((b) => b.label === 'bed')!.x1).toBe(105);
  });

  it('агент: два запроса сливаются, сбой одного не губит другой', async () => {
    const answers: Record<string, string> = {
      furn: '{"items":[{"label":"bed","bbox_2d":[100,100,300,400]},{"label":"sofa","bbox_2d":[500,500,700,600]}]}',
      furn2: '{"items":[{"label":"bed","bbox_2d":[105,100,300,400]},{"label":"wardrobe","bbox_2d":[100,420,300,460]}]}',
    };
    const kinds: string[] = [];
    const got = await askFurniture(async (_prompt, kind) => { kinds.push(kind); return answers[kind]!; });
    expect(kinds.sort()).toEqual(['furn', 'furn2']);
    expect(got.map((b) => b.label).sort()).toEqual(['bed', 'sofa', 'wardrobe']);
    const half = await askFurniture(async (_prompt, kind) => { if (kind === 'furn2') throw new Error('нет связи'); return answers[kind]!; });
    expect(half.map((b) => b.label).sort()).toEqual(['bed', 'sofa']);
  });

  it('кровать — изголовьем к стене поперёк длинной стороны; матрас по ширине', () => {
    const B = room('B', 0, 0, 4000, 3500);
    // Кровать 1750 × 2100 у верхней стены (изголовье сверху), с зазором 100 мм.
    const [bed] = furnitureFromBoxes([B], [box('bed', 1100, 100, 2850, 2200)], frame);
    const w = wallByRef(B, bed!.wall);
    expect(Math.abs(w.dir.x)).toBeCloseTo(1); // стена горизонтальная
    expect(w.a.y).toBe(0);
    expect(bed!.widthMm).toBe(1750);
    expect(bed!.depthMm).toBe(2200);
    expect(bed!.opts?.mattressMm).toBe(1600);
  });

  it('обеденный стол посреди кухни — с отступом от стены; мойка у гарнитура отбрасывается', () => {
    const K = room('K', 0, 0, 4000, 4000, 'kitchen');
    const list = furnitureFromBoxes([K], [
      box('kitchen', 0, 0, 3000, 600), box('sink', 1000, 0, 1600, 500), box('dining_table', 1500, 2000, 2700, 2800),
    ], frame);
    const table = list.find((f) => f.type === 'dining-table')!;
    expect(table.offsetMm).toBeGreaterThan(1000);
    expect(list.find((f) => f.type === 'kitchen')!.widthMm).toBe(3000);
    expect(plausibleFurniture([K], list).map((f) => f.type).sort()).toEqual(['dining-table', 'kitchen']);
  });

  it('рамка вне помещений и неизвестные предметы пропускаются', () => {
    const B = room('B', 0, 0, 3000, 3000);
    expect(furnitureFromBoxes([B], [box('bed', 5000, 5000, 7000, 7000), box('armchair', 100, 100, 800, 800)], frame)).toEqual([]);
  });

  it('сантехника в жилой комнате — неправдоподобна; тип угаданного помещения — по мебели', () => {
    const A = room('A', 0, 0, 2000, 2000, 'bedroom');
    const C = room('C', 3000, 0, 4000, 4000, 'living');
    const list = furnitureFromBoxes([A, C], [box('bathtub', 0, 0, 1700, 750), box('toilet', 1400, 1300, 1900, 1990), box('bed', 4000, 0, 5800, 2100)], frame);
    expect(plausibleFurniture([A, C], list).map((f) => f.type)).toEqual(['bed']);
    const typed = typesFromFurniture([A, C], list, ['A', 'C']);
    expect(typed.map((r) => r.type)).toEqual(['bathroom', 'bedroom']);
    expect(typed[0]!.name).toBe('Санузел');
    expect(plausibleFurniture(typed, list)).toHaveLength(3);
    // «Туалет №4» с ванной — санузел, номер сохраняется.
    const W = { ...room('W', 0, 0, 2000, 2000, 'wc'), name: 'Туалет №4' };
    expect(typesFromFurniture([W], furnitureFromBoxes([W], [box('bathtub', 0, 0, 1700, 750)], frame), [])[0]).toMatchObject({ type: 'bathroom', name: 'Санузел №4' });
    // Помещение с названием с плана не перетипизируем.
    expect(typesFromFurniture([A, C], list, [])[0]!.type).toBe('bedroom');
  });

  it('«мебель нарисована» — не только сантехника и хотя бы три предмета', () => {
    const W = room('W', 0, 0, 2500, 2500, 'bathroom');
    const plumbing = furnitureFromBoxes([W], [box('bathtub', 0, 0, 1700, 750), box('toilet', 1900, 1000, 2490, 1700), box('sink', 0, 1800, 600, 2490)], frame);
    expect(plumbing).toHaveLength(3);
    expect(hasDrawnFurniture(plumbing)).toBe(false);
    const B = room('B', 3000, 0, 4000, 4000);
    const more = furnitureFromBoxes([W, B], [box('bathtub', 0, 0, 1700, 750), box('toilet', 1900, 1000, 2490, 1700), box('bed', 4000, 0, 5800, 2100)], frame);
    expect(hasDrawnFurniture(more)).toBe(true);
  });
});
