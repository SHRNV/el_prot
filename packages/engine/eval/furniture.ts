// Агент «Мебель» на настоящих планах: что находит модель зрения и что остаётся после размещения у стен.
//
//   npx tsx packages/engine/eval/furniture.ts [папка] [--only P05] [--fresh] [--base]
//
// --base — как было до двух запросов: один запрос VLM_FURNITURE_PROMPT без отбраковки (для сравнения).
//
// Две метрики против <папка>/furniture-gt.json (число предметов по типам, без положения):
//   рамки      — ответ агента (askFurniture), как eval/agents.ts --agent furniture;
//   размещение — мебель после furnitureFromBoxes и отбраковки по типам помещений (drawnFurniture):
//                то, что увидит пользователь. Кресла не размещаются — в этой метрике их нет.
// Ответы кешируются в <папка>/vlm-cache/{id}.{furn|furn2}.txt, оверлеи — datasets/reports/debug/{id}-furn.png
// (тонкие цветные — рамки модели, толстые синие — размещённая мебель).

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { askFurniture, drawnFurniture, parseVlmFurniture, VLM_FURNITURE_PROMPT, furnitureCorners, parseVlmJson, parseVlmTexts, planFromRaster, recognizeRaster, wallByRef, type FurnitureType, type VlmLabels } from '../src/index.js';
import { decodePng, encodePng } from './png.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const dir = resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'datasets/real-png');
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : undefined;
const cache = join(dir, 'vlm-cache');
const out = resolve(ROOT, 'datasets/reports/debug');
mkdirSync(cache, { recursive: true });
mkdirSync(out, { recursive: true });
const gtAll: Record<string, Record<string, number>> = existsSync(join(dir, 'furniture-gt.json')) ? JSON.parse(readFileSync(join(dir, 'furniture-gt.json'), 'utf8')) : {};

const cachedAsk = (id: string, png: Buffer) => async (prompt: string, kind: string): Promise<string> => {
  const cached = join(cache, `${id}.${kind}.txt`);
  if (existsSync(cached) && !process.argv.includes('--fresh')) return readFileSync(cached, 'utf8');
  const res = await fetch(`${process.env.LMSTUDIO_URL ?? 'http://127.0.0.1:1234'}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'qwen/qwen3-vl-8b', temperature: 0, max_tokens: 4000,
      messages: [{ role: 'user', content: [
        { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` } },
        { type: 'text', text: prompt },
      ] }],
    }),
  });
  const text = ((await res.json()) as { choices: { message: { content: string } }[] }).choices[0]!.message.content;
  writeFileSync(cached, text);
  return text;
};

const COLORS: Record<string, number[]> = {
  bed: [220, 0, 0], sofa: [0, 120, 255], armchair: [0, 180, 255], wardrobe: [140, 70, 0], kitchen: [0, 160, 0],
  dining_table: [255, 140, 0], desk: [160, 0, 200], tv: [0, 0, 0], bathtub: [0, 200, 200], shower: [0, 120, 120],
  toilet: [255, 0, 200], sink: [120, 200, 0], washing_machine: [100, 100, 255],
};

/** Тип размещённой мебели → имя типа в разметке. */
const GT_NAME: Partial<Record<FurnitureType, string>> = {
  bed: 'bed', sofa: 'sofa', wardrobe: 'wardrobe', kitchen: 'kitchen', 'dining-table': 'dining_table', desk: 'desk', tv: 'tv',
  bath: 'bathtub', shower: 'shower', toilet: 'toilet', 'sink-mirror': 'sink', washer: 'washing_machine',
};

/** Совпадение по числу предметов каждого типа: [верно, в разметке, найдено]; по типам — в per. */
function score(gt: Record<string, number>, counts: Record<string, number>, per: Record<string, number[]>): number[] {
  const r = [0, 0, 0];
  for (const k of new Set([...Object.keys(gt), ...Object.keys(counts)])) {
    const t = [Math.min(gt[k] ?? 0, counts[k] ?? 0), gt[k] ?? 0, counts[k] ?? 0];
    const p = (per[k] ??= [0, 0, 0]);
    t.forEach((v, i) => { r[i]! += v; p[i]! += v; });
  }
  return r;
}

