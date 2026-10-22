// Агент «Проёмы» на настоящих планах: двери, проходы, окна, балконные двери, входы против разметки.
//
//   npx tsx packages/engine/eval/openings.ts [папка] [--only P05] [--fresh] [--verbose]
//
// Три строки на план и итог по всем (разметка — <папка>/openings-gt.json, рамки проёмов в пикселях):
//   до      — проёмы плана после сборки одной геометрии (planFromRaster): то, что видел пользователь раньше;
//   рамки   — сырой ответ модели (openingsAgent), рамка засчитана, если задевает проём разметки;
//   после   — план после сверки (reconcileOpenings): то, что увидит пользователь теперь.
// Сопоставление по положению: центр проёма плана не дальше tol от рамки разметки (tol ≈ 1,5 % картинки).
// «Верно» — совпало место и тип; «место» — совпало место при любом типе; «наружные» — вход и балконная
// дверь считаются одним типом (на домах выход на террасу — то вход, то балконная дверь).
// Ответы модели кешируются в <папка>/vlm-cache/{id}.ent.txt, оверлеи — datasets/reports/debug/{id}-open.png:
// тонкие зелёные — разметка, тонкие цветные — рамки модели, толстые — проёмы плана после сверки,
// серые квадраты — проёмы одной геометрии.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openingRooms, parseVlmJson, parseVlmTexts, planFromRaster, recognizeRaster, type Plan, type RecognizedPlan, type VlmLabels } from '../src/index.js';
import { openingsAgent, parseVlmOpenings, reconcileOpenings, type OpeningLabel } from '../src/import/openings.js';
import { decodePng, encodePng } from './png.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const dir = resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'datasets/real-png');
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : undefined;
const verbose = process.argv.includes('--verbose');
// --kind open,ent — ответы модели из кеша вместо openingsAgent (сравнить запросы; см. docs/agents/openings.md).
const kinds = process.argv.includes('--kind') ? process.argv[process.argv.indexOf('--kind') + 1]!.split(',') : null;
const cache = join(dir, 'vlm-cache');
const out = resolve(ROOT, 'datasets/reports/debug');
mkdirSync(cache, { recursive: true });
mkdirSync(out, { recursive: true });

type GtItem = [OpeningLabel, number, number, number, number];
const gtAll: Record<string, { items: GtItem[] }> = existsSync(join(dir, 'openings-gt.json')) ? JSON.parse(readFileSync(join(dir, 'openings-gt.json'), 'utf8')) : {};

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

const TYPES: OpeningLabel[] = ['door', 'opening', 'window', 'balcony_door', 'entrance'];
const outer = (t: OpeningLabel) => (t === 'balcony_door' ? 'entrance' : t);

/** Проём для сравнения: тип, центр и ширина в пикселях. */
interface Found { t: OpeningLabel; x: number; y: number; w: number; box?: [number, number, number, number] }

/** Проёмы плана → пиксели; тип — как в окне проверки (openingKind): у балконной двери с одной стороны нет помещения. */
function planOpenings(plan: RecognizedPlan): Found[] {
  const s = plan.mmPerPx;
  const p = plan as unknown as Plan;
  const res: Found[] = plan.windows.map((w) => ({ t: 'window' as const, x: w.at.x / s, y: w.at.y / s, w: w.widthMm / s }));
  for (const d of plan.doors) {
    let t: OpeningLabel = 'door';
    if (d.entrance) t = 'entrance';
    else if (d.portal) t = 'opening';
    else {
      const rooms = openingRooms(p, d.at);
      if (rooms.length < 2 || rooms.some((r) => r.type === 'balcony')) t = 'balcony_door';
    }
    res.push({ t, x: d.at.x / s, y: d.at.y / s, w: d.widthMm / s });
  }
  return res;
}

const boxDist = (g: GtItem, x: number, y: number) => Math.hypot(Math.max(g[1] - x, 0, x - g[3]), Math.max(g[2] - y, 0, y - g[4]));
const boxGap = (g: GtItem, b: [number, number, number, number]) => Math.hypot(Math.max(g[1] - b[2], 0, b[0] - g[3]), Math.max(g[2] - b[3], 0, b[1] - g[4]));

