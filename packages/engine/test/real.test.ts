import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { decodePng } from '../eval/png.js';
import { areaM2, planFromRaster, recognizeRaster } from '../src/index.js';

// Настоящие планы лежат локально в datasets/real (в репозиторий не кладём — чужие картинки).
const R01 = resolve(__dirname, '../../../datasets/real/R01-bti-photo.png');

describe.skipIf(!existsSync(R01))('реальный план БТИ (фото, стены в две линии)', () => {
  // Чтение — в beforeAll: тело describe выполняется и у пропущенного набора.
  let raster: ReturnType<typeof recognizeRaster>;
  beforeAll(() => { raster = recognizeRaster(decodePng(readFileSync(R01))); });
  // Подписи, как их читает модель: номер, площадь, тип, центр рамки (0–1000).
  const labels = {
    rooms: [
      { name: '', number: '1', type: 'living' as const, areaM2: 19.4, x: 609, y: 586 },
      { name: '', number: '2', type: 'kitchen' as const, areaM2: 8.7, x: 349, y: 586 },
      { name: '', number: '3', type: 'wc' as const, x: 305, y: 695 },
      { name: '', number: '4', type: 'bathroom' as const, x: 305, y: 812 },
      { name: '', number: '5', type: 'hall' as const, x: 455, y: 757 },
    ],
    dimensions: [],
  };

  it('пять помещений, площади кухни и комнаты — по подписям ±3 %', () => {
    const plan = planFromRaster(raster, labels);
    expect(plan.scaleSource).toBe('areas');
    expect(plan.rooms.map((r) => r.type).sort()).toEqual(['bathroom', 'hall', 'kitchen', 'living', 'wc']);
    const area = (t: string) => areaM2(plan.rooms.find((r) => r.type === t)!.polygon);
    expect(Math.abs(area('kitchen') / 8.7 - 1)).toBeLessThan(0.03);
    expect(Math.abs(area('living') / 19.4 - 1)).toBeLessThan(0.03);
  });

  it('двери по засечкам и вход', () => {
    const plan = planFromRaster(raster, labels);
    expect(plan.doors.filter((d) => d.entrance)).toHaveLength(1);
    expect(plan.doors.filter((d) => !d.entrance).length).toBeGreaterThanOrEqual(2);
  });
});
