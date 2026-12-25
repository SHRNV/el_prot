// Разбор одной картинки без разметки: что нашла геометрия и что прочитала модель.
//
//   npx tsx packages/engine/eval/inspect.ts datasets/real/R01-bti-photo.png [--vlm]
//
// Пишет оверлей в datasets/reports/debug/<имя>.png: стены — красным, перемычки дверей — оранжевым, перемычки окон — жёлтым,
// улица — голубым, помещения — зелёным, проёмы — точками (двери оранжевые, окна бирюзовые, вход пурпурный).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseVlmJson, planFromRaster, recognizeRaster, signedArea, VLM_PROMPT, type Pt } from '../src/index.js';
import { decodePng, encodePng } from './png.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const file = process.argv[2];
if (!file) throw new Error('укажите PNG');
const png = readFileSync(file);
const img = decodePng(png);
const t0 = performance.now();
const wallsMode = process.argv.includes('--walls') ? (process.argv[process.argv.indexOf('--walls') + 1] as 'auto' | 'lines' | 'solid') : 'auto';
// --hint карта.png — подсказка модели сегментации (0 пол, 1 стена, 2 окно, 3 дверь), как в agents.ts --hints.
const hintFile = process.argv.includes('--hint') ? process.argv[process.argv.indexOf('--hint') + 1] : undefined;
let hint: { walls: Uint8Array; windows: Uint8Array; doors: Uint8Array } | undefined;
if (hintFile) {
  const h = decodePng(readFileSync(hintFile));
  const n = h.width * h.height;
  hint = { walls: new Uint8Array(n), windows: new Uint8Array(n), doors: new Uint8Array(n) };
  for (let i = 0; i < n; i++) { const v = h.data[i * 4]!; if (v === 1) hint.walls[i] = 1; else if (v === 2) hint.windows[i] = 1; else if (v === 3) hint.doors[i] = 1; }
}
const r = recognizeRaster(img, { walls: wallsMode, hint });
console.log(`${img.width}×${img.height}, ${Math.round(performance.now() - t0)} мс; стены ${r.thinWallPx}…${r.wallThicknessPx} пикс, контур ${r.outlined}, перекос ${r.skewDeg}°`);
r.rooms.forEach((x, i) => console.log(`  помещение ${i}: ${Math.round(Math.abs(signedArea(x.polygon)))} пикс², вершин ${x.polygon.length}, центр ${Math.round(x.center.x)},${Math.round(x.center.y)}`));
for (const o of r.openings) console.log(`  ${o.kind} ${Math.round(o.at.x)},${Math.round(o.at.y)} ширина ${o.widthPx} помещения ${o.rooms.join(',')}`);

const { width: W, height: H } = img;
const out = new Uint8Array(W * H * 4);
for (let i = 0; i < W * H; i++) {
  const v = 150 + ((img.data[i * 4]! + img.data[i * 4 + 1]! + img.data[i * 4 + 2]!) / 3) * 0.4;
  const hb = r.hintBands?.[i];
  const [cr, cg, cb] = hb === 1 ? [140, 0, 200] : hb === 2 ? [0, 120, 255] : r.doorBridges[i] ? [255, 140, 0] : r.walls[i] ? [230, v * 0.5, v * 0.5] : r.envelope[i] ? [240, 200, 0] : r.outside[i] ? [v * 0.85, v * 0.9, 255] : [v, v, v];
  out.set([cr, cg, cb, 255], i * 4);
}
const put = (x: number, y: number, c: number[]) => { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < W && y < H) out.set([c[0]!, c[1]!, c[2]!, 255], (y * W + x) * 4); };
const line = (a: Pt, b: Pt, c: number[]) => { const n = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y), 1); for (let i = 0; i <= n; i++) put(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n, c); };
for (const rm of r.rooms) rm.polygon.forEach((a, i) => { const b = rm.polygon[(i + 1) % rm.polygon.length]!; line(a, b, [0, 160, 0]); line({ x: a.x + 1, y: a.y + 1 }, { x: b.x + 1, y: b.y + 1 }, [0, 160, 0]); });
const col = { door: [255, 140, 0], window: [0, 190, 220], entrance: [220, 0, 200] };
for (const o of r.openings) for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) put(o.at.x + dx, o.at.y + dy, col[o.kind]);
const dir = resolve(ROOT, 'datasets/reports/debug');
mkdirSync(dir, { recursive: true });
const outFile = join(dir, basename(file).replace(/\.\w+$/, '.png'));
writeFileSync(outFile, encodePng({ width: W, height: H, data: out }));
console.log(`оверлей: ${outFile}`);

if (process.argv.includes('--vlm')) {
  const url = process.env.LMSTUDIO_URL ?? 'http://127.0.0.1:1234';
  const res = await fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'qwen/qwen3-vl-8b', temperature: 0, max_tokens: 2000,
      messages: [{ role: 'user', content: [
        { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` } },
        { type: 'text', text: VLM_PROMPT },
      ] }],
    }),
  });
  const text = ((await res.json()) as { choices: { message: { content: string } }[] }).choices[0]!.message.content;
  console.log('--- ответ модели ---\n' + text);
  const labels = parseVlmJson(text);
  const plan = planFromRaster(r, labels);
  console.log(`--- план: масштаб ${plan.mmPerPx.toFixed(2)} мм/пикс (${plan.scaleSource})`);
  for (const rm of plan.rooms) console.log(`  ${rm.id} ${rm.name} (${rm.type}) ${(Math.abs(signedArea(rm.polygon)) / 1e6).toFixed(1)} м²`);
  for (const w of plan.warnings) console.log('  ! ' + w);
}
