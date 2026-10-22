// Оценка распознавания планировок на размеченном датасете.
//
//   npm run eval -w @el-prot/engine                 — только геометрия (свой CV)
//   npm run eval -w @el-prot/engine -- --vlm        — плюс подписи от модели в LM Studio
//   ... -- --dir datasets/synth --only bti --json   — другой набор, фильтр, отчёт в JSON
//
// Помещения сравниваются по IoU контуров в пикселях картинки, проёмы — по расстоянию между центрами.

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseVlmJson, parseVlmTexts, planFromRaster, pointInPolygon, recognizeRaster, VLM_OCR_PROMPT, VLM_PROMPT, VLM_TEXTS_PROMPT,
  type Pt, type RasterResult, type RoomType, type VlmLabels,
} from '../src/index.js';
import { decodePng, encodePng } from './png.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

interface GtRoom { id: string; name: string; type: RoomType; area_m2: number; polygon: [number, number][] }
interface Gt {
  image: string; style: string; width: number; height: number; wall_ext_mm: number;
  px_per_mm: number; origin_px: [number, number];
  rooms: GtRoom[];
  doors: { at: [number, number]; width_mm: number; kind: 'door' | 'entrance'; rooms: string[] }[];
  windows: { at: [number, number]; width_mm: number; room: string }[];
}

export interface ItemScore {
  id: string; style: string;
  rooms: { gt: number; found: number; matched: number; meanIoU: number };
  openings: Record<'door' | 'window' | 'entrance', { gt: number; found: number; matched: number }>;
  vlm?: { scaleErr: number; scaleSource: string; types: number; typesOk: number; names: number; seconds: number; error?: string };
  ms: number;
}

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };

function iou(a: Pt[], b: Pt[]): number {
  const xs = [...a, ...b].map((p) => p.x);
  const ys = [...a, ...b].map((p) => p.y);
  const x0 = Math.min(...xs); const x1 = Math.max(...xs);
  const y0 = Math.min(...ys); const y1 = Math.max(...ys);
  const step = Math.max(1, Math.min(x1 - x0, y1 - y0) / 80);
  let inter = 0;
  let uni = 0;
  for (let y = y0 + step / 2; y < y1; y += step) {
    for (let x = x0 + step / 2; x < x1; x += step) {
      const ia = pointInPolygon({ x, y }, a);
      const ib = pointInPolygon({ x, y }, b);
      if (ia && ib) inter++;
      if (ia || ib) uni++;
    }
  }
  return uni ? inter / uni : 0;
}

/** Жадное сопоставление по убыванию оценки; возвращает пары индексов. */
function greedy(n: number, m: number, score: (i: number, j: number) => number, min: number): [number, number, number][] {
  const all: [number, number, number][] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { const s = score(i, j); if (s >= min) all.push([i, j, s]); }
  all.sort((a, b) => b[2] - a[2]);
  const ui = new Set<number>();
  const uj = new Set<number>();
  const res: [number, number, number][] = [];
  for (const [i, j, s] of all) {
    if (ui.has(i) || uj.has(j)) continue;
    ui.add(i); uj.add(j); res.push([i, j, s]);
  }
  return res;
}

