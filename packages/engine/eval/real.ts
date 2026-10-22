// Прогон распознавания на папке настоящих планов (PNG) с упрощённой разметкой.
//
//   npx tsx packages/engine/eval/real.ts <папка> [--vlm] [--only P05]
//
// Разметка — <папка>/gt.json: { "P01": { "areas": [15.3, 15.4, ...] }, ... } — подписанные на плане
// площади помещений (без террас и крылец, если на плане они не замкнуты стенами — тогда "optional").
// Сравниваем по площадям: найденное помещение засчитывается, если его площадь (после масштаба)
// отличается от ещё не занятой подписанной не больше чем на 10 %.

import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseVlmJson, parseVlmTexts, planFromRaster, recognizeRaster, signedArea, VLM_OCR_PROMPT, VLM_PROMPT, VLM_TEXTS_PROMPT, type VlmLabels } from '../src/index.js';
import { decodePng } from './png.js';

interface Gt { areas: number[]; optional?: number[] }

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const dir = resolve(process.argv[2] ?? 'datasets/real-png');
const useVlm = process.argv.includes('--vlm');
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : undefined;
const gtAll: Record<string, Gt> = existsSync(join(dir, 'gt.json')) ? JSON.parse(readFileSync(join(dir, 'gt.json'), 'utf8')) : {};
const cache = join(dir, 'vlm-cache');
mkdirSync(cache, { recursive: true });

async function ask(id: string, kind: string, prompt: string, png: Buffer): Promise<string> {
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
}

async function askVlm(id: string, png: Buffer): Promise<VlmLabels | null> {
  const [rich, all, inRooms] = await Promise.all([ask(id, 'rooms', VLM_PROMPT, png), ask(id, 'ocr', VLM_TEXTS_PROMPT, png), ask(id, 'ocr2', VLM_OCR_PROMPT, png)]);
  let labels: VlmLabels = { rooms: [], dimensions: [] };
  try { labels = parseVlmJson(rich); } catch { /* пустой ответ */ }
  return { ...labels, texts: [...parseVlmTexts(all), ...parseVlmTexts(inRooms)] };
}

const rows: string[] = [];
let totGt = 0;
let totMatched = 0;
let totFound = 0;
for (const f of readdirSync(dir).filter((x) => x.endsWith('.png')).sort()) {
  const id = basename(f, '.png');
  if (only && id !== only) continue;
  const png = readFileSync(join(dir, f));
  const wallsMode = process.argv.includes('--walls') ? (process.argv[process.argv.indexOf('--walls') + 1] as 'auto' | 'lines' | 'solid') : 'auto';
  const r = recognizeRaster(decodePng(png), { walls: wallsMode });
  const labels = useVlm ? await askVlm(id, png) : null;
  const plan = planFromRaster(r, labels);
  const areas = plan.rooms.map((x) => Math.abs(signedArea(x.polygon)) / 1e6);
  const gt = gtAll[id];
  let line = `${id.padEnd(4)} ${String(plan.rooms.length).padStart(2)} пом., масштаб ${plan.scaleSource.padEnd(10)} ${r.outlined ? 'контур' : 'заливка'}`;
  if (gt) {
    // Жадное сопоставление по относительной ошибке площади.
    const pool = [...gt.areas.map((a) => ({ a, opt: false })), ...(gt.optional ?? []).map((a) => ({ a, opt: true }))];
    const used = new Set<number>();
    const pairs: [number, number, number][] = [];
    areas.forEach((a, i) => pool.forEach((g, j) => { const e = Math.abs(a / g.a - 1); if (e <= 0.1) pairs.push([i, j, e]); }));
    pairs.sort((x, y) => x[2] - y[2]);
    const usedI = new Set<number>();
    for (const [i, j] of pairs) { if (usedI.has(i) || used.has(j)) continue; usedI.add(i); used.add(j); }
    const matchedReq = [...used].filter((j) => !pool[j]!.opt).length;
    const extra = areas.length - usedI.size;
    totGt += gt.areas.length;
    totMatched += matchedReq;
    totFound += areas.length;
    line += ` | помещения ${matchedReq}/${gt.areas.length}, лишних ${extra}`;
    if (process.argv.includes('--miss')) {
      const missed = pool.filter((g, j) => !g.opt && !used.has(j)).map((g) => g.a);
      const extraA = areas.filter((_, i) => !usedI.has(i)).map((a) => a.toFixed(1));
      line += ` | не найдены: ${missed.join(', ') || '—'} | лишние: ${extraA.join(', ') || '—'}`;
      console.log(line);
      continue;
    }
  }
  line += ` | ${plan.rooms.map((x, i) => `${x.name || x.type} ${areas[i]!.toFixed(1)}`).join(', ')}`;
  rows.push(line);
  console.log(line);
}
if (totGt) console.log(`\nИТОГО: найдено верно ${totMatched}/${totGt} (${Math.round((100 * totMatched) / totGt)}%), всего найдено ${totFound}`);
const out = resolve(ROOT, 'datasets/reports');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, `real-${useVlm ? 'vlm-' : ''}${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.txt`), rows.join('\n'));