const tot = { raw: [0, 0, 0], placed: [0, 0, 0] };
const perRaw: Record<string, number[]> = {};
const perPlaced: Record<string, number[]> = {};
for (const f of readdirSync(dir).filter((x) => x.endsWith('.png')).sort()) {
  const id = basename(f, '.png');
  if (only && id !== only) continue;
  const png = readFileSync(join(dir, f));
  const t0 = performance.now();
  const ask = cachedAsk(id, png);
  const items = process.argv.includes('--base') ? parseVlmFurniture(await ask(VLM_FURNITURE_PROMPT, 'furn')) : await askFurniture(ask);
  const counts: Record<string, number> = {};
  for (const it of items) counts[it.label] = (counts[it.label] ?? 0) + 1;
  console.log(`${id} ${String(items.length).padStart(3)} предм. (${Math.round((performance.now() - t0) / 1000)} с): ${Object.entries(counts).map(([k, v]) => `${k}×${v}`).join(', ')}`);
  const img = decodePng(png);
  const { width: W, height: H } = img;
  const px = new Uint8Array(img.data);
  const put = (x: number, y: number, c: number[]) => { if (x >= 0 && y >= 0 && x < W && y < H) px.set([c[0]!, c[1]!, c[2]!, 255], (y * W + x) * 4); };
  for (const it of items) {
    const c = COLORS[it.label] ?? [128, 128, 128];
    const x1 = Math.round((it.x1 / 1000) * W), x2 = Math.round((it.x2 / 1000) * W), y1 = Math.round((it.y1 / 1000) * H), y2 = Math.round((it.y2 / 1000) * H);
    for (let t = 0; t < 3; t++) {
      for (let x = x1; x <= x2; x++) { put(x, y1 + t, c); put(x, y2 - t, c); }
      for (let y = y1; y <= y2; y++) { put(x1 + t, y, c); put(x2 - t, y, c); }
    }
  }
  // Размещение: геометрия и подписи (из кеша агента «Площади», если есть) → рамки к стенам.
  const r = recognizeRaster(img);
  const read = (k: string) => (existsSync(join(cache, `${id}.${k}.txt`)) ? readFileSync(join(cache, `${id}.${k}.txt`), 'utf8') : '');
  let labels: VlmLabels | null = null;
  if (read('ocr')) {
    try { labels = parseVlmJson(read('rooms')); } catch { labels = { rooms: [], dimensions: [] }; }
    labels = { ...labels, texts: [...parseVlmTexts(read('ocr')), ...parseVlmTexts(read('ocr2'))] };
  }
  const plan = planFromRaster(r, labels);
  const s = plan.mmPerPx;
  const d = drawnFurniture(plan.rooms, items, { x0: 0, y0: 0, widthMm: r.width * s, heightMm: r.height * s }, plan.guessed ?? []);
  const name = (rid: string) => d.rooms.find((x) => x.id === rid)?.name ?? rid;
  console.log(`     → мебель ${d.furniture.length} (отброшено ${d.dropped}), нарисована: ${d.drawn ? 'да' : 'нет'} | ${d.furniture.map((x) => `${x.type}@${name(x.room)}:${x.wall} ${x.widthMm}×${x.depthMm}${x.offsetMm ? `+${x.offsetMm}` : ''}`).join(', ')}`);
  const gt = gtAll[id];
  if (gt) {
    const a = score(gt, counts, perRaw);
    const placed: Record<string, number> = {};
    for (const x of d.furniture) { const k = GT_NAME[x.type]; if (k) placed[k] = (placed[k] ?? 0) + 1; }
    const b = score(Object.fromEntries(Object.entries(gt).filter(([k]) => k !== 'armchair')), placed, perPlaced);
    a.forEach((v, i) => { tot.raw[i]! += v; tot.placed[i]! += b[i]!; });
    console.log(`     рамки ${a[0]}/${a[1]} (найдено ${a[2]}), размещено ${b[0]}/${b[1]} (найдено ${b[2]})`);
  }
  for (const x of d.furniture) {
    const room = plan.rooms.find((y) => y.id === x.room)!;
    const q = furnitureCorners(wallByRef(room, x.wall), x).map((p) => ({ x: p.x / s, y: p.y / s }));
    q.forEach((a, i) => {
      const b = q[(i + 1) % 4]!;
      const n = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y), 1);
      for (let k = 0; k <= n; k++) for (let t = -1; t <= 1; t++) put(Math.round(a.x + ((b.x - a.x) * k) / n) + t, Math.round(a.y + ((b.y - a.y) * k) / n) + t, [0, 0, 255]);
    });
  }
  writeFileSync(join(out, `${id}-furn.png`), encodePng({ width: W, height: H, data: px }));
}
if (tot.raw[1]) {
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '—');
  const line = (t: number[]) => `верно ${t[0]}/${t[1]} (полнота ${pct(t[0]!, t[1]!)}, точность ${pct(t[0]!, t[2]!)})`;
  console.log('\nПо типам (рамки | размещение): верно/в разметке/найдено');
  for (const k of Object.keys(perRaw)) console.log(`  ${k.padEnd(16)} ${perRaw[k]!.join('/').padEnd(10)} | ${perPlaced[k]?.join('/') ?? '—'}`);
  console.log(`ИТОГО рамки:      ${line(tot.raw)}`);
  console.log(`ИТОГО размещение: ${line(tot.placed)}`);
}