async function askVlm(png: Uint8Array): Promise<VlmLabels> {
  const url = process.env.LMSTUDIO_URL ?? 'http://127.0.0.1:1234';
  const models = (await (await fetch(`${url}/v1/models`)).json()) as { data: { id: string }[] };
  const model = models.data.map((m) => m.id).find((id) => /vl|vision/i.test(id));
  if (!model) throw new Error('в LM Studio нет модели зрения');
  const ask = async (prompt: string) => {
    const res = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, temperature: 0, max_tokens: 4000,
        messages: [{ role: 'user', content: [
          { type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(png).toString('base64')}` } },
          { type: 'text', text: prompt },
        ] }],
      }),
    });
    if (!res.ok) throw new Error(`LM Studio: ${res.status}`);
    return ((await res.json()) as { choices: { message: { content: string } }[] }).choices[0]!.message.content;
  };
  // Как в редакторе: помещения с типами + все надписи + подписи внутри помещений.
  const [rich, all, inRooms] = await Promise.all([ask(VLM_PROMPT), ask(VLM_TEXTS_PROMPT), ask(VLM_OCR_PROMPT)]);
  let labels: VlmLabels = { rooms: [], dimensions: [] };
  try { labels = parseVlmJson(rich); } catch { /* пусто */ }
  return { ...labels, texts: [...parseVlmTexts(all), ...parseVlmTexts(inRooms)] };
}

const WET: RoomType[] = ['bathroom', 'wc'];
const sameType = (a: RoomType, b: RoomType) => a === b || (WET.includes(a) && WET.includes(b)) || (['bedroom', 'kids', 'office'].includes(a) && ['bedroom', 'kids', 'office'].includes(b));

export async function scoreItem(dir: string, gt: Gt, id: string, useVlm: boolean): Promise<ItemScore> {
  const png = readFileSync(join(dir, gt.image));
  const img = decodePng(png);
  const t0 = performance.now();
  const r: RasterResult = recognizeRaster(img);
  const ms = performance.now() - t0;
  if (flag('dump')) dump(img, r, gt, id);
  const S = gt.px_per_mm;
  const [ox, oy] = gt.origin_px;
  const toPx = ([x, y]: [number, number]): Pt => ({ x: ox + x * S, y: oy + y * S });
  const gtRooms = gt.rooms.map((rm) => rm.polygon.map(toPx));
  const pairs = greedy(gtRooms.length, r.rooms.length, (i, j) => iou(gtRooms[i]!, r.rooms[j]!.polygon), 0.5);
  const score: ItemScore = {
    id, style: gt.style, ms: Math.round(ms),
    rooms: { gt: gtRooms.length, found: r.rooms.length, matched: pairs.length, meanIoU: pairs.length ? pairs.reduce((s, p) => s + p[2], 0) / pairs.length : 0 },
    openings: { door: { gt: 0, found: 0, matched: 0 }, window: { gt: 0, found: 0, matched: 0 }, entrance: { gt: 0, found: 0, matched: 0 } },
  };
  // Проёмы: в пределах полутора толщин наружной стены (не меньше 400 мм).
  const tol = Math.max(gt.wall_ext_mm * 1.5, 400) * S;
  const gtOpen = [
    ...gt.doors.map((d) => ({ kind: d.kind, at: toPx(d.at) })),
    ...gt.windows.map((w) => ({ kind: 'window' as const, at: toPx(w.at) })),
  ];
  for (const kind of ['door', 'window', 'entrance'] as const) {
    const g = gtOpen.filter((o) => o.kind === kind);
    const f = r.openings.filter((o) => o.kind === kind);
    const m = greedy(g.length, f.length, (i, j) => { const d = Math.hypot(g[i]!.at.x - f[j]!.at.x, g[i]!.at.y - f[j]!.at.y); return d <= tol ? tol - d : -1; }, 0);
    score.openings[kind] = { gt: g.length, found: f.length, matched: m.length };
  }
  if (useVlm) {
    const t1 = performance.now();
    try {
      const labels = await askVlm(png);
      const plan = planFromRaster(r, labels);
      let typesOk = 0;
      let names = 0;
      for (const [i, j] of pairs) {
        const want = gt.rooms[i]!;
        const got = plan.rooms[j]!;
        if (sameType(want.type, got.type)) typesOk++;
        if (got.name.toLowerCase() === want.name.toLowerCase()) names++;
      }
      score.vlm = { scaleErr: Math.abs(plan.mmPerPx * S - 1), scaleSource: plan.scaleSource, types: pairs.length, typesOk, names, seconds: (performance.now() - t1) / 1000 };
    } catch (e) {
      score.vlm = { scaleErr: 1, scaleSource: 'error', types: pairs.length, typesOk: 0, names: 0, seconds: (performance.now() - t1) / 1000, error: String(e) };
    }
  }
  return score;
}

/** Отладочная картинка: стены — красным, перемычки окон — жёлтым, улица — голубым, помещения — зелёным, правильные — синим, проёмы — точками. */
function dump(img: { width: number; height: number; data: Uint8Array }, r: RasterResult, gt: Gt, id: string) {
  const { width: W, height: H } = img;
  const out = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const g = (img.data[i * 4]! + img.data[i * 4 + 1]! + img.data[i * 4 + 2]!) / 3;
    const v = 150 + g * 0.4;
    const [cr, cg, cb] = r.walls[i] ? [230, v * 0.5, v * 0.5] : r.envelope[i] ? [240, 200, 0] : r.outside[i] ? [v * 0.85, v * 0.9, 255] : [v, v, v];
    out[i * 4] = cr; out[i * 4 + 1] = cg; out[i * 4 + 2] = cb; out[i * 4 + 3] = 255;
  }
  const put = (x: number, y: number, c: number[]) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= W || y >= H) return; out.set([c[0]!, c[1]!, c[2]!, 255], (y * W + x) * 4); };
  const line = (a: Pt, b: Pt, c: number[]) => { const n = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y), 1); for (let i = 0; i <= n; i++) put(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n, c); };
  const poly = (p: Pt[], c: number[], off = 0) => p.forEach((a, i) => line({ x: a.x + off, y: a.y + off }, { x: p[(i + 1) % p.length]!.x + off, y: p[(i + 1) % p.length]!.y + off }, c));
  const S = gt.px_per_mm;
  for (const rm of gt.rooms) poly(rm.polygon.map(([x, y]) => ({ x: gt.origin_px[0] + x * S, y: gt.origin_px[1] + y * S })), [40, 80, 230], 1);
  for (const rm of r.rooms) { poly(rm.polygon, [0, 160, 0]); poly(rm.polygon, [0, 160, 0], -1); }
  const col = { door: [255, 140, 0], window: [0, 190, 220], entrance: [220, 0, 200] };
  for (const o of r.openings) for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) put(o.at.x + dx, o.at.y + dy, col[o.kind]);
  const dir = resolve(ROOT, 'datasets/reports/debug');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.png`), encodePng({ width: W, height: H, data: out }));
  console.log(`  ${id}: стены ${r.thinWallPx}…${r.wallThicknessPx} пикс, правильно ${Math.round(gt.wall_ext_mm * S)} / ~${Math.round(100 * S)}`);
}

export function loadDataset(dir: string, only?: string): { id: string; gt: Gt }[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f !== 'index.json' && !f.startsWith('report'))
    .sort()
    .map((f) => ({ id: f.replace(/\.json$/, ''), gt: JSON.parse(readFileSync(join(dir, f), 'utf8')) as Gt }))
    .filter((x) => !only || x.gt.style === only || x.id.includes(only));
}

interface Agg { n: number; roomR: number; roomP: number; iou: number; door: number; doorP: number; win: number; winP: number; ent: number; scale?: number; scaleOk?: number; types?: number }

export function aggregate(items: ItemScore[]): Agg {
  const sum = (f: (s: ItemScore) => [number, number]) => { let a = 0; let b = 0; for (const s of items) { const [x, y] = f(s); a += x; b += y; } return b ? a / b : 1; };
  const agg: Agg = {
    n: items.length,
    roomR: sum((s) => [s.rooms.matched, s.rooms.gt]),
    roomP: sum((s) => [s.rooms.matched, s.rooms.found]),
    iou: sum((s) => [s.rooms.meanIoU * s.rooms.matched, s.rooms.matched]),
    door: sum((s) => [s.openings.door.matched, s.openings.door.gt]),
    doorP: sum((s) => [s.openings.door.matched, s.openings.door.found]),
    win: sum((s) => [s.openings.window.matched, s.openings.window.gt]),
    winP: sum((s) => [s.openings.window.matched, s.openings.window.found]),
    ent: sum((s) => [s.openings.entrance.matched, s.openings.entrance.gt]),
  };
  const v = items.filter((s) => s.vlm);
  if (v.length) {
    agg.scaleOk = v.filter((s) => s.vlm!.scaleErr < 0.03).length / v.length;
    agg.types = sum((s) => [s.vlm?.typesOk ?? 0, s.vlm?.types ?? 0]);
  }
  return agg;
}

const pct = (v: number | undefined) => (v === undefined ? '   —' : `${Math.round(v * 100)}%`.padStart(4));

async function main() {
  const dir = resolve(ROOT, opt('dir') ?? 'datasets/synth');
  const useVlm = flag('vlm');
  const items = loadDataset(dir, opt('only'));
  const scores: ItemScore[] = [];
  for (const { id, gt } of items) {
    const s = await scoreItem(dir, gt, id, useVlm);
    scores.push(s);
    const o = s.openings;
    process.stdout.write(
      `${id.padEnd(16)} помещ ${s.rooms.matched}/${s.rooms.gt} (+${s.rooms.found - s.rooms.matched}) IoU ${s.rooms.meanIoU.toFixed(2)}` +
      ` | двери ${o.door.matched}/${o.door.gt} (+${o.door.found - o.door.matched}) окна ${o.window.matched}/${o.window.gt} (+${o.window.found - o.window.matched}) вход ${o.entrance.matched}/${o.entrance.gt}` +
      (s.vlm ? ` | масштаб ${s.vlm.scaleSource} ${(s.vlm.scaleErr * 100).toFixed(1)}% типы ${s.vlm.typesOk}/${s.vlm.types} ${s.vlm.seconds.toFixed(0)}с${s.vlm.error ? ' ' + s.vlm.error : ''}` : '') +
      ` | ${s.ms} мс\n`,
    );
  }
  const styles = [...new Set(scores.map((s) => s.style))];
  console.log('\nстиль        n  помещ.R  помещ.P  IoU   двери.R двери.P окна.R окна.P вход  масштаб±3% типы');
  for (const st of [...styles, 'ВСЕ']) {
    const a = aggregate(st === 'ВСЕ' ? scores : scores.filter((s) => s.style === st));
    console.log(`${st.padEnd(11)} ${String(a.n).padStart(2)}   ${pct(a.roomR)}     ${pct(a.roomP)}   ${a.iou.toFixed(2)}   ${pct(a.door)}    ${pct(a.doorP)}   ${pct(a.win)}   ${pct(a.winP)}  ${pct(a.ent)}   ${pct(a.scaleOk)}      ${pct(a.types)}`);
  }
  if (flag('json')) {
    const out = resolve(ROOT, 'datasets/reports');
    mkdirSync(out, { recursive: true });
    const file = join(out, `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}${useVlm ? '-vlm' : ''}.json`);
    writeFileSync(file, JSON.stringify({ dir, vlm: useVlm, scores, byStyle: Object.fromEntries([...styles, 'all'].map((st) => [st, aggregate(st === 'all' ? scores : scores.filter((s) => s.style === st))])) }, null, 1));
    console.log(`\nотчёт: ${file}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main();
