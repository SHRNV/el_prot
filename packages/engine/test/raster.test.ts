import { describe, expect, it } from 'vitest';
import { demoFlat, signedArea } from '../src/index.js';
import { recognizeRaster, type RasterImage } from '../src/import/raster.js';

// Растеризуем демо-планировку как план застройщика: толстые стены, проёмы дверей,
// окна тонкими линиями в наружной стене, мебель и «текст» тонкими штрихами.
const MM = 20; // мм на пиксель
const EXT = 250; // наружная стена, мм
const PAD = 40; // поле вокруг, пиксели

export function rasterizeDemo(): RasterImage {
  const W = Math.round((11600 + 2 * EXT) / MM) + 2 * PAD;
  const H = Math.round((6400 + 2 * EXT) / MM) + 2 * PAD;
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  const px = (xMm: number) => Math.round((xMm + EXT) / MM) + PAD;
  const set = (x: number, y: number, v: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v;
  };
  const rect = (x0: number, y0: number, x1: number, y1: number, v: number) => {
    for (let y = px(y0); y < px(y1); y++) for (let x = px(x0); x < px(x1); x++) set(x, y, v);
  };
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    const n = Math.max(Math.abs(px(x1) - px(x0)), Math.abs(px(y1) - px(y0)), 1);
    for (let i = 0; i <= n; i++) set(Math.round(px(x0) + ((px(x1) - px(x0)) * i) / n), Math.round(px(y0) + ((px(y1) - px(y0)) * i) / n), 40);
  };
  rect(-EXT, -EXT, 11600 + EXT, 6400 + EXT, 30);
  for (const r of demoFlat.rooms) {
    const xs = r.polygon.map((p) => p.x);
    const ys = r.polygon.map((p) => p.y);
    rect(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), 255);
  }
  for (const d of demoFlat.doors) {
    const vertical = d.at.x % 100 === 50; // проём в вертикальной стене
    const t = d.entrance ? EXT : 50;
    if (vertical) rect(d.at.x - 50, d.at.y - d.widthMm / 2, d.at.x + 50, d.at.y + d.widthMm / 2, 255);
    else rect(d.at.x - d.widthMm / 2, d.at.y - t, d.at.x + d.widthMm / 2, d.at.y + t, 255);
    // Дуга открывания — тонкая линия.
    line(d.at.x - d.widthMm / 2, d.at.y, d.at.x + d.widthMm / 2, d.at.y - d.widthMm);
  }
  for (const w of demoFlat.windows) {
    rect(w.at.x - w.widthMm / 2, -EXT, w.at.x + w.widthMm / 2, 0, 255);
    for (const y of [-EXT, -EXT / 2, 0]) line(w.at.x - w.widthMm / 2, y, w.at.x + w.widthMm / 2, y);
  }
  // Мебель и подписи.
  line(500, 500, 2500, 500); line(2500, 500, 2500, 1500);
  line(9000, 1000, 10500, 1000); line(9000, 1000, 9000, 3000); line(10500, 1000, 10500, 3000);
  for (let i = 0; i < 6; i++) line(5000 + i * 150, 2000, 5050 + i * 150, 2200);
  return { width: W, height: H, data };
}

describe('распознавание планировки по картинке', () => {
  const img = rasterizeDemo();
  const r = recognizeRaster(img);

  it('толщина стены ≈ наружная стена или перегородка', () => {
    expect(r.wallThicknessPx).toBeGreaterThanOrEqual(4);
    expect(r.wallThicknessPx).toBeLessThanOrEqual(26);
  });

  it('находит все 5 помещений с площадью в пределах 6 %', () => {
    expect(r.rooms).toHaveLength(5);
    const got = r.rooms.map((x) => Math.abs(signedArea(x.polygon)) * MM * MM / 1e6).sort((a, b) => a - b);
    const exp = demoFlat.rooms.map((x) => Math.abs(signedArea(x.polygon)) / 1e6).sort((a, b) => a - b);
    got.forEach((a, i) => expect(Math.abs(a - exp[i]!) / exp[i]!).toBeLessThan(0.06));
  });

  it('контуры прямоугольные (4 вершины), ниши окон срезаны', () => {
    for (const x of r.rooms) expect(x.polygon).toHaveLength(4);
  });

  it('двери между помещениями, окна и вход — по наружной стене', () => {
    const count = (k: string) => r.openings.filter((o) => o.kind === k).length;
    expect(count('door')).toBe(4);
    expect(count('window')).toBe(3);
    expect(count('entrance')).toBe(1);
    // Ширина окна гостиной — 2000 мм.
    const w = r.openings.filter((o) => o.kind === 'window').map((o) => o.widthPx * MM).sort((a, b) => a - b);
    expect(w[2]).toBeGreaterThan(1900);
    expect(w[2]).toBeLessThan(2100);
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
/** Наружные стены толщиной t по прямоугольнику; дыры — участки стены, которые не рисуем. */
function shell(x0: number, y0: number, x1: number, y1: number, t: number): [number, number, number, number][] {
  return [[x0, y0, x1, y0 + t], [x0, y1 - t, x1, y1], [x0, y0, x0 + t, y1], [x1 - t, y0, x1, y1]];
}

describe('геометрия: обособленные куски стен и широкие проходы', () => {
  it('кусок перегородки между окном и дверью — стена, а не мусор', () => {
    // Левая колонка делится короткой перегородкой: слева у неё окно в наружной стене, справа — дверь.
    const walls = shell(20, 20, 1020, 720, 12).filter((r) => !(r[0] === 20 && r[2] === 32));
    walls.push([20, 20, 32, 320], [20, 380, 32, 720]); // левая стена с окном 320…380
    for (const x of [20, 26, 31]) walls.push([x, 320, x + 1, 380]); // рама окна
    walls.push([32, 346, 152, 354]); // перегородка 120 пикс., дверь 152…202
    walls.push([202, 32, 210, 708]); // перегородка во всю высоту
    const r = recognizeRaster(canvas(1040, 740, walls));
    expect(r.rooms).toHaveLength(3);
  });

  it('широкий проход между торцами перегородки делит помещения, но дверью не считается', () => {
    const walls = shell(20, 20, 420, 300, 12);
    walls.push([216, 32, 224, 100], [216, 200, 224, 288]); // перегородка с проходом 100 пикс. (> 5 толщин стены)
    const r = recognizeRaster(canvas(440, 320, walls));
    expect(r.rooms).toHaveLength(2);
    expect(r.openings.filter((o) => o.kind === 'door')).toHaveLength(0);
  });
});

describe('движок работает в браузере', () => {
  it('в исходниках нет обращений к process (Node)', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join, resolve } = await import('node:path');
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
    const bad = walk(resolve(__dirname, '../src')).filter((f) => f.endsWith('.ts') && /\bprocess\./.test(readFileSync(f, 'utf8')));
    expect(bad).toEqual([]);
  });
});