interface Score { gt: number; found: number; place: number; strict: number; grouped: number; perType: Record<string, number[]>; widthErr: number[]; misses: string[] }

/** Жадное сопоставление по расстоянию; при равенстве — сначала тот же тип. */
function score(gt: GtItem[], found: Found[], tol: number): Score {
  const pairs: [number, number, number][] = [];
  gt.forEach((g, i) => found.forEach((f, j) => {
    const d = f.box ? boxGap(g, f.box) : boxDist(g, f.x, f.y);
    if (d <= tol) pairs.push([i, j, d + (f.t === g[0] ? 0 : 0.5)]);
  }));
  pairs.sort((a, b) => a[2] - b[2]);
  const gi = new Map<number, number>();
  const fj = new Set<number>();
  for (const [i, j] of pairs) { if (gi.has(i) || fj.has(j)) continue; gi.set(i, j); fj.add(j); }
  const s: Score = { gt: gt.length, found: found.length, place: gi.size, strict: 0, grouped: 0, perType: {}, widthErr: [], misses: [] };
  for (const t of TYPES) s.perType[t] = [0, 0, 0];
  const inc = (t: OpeningLabel, k: number) => { const v = s.perType[t]!; v[k] = v[k]! + 1; };
  gt.forEach((g) => inc(g[0], 1));
  found.forEach((f) => inc(f.t, 2));
  gt.forEach((g, i) => {
    const j = gi.get(i);
    if (j === undefined) { s.misses.push(`нет ${g[0]}@${Math.round((g[1] + g[3]) / 2)},${Math.round((g[2] + g[4]) / 2)}`); return; }
    const f = found[j]!;
    if (f.t === g[0]) { s.strict++; inc(g[0], 0); } else s.misses.push(`${g[0]}→${f.t}@${Math.round(f.x)},${Math.round(f.y)}`);
    if (outer(f.t) === outer(g[0])) s.grouped++;
    const along = Math.max(g[3] - g[1], g[4] - g[2]);
    if (g[0] !== 'window' && f.w > 0) s.widthErr.push(f.w / along - 1);
  });
  found.forEach((f, j) => { if (!fj.has(j)) s.misses.push(`лишн ${f.t}@${Math.round(f.x)},${Math.round(f.y)}`); });
  return s;
}

const total = { before: [] as Score[], raw: [] as Score[], after: [] as Score[] };
const COLORS: Record<OpeningLabel, number[]> = { door: [220, 0, 0], opening: [255, 150, 0], window: [0, 90, 255], balcony_door: [170, 0, 220], entrance: [0, 150, 0] };

