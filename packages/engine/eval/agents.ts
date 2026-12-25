// Метрики по агентам распознавания на настоящих планах (datasets/real-png, разметка gt.json).
//
//   npx tsx packages/engine/eval/agents.ts [--agent areas|furniture|geometry|assembly] [--only P05] [--fresh] [--dir папка]
//
// Каждый агент меряется отдельно, чтобы улучшать его, не оглядываясь на остальных:
//   areas     — прочитанные моделью площади против подписанных на плане (gt.areas + optional);
//   geometry  — помещения своего CV при идеальном масштабе (подобран по разметке), без подписей;
//   furniture — найденная мебель против furniture-gt.json (число предметов по типам; нет разметки — только счёт);
//   assembly  — весь конвейер: помещения, совпавшие с подписями при найденном масштабе (как real.ts).
// Ответы модели кешируются в <папка>/vlm-cache/{id}.{rooms|ocr|ocr2|furn}.txt — общий кеш с real.ts.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { classifyText, recognizePlan, signedArea, type AskVlm } from '../src/index.js';
import { decodePng } from './png.js';

interface Gt { areas: number[]; optional?: number[] }
type FurnGt = Record<string, number>;

const arg = (k: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
const dir = resolve(arg('--dir') ?? 'datasets/real-png');
const only = arg('--only');
const agent = arg('--agent') ?? 'all';
const gtAll: Record<string, Gt> = existsSync(join(dir, 'gt.json')) ? JSON.parse(readFileSync(join(dir, 'gt.json'), 'utf8')) : {};
const furnGt: Record<string, FurnGt> = existsSync(join(dir, 'furniture-gt.json')) ? JSON.parse(readFileSync(join(dir, 'furniture-gt.json'), 'utf8')) : {};
const cache = join(dir, 'vlm-cache');
mkdirSync(cache, { recursive: true });

function cachedAsk(id: string, png: Buffer): AskVlm {
  return async (prompt, kind) => {
    const file = join(cache, `${id}.${kind}.txt`);
    if (existsSync(file) && !process.argv.includes('--fresh')) return readFileSync(file, 'utf8');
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
    writeFileSync(file, text);
    return text;
  };
}

/** Жадное сопоставление площадей с разметкой (±tol): сколько обязательных совпало и сколько найденных лишние. */
function matchAreas(found: number[], gt: Gt, tol: number): { hit: number; extra: number } {
  const pool = [...gt.areas.map((a) => ({ a, opt: false })), ...(gt.optional ?? []).map((a) => ({ a, opt: true }))];
  const pairs: [number, number, number][] = [];
  found.forEach((f, i) => pool.forEach((g, j) => { const e = Math.abs(f / g.a - 1); if (e <= tol) pairs.push([i, j, e]); }));
  pairs.sort((x, y) => x[2] - y[2]);
  const ui = new Set<number>();
  const uj = new Set<number>();
  for (const [i, j] of pairs) { if (ui.has(i) || uj.has(j)) continue; ui.add(i); uj.add(j); }
  return { hit: [...uj].filter((j) => !pool[j]!.opt).length, extra: found.length - ui.size };
}

const tot = { areas: [0, 0, 0], geometry: [0, 0, 0], assembly: [0, 0, 0], furniture: [0, 0, 0] };
const want = (a: string) => agent === 'all' || agent === a;
for (const f of readdirSync(dir).filter((x) => x.endsWith('.png')).sort()) {
  const id = basename(f, '.png');
  if (only && id !== only) continue;
  const gt = gtAll[id];
  const png = readFileSync(join(dir, f));
  // Подсказка модели сегментации: серая карта классов 0 пол, 1 стена, 2 окно, 3 дверь (--hints папка).
  let hint: { walls: Uint8Array; windows: Uint8Array; doors: Uint8Array } | undefined;
  const hintDir = arg('--hints');
  const hintParts = (arg('--hint-parts') ?? 'walls,windows,doors').split(',');
  if (hintDir && existsSync(join(hintDir, f))) {
    const h = decodePng(readFileSync(join(hintDir, f)));
    const n = h.width * h.height;
    hint = { walls: new Uint8Array(n), windows: new Uint8Array(n), doors: new Uint8Array(n) };
    for (let i = 0; i < n; i++) {
      const v = h.data[i * 4]!;
      if (v === 1 && hintParts.includes('walls')) hint.walls[i] = 1;
      else if (v === 2 && hintParts.includes('windows')) hint.windows[i] = 1;
      else if (v === 3 && hintParts.includes('doors')) hint.doors[i] = 1;
    }
  }
  let out = await recognizePlan(decodePng(png), cachedAsk(id, png), { hint });
  const parts: string[] = [];
  // --select: несколько вариантов геометрии (без подсказки, с подсказкой, картинки из --alt папок —
  // например, только стены модели), выбор — по согласию площадей помещений с прочитанными подписями
  // (без разметки: так можно и в продукте).
  if (process.argv.includes('--select')) {
    const cands = [out];
    if (hint) cands.push(await recognizePlan(decodePng(png), cachedAsk(id, png)));
    for (const d of (arg('--alt') ?? '').split(',').filter(Boolean)) {
      if (existsSync(join(d, f))) cands.push(await recognizePlan(decodePng(readFileSync(join(d, f))), cachedAsk(id, png)));
    }
    const labelAreas = [...new Set((out.labels?.texts ?? []).map((t) => classifyText(t.text).area).filter((v): v is number => !!v && v >= 0.5 && v <= 300))];
    const score = (o: typeof out) => matchAreas(o.plan.rooms.map((r) => Math.abs(signedArea(r.polygon)) / 1e6), { areas: labelAreas }, 0.1);
    let bi = 0;
    let bs = score(cands[0]!);
    cands.forEach((c, i) => { const sc = score(c); if (sc.hit > bs.hit || (sc.hit === bs.hit && sc.extra < bs.extra)) { bi = i; bs = sc; } });
    out = cands[bi]!;
    parts.push(`вариант ${bi}`);
  }
  if (gt && want('areas')) {
    // Площади, прочитанные агентом (все надписи), — различные значения.
    const vals = [...new Set((out.labels?.texts ?? []).map((t) => classifyText(t.text).area).filter((v): v is number => !!v && v >= 0.5 && v <= 300).map((v) => Math.round(v * 100) / 100))];
    const m = matchAreas(vals, gt, 0.005);
    tot.areas[0]! += m.hit; tot.areas[1]! += gt.areas.length; tot.areas[2]! += m.extra;
    parts.push(`площади ${m.hit}/${gt.areas.length}${m.extra ? ` (+${m.extra} лишних)` : ''}`);
  }
  if (gt && want('geometry')) {
    // Идеальный масштаб: тот, при котором больше всего помещений совпадает с разметкой.
    const px = out.raster.rooms.map((r) => Math.abs(signedArea(r.polygon)));
    let best = { hit: 0, extra: px.length };
    for (const p of px) for (const g of gt.areas) {
      const s = Math.sqrt((g * 1e6) / p);
      const m = matchAreas(px.map((q) => (q * s * s) / 1e6), gt, 0.1);
      if (m.hit > best.hit || (m.hit === best.hit && m.extra < best.extra)) best = m;
    }
    tot.geometry[0]! += best.hit; tot.geometry[1]! += gt.areas.length; tot.geometry[2]! += best.extra;
    parts.push(`геометрия ${best.hit}/${gt.areas.length}${best.extra ? ` (+${best.extra})` : ''}`);
  }
  if (gt && want('assembly')) {
    const m = matchAreas(out.plan.rooms.map((r) => Math.abs(signedArea(r.polygon)) / 1e6), gt, 0.1);
    tot.assembly[0]! += m.hit; tot.assembly[1]! += gt.areas.length; tot.assembly[2]! += m.extra;
    parts.push(`сборка ${m.hit}/${gt.areas.length}${m.extra ? ` (+${m.extra})` : ''}`);
  }
  if (want('furniture')) {
    const counts: Record<string, number> = {};
    for (const it of out.items) counts[it.label] = (counts[it.label] ?? 0) + 1;
    const g = furnGt[id];
    if (g) {
      // Совпадение по числу предметов каждого типа (без положения).
      let tp = 0;
      let gn = 0;
      let fn = 0;
      for (const k of new Set([...Object.keys(g), ...Object.keys(counts)])) { tp += Math.min(g[k] ?? 0, counts[k] ?? 0); gn += g[k] ?? 0; fn += counts[k] ?? 0; }
      tot.furniture[0]! += tp; tot.furniture[1]! += gn; tot.furniture[2]! += fn;
      parts.push(`мебель ${tp}/${gn} (найдено ${fn})`);
    } else parts.push(`мебель: ${out.items.length} (${Object.entries(counts).map(([k, v]) => `${k}×${v}`).join(', ')}) — нет разметки`);
  }
  console.log(`${id.padEnd(4)} ${parts.join(' | ')}`);
}
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '—');
console.log('\nИТОГО');
if (want('areas')) console.log(`  площади:   прочитано ${tot.areas[0]}/${tot.areas[1]} (${pct(tot.areas[0]!, tot.areas[1]!)}), лишних значений ${tot.areas[2]}`);
if (want('geometry')) console.log(`  геометрия: помещений ${tot.geometry[0]}/${tot.geometry[1]} (${pct(tot.geometry[0]!, tot.geometry[1]!)}) при идеальном масштабе, лишних ${tot.geometry[2]}`);
if (want('furniture')) console.log(`  мебель:    ${tot.furniture[1] ? `верно ${tot.furniture[0]}/${tot.furniture[1]} (полнота ${pct(tot.furniture[0]!, tot.furniture[1]!)}, точность ${pct(tot.furniture[0]!, tot.furniture[2]!)})` : 'нет разметки furniture-gt.json'}`);
if (want('assembly')) console.log(`  сборка:    помещений ${tot.assembly[0]}/${tot.assembly[1]} (${pct(tot.assembly[0]!, tot.assembly[1]!)}), лишних ${tot.assembly[2]}`);
