import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aggregate, loadDataset, scoreItem, type ItemScore } from '../eval/dataset.js';

// Регрессия распознавания на синтетическом датасете (tools/dataset/gen_synth.py), только геометрия.
const dir = resolve(__dirname, '../../../datasets/synth');

describe.skipIf(!existsSync(dir))('датасет планировок', () => {
  it('застройщик, БТИ, серые, цветные, без подписей — без ошибок; остальное — не хуже достигнутого', async () => {
    const scores: ItemScore[] = [];
    for (const { id, gt } of loadDataset(dir)) scores.push(await scoreItem(dir, gt, id, false));
    for (const st of ['developer', 'color', 'gray', 'bare', 'bti']) {
      const a = aggregate(scores.filter((s) => s.style === st));
      expect([st, a.roomR, a.roomP, a.door, a.win, a.ent]).toEqual([st, 1, 1, 1, 1, 1]);
    }
    // Стены контуром и сканы — не хуже достигнутого.
    const all = aggregate(scores);
    expect(all.roomR).toBeGreaterThanOrEqual(0.97);
    expect(all.roomP).toBeGreaterThanOrEqual(0.99);
    expect(all.door).toBeGreaterThanOrEqual(0.95);
    expect(all.win).toBeGreaterThanOrEqual(0.95);
    expect(all.ent).toBeGreaterThanOrEqual(0.95);
  }, 60000);
});