for (const f of readdirSync(dir).filter((x) => /^P\d+\.png$/.test(x)).sort()) {
  const id = basename(f, '.png');
  if (only && id !== only) continue;
  const png = readFileSync(join(dir, f));
  const img = decodePng(png);
  const { width: W, height: H } = img;
  const tol = Math.max(10, 0.015 * Math.max(W, H));
  const ask = cachedAsk(id, png);
  const items = kinds ? kinds.flatMap((k) => parseVlmOpenings(existsSync(join(cache, `${id}.${k}.txt`)) ? readFileSync(join(cache, `${id}.${k}.txt`), 'utf8') : '')) : await openingsAgent(ask);
  const r = recognizeRaster(img);
  const read = (k: string) => (existsSync(join(cache, `${id}.${k}.txt`)) ? readFileSync(join(cache, `${id}.${k}.txt`), 'utf8') : '');
  let labels: VlmLabels | null = null;
  if (read('ocr')) {
    try { labels = parseVlmJson(read('rooms')); } catch { labels = { rooms: [], dimensions: [] }; }
    labels = { ...labels, texts: [...parseVlmTexts(read('ocr')), ...parseVlmTexts(read('ocr2'))] };
  }
  const plan = planFromRaster(r, labels);
  const s = plan.mmPerPx;
  const after = reconcileOpenings(plan, items, { x0: 0, y0: 0, widthMm: W * s, heightMm: H * s });
  const before = planOpenings(plan);
  const fin = planOpenings(after);
  const raw: Found[] = items.map((it) => {
    const box: [number, number, number, number] = [(it.x1 / 1000) * W, (it.y1 / 1000) * H, (it.x2 / 1000) * W, (it.y2 / 1000) * H];
    return { t: it.label, x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2, w: 0, box };
  });
  const gt = gtAll[id]?.items;
  const cnt = (xs: { t: OpeningLabel }[]) => TYPES.map((t) => xs.filter((x) => x.t === t).length).join('/');
  console.log(`${id} (д/п/о/б/в)  разметка ${gt ? cnt(gt.map((g) => ({ t: g[0] }))) : '—'}  до ${cnt(before)}  рамки ${cnt(raw)}  после ${cnt(fin)}${r.skewDeg ? `  перекос ${r.skewDeg.toFixed(1)}°` : ''}`);
  if (gt) {
    const sc = { before: score(gt, before, tol), raw: score(gt, raw, tol), after: score(gt, fin, tol) };
    for (const k of ['before', 'raw', 'after'] as const) {
      total[k].push(sc[k]);
      const x = sc[k];
      console.log(`   ${{ before: 'до   ', raw: 'рамки', after: 'после' }[k]} верно ${x.strict}/${x.gt}, место ${x.place}, наружные ${x.grouped}, найдено ${x.found}, лишних ${x.found - x.place}${verbose && k !== 'raw' ? ` | ${x.misses.join(', ')}` : ''}`);
    }
  }
  // Оверлей.
  const px = new Uint8Array(img.data);
  const put = (x: number, y: number, c: number[]) => { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < W && y < H) px.set([c[0]!, c[1]!, c[2]!, 255], (y * W + x) * 4); };
  const rect = (x1: number, y1: number, x2: number, y2: number, c: number[], t = 1) => {
    for (let k = 0; k < t; k++) {
      for (let x = x1; x <= x2; x++) { put(x, y1 + k, c); put(x, y2 - k, c); }
      for (let y = y1; y <= y2; y++) { put(x1 + k, y, c); put(x2 - k, y, c); }
    }
  };
  for (const g of gt ?? []) rect(g[1] - 2, g[2] - 2, g[3] + 2, g[4] + 2, [0, 200, 0]);
  for (const b of raw) rect(b.box![0], b.box![1], b.box![2], b.box![3], COLORS[b.t].map((v) => Math.round(v * 0.6 + 100)));
  for (const o of before) rect(o.x - 4, o.y - 4, o.x + 4, o.y + 4, [120, 120, 120], 2);
  for (const o of fin) {
    const half = Math.max(o.w / 2, 4);
    rect(o.x - half, o.y - 3, o.x + half, o.y + 3, COLORS[o.t], 2);
    rect(o.x - 3, o.y - half, o.x + 3, o.y + half, COLORS[o.t], 2);
  }
  writeFileSync(join(out, `${id}-open.png`), encodePng({ width: W, height: H, data: px }));
}

if (total.before.length) {
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '—');
  const sum = (xs: Score[], k: 'gt' | 'found' | 'place' | 'strict' | 'grouped') => xs.reduce((s, x) => s + x[k], 0);
  console.log('\nИТОГО (верно = место и тип; полнота = верно/разметка, точность = верно/найдено)');
  for (const k of ['before', 'raw', 'after'] as const) {
    const xs = total[k];
    const [g, fd, pl, st, gr] = [sum(xs, 'gt'), sum(xs, 'found'), sum(xs, 'place'), sum(xs, 'strict'), sum(xs, 'grouped')];
    const we = xs.flatMap((x) => x.widthErr).map(Math.abs).sort((a, b) => a - b);
    console.log(`  ${{ before: 'до   ', raw: 'рамки', after: 'после' }[k]}  верно ${st}/${g} (полнота ${pct(st, g)}, точность ${pct(st, fd)}), место ${pl} (${pct(pl, g)}), наружные вместе ${gr}, найдено ${fd}, лишних ${fd - pl}${we.length && k !== 'raw' ? `, ошибка ширины дверей (медиана) ${Math.round(100 * we[we.length >> 1]!)}%` : ''}`);
    const per = TYPES.map((t) => { const v = xs.reduce((a, x) => a.map((n, i) => n + x.perType[t]![i]!), [0, 0, 0]); return `${t} ${v[0]}/${v[1]} (найд. ${v[2]})`; });
    console.log(`         ${per.join(', ')}`);
  }
}
