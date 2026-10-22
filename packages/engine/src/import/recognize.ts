// Сборка планировки из распознанной картинки: геометрия — recognizeRaster (свой CV),
// подписи и размеры — локальная модель зрения (Qwen3-VL через LM Studio), масштаб — по подписанным
// площадям, иначе по размерам, иначе по типовой ширине межкомнатной двери.

import type { RoomType } from '../catalog/appliances.js';
import { pointInPolygon, signedArea } from '../plan/geometry.js';
import type { Door, Pt, Room, Window } from '../plan/model.js';
import { cutAreas, cutEvidence, mergeRooms, roomNeighbors, splitRoom, type RasterResult } from './raster.js';

export interface VlmRoomLabel {
  /** Название; для плана БТИ без экспликации — пусто (тогда есть номер и тип). */
  name: string;
  number?: string;
  /** Тип, как его определила модель (по названию, сантехнике, мебели). */
  type?: RoomType;
  areaM2?: number;
  x: number;
  y: number;
}
export interface VlmDimension { valueMm: number; x1: number; y1: number; x2: number; y2: number }
/** Ответ модели: координаты нормированы 0–1000 по ширине и высоте картинки. */
/** Надпись на плане (OCR-проход модели), координаты 0–1000. */
export interface VlmText { text: string; x1: number; y1: number; x2: number; y2: number }
export interface VlmLabels {
  rooms: VlmRoomLabel[];
  dimensions: VlmDimension[];
  /** Все надписи — по ним помещения и масштаб определяются надёжнее, чем по ответу «про помещения». */
  texts?: VlmText[];
}

export const VLM_PROMPT = `Это план квартиры или дома (план застройщика, обмерный план БТИ или техплан). В помещениях подписаны название и/или номер и площадь (иногда дробью: номер над чертой, площадь в м² под ней). Размеры бывают в мм или в метрах.
Верни только JSON:
{"rooms":[{"number":"2","name":"","type":"kitchen","area_m2":8.7,"bbox_2d":[x1,y1,x2,y2]}],
 "explication":[{"number":"2","name":"Кухня","area_m2":8.7}],
 "dimensions":[{"text":"3.58","bbox_2d":[x1,y1,x2,y2]}]}
rooms — каждое помещение, включая балконы, лоджии и кладовые. type — по назначению: kitchen (плита, мойка), bathroom (ванна, душ), toilet (только унитаз), living (самая большая жилая), bedroom (жилая), hall (прихожая, вход), corridor, balcony (балкон, лоджия), storage (кладовая, гардероб), other. Если есть название — бери тип по нему, иначе по сантехнике и мебели на плане.
explication — таблица экспликации, если она есть на листе.
dimensions — числа размеров как написаны.
bbox_2d — прямоугольник по стенам помещения или по надписи размера, координаты 0–1000 по ширине и высоте картинки.`;

const num = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v.replace(/\s/g, '').replace(',', '.').replace(/[^\d.-]/g, ''));
    return Number.isFinite(n) && v.trim() !== '' ? n : undefined;
  }
  return undefined;
};

/** Простой запрос «перечисли надписи»: модель отвечает стабильно даже там, где подробный запрос пуст. */
export const VLM_TEXTS_PROMPT = `Перечисли все надписи на этом плане (названия, номера, площади, размеры). Верни только JSON:
{"texts":[{"text":"15,3 м²","bbox_2d":[x1,y1,x2,y2]}]}
bbox_2d — рамка надписи, координаты 0–1000 по ширине и высоте картинки.`;

/** То же, но только подписи помещений: на плотных размерных цепочках общий запрос зацикливается. */
export const VLM_OCR_PROMPT = `Перечисли надписи внутри помещений на этом плане: названия, номера и площади помещений. Размерные цепочки и длины стен по краям не перечисляй. Верни только JSON:
{"texts":[{"text":"Спальня 15,3 м²","bbox_2d":[x1,y1,x2,y2]}]}
bbox_2d — рамка надписи, координаты 0–1000 по ширине и высоте картинки.`;

export function parseVlmTexts(text: string): VlmText[] {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return [];
  let raw: { texts?: unknown[] };
  try { raw = JSON.parse(text.slice(a, b + 1)); } catch { return []; }
  const res: VlmText[] = [];
  const seen = new Set<string>();
  for (const t of raw.texts ?? []) {
    const o = t as Record<string, unknown>;
    const bb = bbox(o.bbox_2d ?? o.bbox);
    if (typeof o.text !== 'string' || !o.text.trim() || !bb) continue;
    // Модель иногда зацикливается: повторяет надпись с координатами за пределами картинки.
    if (bb.some((v) => v < 0 || v > 1000)) continue;
    const key = `${o.text.trim()}|${Math.round(bb[0] / 20)}|${Math.round(bb[1] / 20)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    res.push({ text: o.text.trim(), x1: bb[0], y1: bb[1], x2: bb[2], y2: bb[3] });
  }
  return res;
}

const VLM_TYPES: Record<string, RoomType> = {
  kitchen: 'kitchen', bathroom: 'bathroom', toilet: 'wc', wc: 'wc', living: 'living', bedroom: 'bedroom', kids: 'kids',
  office: 'office', hall: 'hall', corridor: 'corridor', balcony: 'balcony', loggia: 'balcony', storage: 'wardrobe',
  wardrobe: 'wardrobe', laundry: 'laundry', boiler: 'boiler', garage: 'garage',
};

const bbox = (v: unknown): [number, number, number, number] | undefined => {
  if (!Array.isArray(v) || v.length !== 4) return undefined;
  const n = v.map(num);
  return n.every((x) => x !== undefined) ? (n as [number, number, number, number]) : undefined;
};

/** Разбор ответа модели: допускает обёртку ```json, лишний текст, числа строками и с запятой. */
export function parseVlmJson(text: string): VlmLabels {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('Модель не вернула JSON');
  const raw = JSON.parse(text.slice(a, b + 1)) as { rooms?: unknown[]; dimensions?: unknown[]; explication?: unknown[] };
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
  const okArea = (v: number | undefined) => (v && v > 0.5 && v < 500 ? v : undefined);
  // Экспликация: номер → наименование и площадь (план БТИ: в помещениях только номера).
  const expl = new Map<string, { name: string; areaM2?: number }>();
  for (const e of raw.explication ?? []) {
    const o = e as Record<string, unknown>;
    const n = str(o.number ?? o.no);
    const name = str(o.name);
    if (n && name) expl.set(n, { name, areaM2: okArea(num(o.area_m2 ?? o.area)) });
  }
  const rooms: VlmRoomLabel[] = [];
  for (const r of raw.rooms ?? []) {
    const o = r as Record<string, unknown>;
    let name = str(o.name);
    const isNo = (t: string) => /^\d+[а-яa-z]?$/i.test(t);
    const number = str(o.number ?? o.no) || (isNo(name) ? name : '');
    if (isNo(name)) name = '';
    // Точка подписи: x,y или центр рамки bbox_2d.
    const bb = bbox(o.bbox_2d ?? o.bbox);
    const x = num(o.x) ?? (bb && (bb[0] + bb[2]) / 2);
    const y = num(o.y) ?? (bb && (bb[1] + bb[3]) / 2);
    let areaM2 = okArea(num(o.area_m2 ?? o.area));
    if (number) {
      const e = expl.get(number);
      if (e) { if (!name) name = e.name; areaM2 ??= e.areaM2; }
    }
    const type = VLM_TYPES[str(o.type).toLowerCase()];
    if ((!name && !type && !number) || x === undefined || y === undefined) continue;
    rooms.push({ name, x, y, ...(number ? { number } : {}), ...(type ? { type } : {}), ...(areaM2 ? { areaM2 } : {}) });
  }
  const dimensions: VlmDimension[] = [];
  for (const d of raw.dimensions ?? []) {
    const o = d as Record<string, unknown>;
    const m = num(o.value_m);
    let valueMm = num(o.value_mm) ?? (m !== undefined ? m * 1000 : undefined) ?? num(o.text ?? o.value);
    // Размеры БТИ — в метрах («3.58»).
    if (valueMm !== undefined && valueMm < 100) valueMm *= 1000;
    const bb = bbox(o.bbox_2d ?? o.bbox);
    let [x1, y1, x2, y2] = [num(o.x1), num(o.y1), num(o.x2), num(o.y2)];
    if ((x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) && bb) [x1, y1, x2, y2] = bb;
    if (!valueMm || valueMm < 300 || valueMm > 60000 || x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) continue;
    dimensions.push({ valueMm: Math.round(valueMm), x1, y1, x2, y2 });
  }
  return { rooms, dimensions };
}

const TYPES: [RegExp, RoomType][] = [
  [/кухн|столов/i, 'kitchen'],
  [/гост|зал|общ.*комн|кухня-гост/i, 'living'],
  [/дет/i, 'kids'],
  [/спал|комнат|жил/i, 'bedroom'],
  [/кабин/i, 'office'],
  [/гардер/i, 'wardrobe'],
  [/прих|холл|тамб/i, 'hall'],
  [/корид/i, 'corridor'],
  [/туал|wc|уборн/i, 'wc'],
  [/с\s*\/\s*у|сан|ванн|душ/i, 'bathroom'],
  [/пост|прач/i, 'laundry'],
  [/лодж|балк|террас/i, 'balcony'],
  [/котел|котёл|техн/i, 'boiler'],
  [/гараж/i, 'garage'],
  [/бан|саун|парн/i, 'sauna'],
];

export function roomTypeFromName(name: string): RoomType | undefined {
  // «Кухня-гостиная» считаем кухней: там больше точек, чем в гостиной.
  for (const [re, t] of TYPES) if (re.test(name)) return t;
  return undefined;
}

export const TYPE_NAMES: Partial<Record<RoomType, string>> = {
  hall: 'Прихожая', corridor: 'Коридор', living: 'Гостиная', bedroom: 'Комната', kids: 'Детская', office: 'Кабинет',
  kitchen: 'Кухня', bathroom: 'Санузел', wc: 'Туалет', balcony: 'Лоджия', wardrobe: 'Кладовая', laundry: 'Постирочная',
  boiler: 'Котельная', garage: 'Гараж', sauna: 'Баня',
};

/**
 * Тип по планировке, когда подписи нет: где вход — прихожая; без окон с одной дверью — санузел
 * (второй, поменьше, — туалет); без окон с несколькими дверями — коридор; с окнами самое большое —
 * гостиная, остальные — комнаты.
 */
function guessTypes(r: RasterResult): RoomType[] {
  const n = r.rooms.length;
  const doors = new Array<number>(n).fill(0);
  const windows = new Array<number>(n).fill(0);
  const entrance = new Array<boolean>(n).fill(false);
  for (const o of r.openings) {
    for (const i of o.rooms) {
      if (o.kind === 'door') doors[i]!++;
      else if (o.kind === 'window') windows[i]!++;
      else entrance[i] = true;
    }
  }
  const area = r.rooms.map((x) => Math.abs(signedArea(x.polygon)));
  const types = new Array<RoomType>(n).fill('bedroom');
  const lit = r.rooms.map((_, i) => i).filter((i) => windows[i]! > 0 && !entrance[i]);
  const largest = lit.sort((a, b) => area[b]! - area[a]!)[0];
  if (largest !== undefined) types[largest] = 'living';
  const wet = r.rooms.map((_, i) => i).filter((i) => !windows[i] && !entrance[i] && doors[i]! <= 1).sort((a, b) => area[b]! - area[a]!);
  wet.forEach((i, k) => { types[i] = k === 0 ? 'bathroom' : 'wc'; });
  r.rooms.forEach((_, i) => {
    if (entrance[i]) types[i] = 'hall';
    else if (!windows[i] && doors[i]! >= 2) types[i] = 'corridor';
  });
  return types;
}

export interface RecognizedPlan {
  rooms: Room[];
  doors: Door[];
  windows: Window[];
  mmPerPx: number;
  scaleSource: 'manual' | 'areas' | 'dimensions' | 'doors' | 'default';
  warnings: string[];
  /** Помещения, тип которых угадан по планировке (названия на плане нет) — их уточняет мебель. */
  guessed?: string[];
  /**
   * Отброшенные куски без подписи (0,3–1,5 м²): часть санузла за ванной, ниша. В план не входят —
   * пользователь может присоединить их к соседнему помещению.
   */
  fragments?: Room[];
}

export interface RecognizeOptions {
  /** Масштаб известен (калибровка пользователем). */
  mmPerPx?: number;
  /** Не сливать куски без подписи с подписанными соседями (внутренний флаг второго прохода). */
  noMerge?: boolean;
  /** Не разрезать слитые зоны (внутренний флаг). */
  noSplit?: boolean;
  /** Сколько раз уже резали (внутренний счётчик: три зоны в одном помещении — два разреза). */
  splitDepth?: number;
  sillMm?: number;
  windowTopMm?: number;
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};

/** Масштаб по размерам: голосование за коэффициент, при котором числа совпадают с расстояниями между стенами. */
function scaleFromDimensions(r: RasterResult, dims: VlmDimension[]): number | undefined {
  if (dims.length === 0) return undefined;
  const xs = new Set<number>();
  const ys = new Set<number>();
  const T = r.wallThicknessPx;
  for (const room of r.rooms) for (const p of room.polygon) {
    // Размеры бывают по внутренним граням, по осям и по наружным граням стен.
    for (const d of [0, T / 2, T]) { xs.add(p.x - d); xs.add(p.x + d); ys.add(p.y - d); ys.add(p.y + d); }
  }
  const spans = (vals: Set<number>) => {
    const v = [...vals];
    const res: number[] = [];
    for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) { const d = Math.abs(v[i]! - v[j]!); if (d > T * 3) res.push(d); }
    return res;
  };
  const hx = spans(xs);
  const hy = spans(ys);
  const cand: number[] = [];
  const per = dims.map((d) => {
    const horizontal = Math.abs((d.x2 - d.x1) * r.width) >= Math.abs((d.y2 - d.y1) * r.height);
    const s = (horizontal ? hx : hy).map((px) => d.valueMm / px);
    cand.push(...s);
    return s;
  });
  let best: { s: number; votes: number } | undefined;
  for (const s of cand) {
    if (s < 1 || s > 200) continue;
    let votes = 0;
    for (const list of per) if (list.some((v) => Math.abs(v / s - 1) < 0.02)) votes++;
    if (!best || votes > best.votes) best = { s, votes };
  }
  if (!best || best.votes < Math.min(2, dims.length)) return undefined;
  // Уточнение: среднее по совпавшим.
  const near: number[] = [];
  for (const list of per) {
    const m = list.filter((v) => Math.abs(v / best!.s - 1) < 0.02).sort((a, b) => Math.abs(a - best!.s) - Math.abs(b - best!.s))[0];
    if (m) near.push(m);
  }
  return median(near);
}

/**
 * Масштаб, при котором сходится больше всего пар: каждая пара допускает масштаб s·(1 ± 4 %)
 * (±8 % по площади); берём самый покрытый интервал (при равенстве — ближайший к s0).
 */
function consensus(ss: number[], s0: number): number {
  const lo = (s: number) => s / Math.sqrt(1.08);
  const hi = (s: number) => s / Math.sqrt(0.92);
  const ev = ss.flatMap((s) => [[lo(s), 1], [hi(s), -1]] as [number, number][]).sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let cur = 0;
  let best = { n: 0, a: s0, b: s0 };
  ev.forEach(([x, d], k) => {
    cur += d;
    const next = ev[k + 1]?.[0];
    if (d > 0 && next !== undefined) {
      const mid = (x + next) / 2;
      if (cur > best.n || (cur === best.n && Math.abs(mid - s0) < Math.abs((best.a + best.b) / 2 - s0))) best = { n: cur, a: x, b: next };
    }
  });
  // Внутри интервала — медиана пар (точнее середины, когда пары и так согласны).
  return Math.min(best.b, Math.max(best.a, median(ss)));
}

/** Расстояние от точки до контура многоугольника. */
function distToPolygon(p: Pt, poly: Pt[]): number {
  let best = Infinity;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k]!;
    const b = poly[(k + 1) % poly.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}

/** Что за надпись: площадь (с пометкой м²/S= или без), номер помещения, слово названия. */
export function classifyText(t: string): { area?: number; marked?: boolean; number?: string; word?: string } {
  const s = t.replace(/\s+/g, ' ').trim();
  const m = s.match(/(?:S\s*=\s*)?(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:м\s*[²2]|m\s*[²2]|кв)/i);
  const wordIn = s.replace(/(?:S\s*=\s*)?\d+(?:[.,]\d+)?\s*(?:м\s*[²2]|m\s*[²2]|кв\.?\s*м?)?/gi, ' ').replace(/\s+/g, ' ').trim();
  const word = /[А-Яа-яЁё]{3,}/.test(wordIn) ? wordIn : undefined;
  if (m) return { area: Number(m[1]!.replace(',', '.')), marked: true, ...(word ? { word } : {}) };
  // «Кухня 12,9» — название и площадь одной надписью.
  const tail = s.match(/^(.*[А-Яа-яЁё]{3,}.*?)\s+(\d{1,3}[.,]\d{1,2})$/);
  if (tail) return { area: Number(tail[2]!.replace(',', '.')), word: tail[1]!.trim() };
  if (/^\d{1,3}[.,]\d{1,2}$/.test(s)) return { area: Number(s.replace(',', '.')) };
  if (/^\d{1,2}[а-яa-z]?$/i.test(s)) return { number: s };
  // Размеры-«высоты» (H=270) и чистые длины — не названия.
  if (/^[HhНн]\s*=/.test(s) || /^\d+$/.test(s)) return {};
  const w = s.replace(/(?<![А-Яа-яЁё])м\s*[²2]?(?![А-Яа-яЁё])|[\d.,=²]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/[А-Яа-яЁё]{3,}/.test(w)) return { word: w };
  return {};
}

/**
 * Надписи → подписи помещений и масштаб. Масштаб — голосованием: при каком мм/пикс больше всего
 * помещений совпадает по площади с одной из своих надписей-чисел (размеры внутри комнат, как
 * на планах БТИ, при этом не мешают — они не сходятся между помещениями).
 */
function labelsFromTexts(r: RasterResult, texts: VlmText[]): { rooms: VlmRoomLabel[]; mmPerPx?: number; areaOf: Map<number, number>; hasText: Set<number>; wanted: Map<number, number>; areasIn: Map<number, { v: number; x: number; y: number }[]> } {
  const per = r.rooms.map(() => [] as { t: VlmText; c: ReturnType<typeof classifyText>; cx: number; cy: number }[]);
  const tol = Math.max(r.width, r.height) * 0.015;
  // Помещение, в котором надпись; если ни в одном — ближайшее в пределах допуска.
  // Расстояние — до контура, не до рамки: у Г-образного помещения в рамку попадают надписи соседей.
  const roomAt = (cx: number, cy: number) => {
    let best = -1;
    let bestD = Infinity;
    r.rooms.forEach((room, i) => {
      const d = pointInPolygon({ x: cx, y: cy }, room.polygon) ? -1 : distToPolygon({ x: cx, y: cy }, room.polygon);
      if (d <= tol && d < bestD) { best = i; bestD = d; }
    });
    return best;
  };
  for (const t of texts) {
    const cx = ((t.x1 + t.x2) / 2 / 1000) * r.width;
    const cy = ((t.y1 + t.y2) / 2 / 1000) * r.height;
    const c = classifyText(t.text);
    if (c.area === undefined && !c.number && !c.word) continue;
    const best = roomAt(cx, cy);
    if (best >= 0) per[best]!.push({ t, c, cx, cy });
  }
  const px = r.rooms.map((room) => Math.abs(signedArea(room.polygon)));
  const isTotal = (v: number | undefined) => v !== undefined && totals.some((x) => Math.abs(x - v) < 0.005);
  const center = r.rooms.map((room) => room.center);
  // Площади-надписи; координаты у модели бывают неточны (сдвиг на 10 % ширины), поэтому площадь
  // отдаём помещению, подходящему по размеру при общем масштабе, а близость — лишь подсказка.
  let areaTexts: { v: number; marked: boolean; cx: number; cy: number; room: number }[] = [];
  const same = Math.max(r.width, r.height) * 0.05;
  for (const t of texts) {
    const c = classifyText(t.text);
    if (c.area === undefined || c.area < 0.5 || c.area > 300) continue;
    const cx = ((t.x1 + t.x2) / 2 / 1000) * r.width;
    const cy = ((t.y1 + t.y2) / 2 / 1000) * r.height;
    // Одна подпись, прочитанная обоими проходами, — один голос (иначе её получат два помещения).
    const dup = areaTexts.find((a) => Math.abs(a.v - c.area!) < 0.005 && Math.hypot(a.cx - cx, a.cy - cy) < same);
    if (dup) { dup.marked ||= !!c.marked; continue; }
    areaTexts.push({ v: c.area, marked: !!c.marked, cx, cy, room: roomAt(cx, cy) });
  }
  // Итог по квартире (БТИ: «1 / 34,6 / 20,8» — комнат, общая, жилая; «Итого» в экспликации) — не помещение:
  // общая площадь равна сумме остальных подписей плюс неподписанные коридоры (до +35 %).
  // Кандидат в итог подтверждается масштабом (ниже): сумма всех помещений должна с ним сойтись,
  // иначе это совпадение («Кухня-гостиная 23» при остальных 10 + 5 + 3 + 4).
  const allAreaTexts = areaTexts;
  let totals: number[] = [];
  {
    const vals = [...new Set(areaTexts.map((t) => Math.round(t.v * 100)))].map((v) => v / 100);
    if (vals.length >= 4) {
      totals = vals.filter((v) => {
        const rest = vals.reduce((sum, x) => sum + (x === v ? 0 : x), 0);
        return v >= rest * 0.95 && v <= rest * 1.35;
      });
      areaTexts = areaTexts.filter((t) => !totals.some((v) => Math.abs(t.v - v) < 0.005));
    }
  }
  // Итог — тоже голос за масштаб: при верном масштабе сумма всех помещений близка к общей площади
  // (на плане БТИ из трёх подписей одна стоит в слитом помещении, и без итога голосов не хватает).
  const sumPx = px.reduce((a, b) => a + b, 0);
  const totalVote = (s: number) => (totals.length === 1 && Math.abs((sumPx * s * s) / 1e6 / totals[0]! - 1) < 0.12 ? 1 : 0);
  const D = Math.max(r.width, r.height) * 0.15;
  const dist = (k: number, i: number) => Math.hypot(areaTexts[k]!.cx - center[i]!.x, areaTexts[k]!.cy - center[i]!.y);
  const match = (s: number) => {
    const pairs: [number, number, number][] = [];
    areaTexts.forEach((t, k) => px.forEach((A, i) => {
      if (A <= 0) return;
      const e = Math.abs((A * s * s) / 1e6 / t.v - 1);
      const d = dist(k, i);
      if (e < 0.05 && d < D) pairs.push([k, i, e + (0.04 * d) / D]);
    }));
    pairs.sort((x, y) => x[2] - y[2]);
    const uk = new Set<number>();
    const ui = new Set<number>();
    const res: [number, number][] = [];
    let votes = 0;
    for (const [k, i] of pairs) {
      if (uk.has(k) || ui.has(i)) continue;
      uk.add(k); ui.add(i); res.push([k, i]);
      // При равных голосах побеждает масштаб, где сошлись помещения крупнее (мелкие надёжны меньше).
      votes += (areaTexts[k]!.marked ? 1.2 : 1) + areaTexts[k]!.v * 1e-3;
    }
    // Слитые зоны (кухня-гостиная без стены): в помещении две-три подписи, а площадь — их сумма.
    px.forEach((A, i) => {
      if (A <= 0 || ui.has(i)) return;
      const vals = [...new Set(areaTexts.filter((t, k) => t.room === i && !uk.has(k)).map((t) => t.v))];
      if (vals.length < 2 || vals.length > 3) return;
      const sum = vals.reduce((a, b) => a + b, 0);
      if (Math.abs((A * s * s) / 1e6 / sum - 1) < 0.05) votes += 1;
    });
    return { res, votes };
  };
  // Правдоподобный масштаб: наружная стена не толще 0,9 м, помещений
  // больше 300 м² нет (иначе голоса набирает сетка одинаковых клеток мебели).
  const maxPx = Math.max(...px);
  const plausible = (s: number) => r.wallThicknessPx * s <= 900 && (maxPx * s * s) / 1e6 <= 300;
  const search = () => {
    let mmPerPx: number | undefined;
    let best = { res: [] as [number, number][], votes: 0 };
    areaTexts.forEach((t, k) => px.forEach((A, i) => {
      if (A <= 0 || dist(k, i) >= D) return;
      const s = Math.sqrt((t.v * 1e6) / A);
      if (!plausible(s)) return;
      const m = match(s);
      m.votes += totalVote(s);
      if (m.votes > best.votes) { best = m; mmPerPx = s; }
    }));
    return { best, mmPerPx };
  };
  let { best, mmPerPx } = search();
  if (totals.length && !(mmPerPx && totalVote(mmPerPx))) {
    totals = [];
    areaTexts = allAreaTexts;
    ({ best, mmPerPx } = search());
  }
  const enough = best.votes >= (r.rooms.length === 1 ? 1 : 2);
  const areaOf = new Map<number, number>();
  if (enough) {
    // Уточнение: к совпавшим парам добавляем подписи, стоящие в своём помещении с расхождением до 12 %
    // (контуры нарисованы неравномерно: две «10 м²» спальни отличаются на 10 %). Масштаб — середина
    // интервала, где сходится (±8 % по площади) больше всего пар; медиана легко уходит к краю.
    const s0 = mmPerPx!;
    const sOf = (k: number, i: number) => Math.sqrt((areaTexts[k]!.v * 1e6) / px[i]!);
    const pairs = best.res.map(([k, i]) => sOf(k, i));
    const usedK = new Set(best.res.map(([k]) => k));
    const usedI = new Set(best.res.map(([, i]) => i));
    areaTexts.forEach((t, k) => {
      if (usedK.has(k) || t.room < 0 || usedI.has(t.room) || px[t.room]! <= 0) return;
      if (Math.abs((px[t.room]! * s0 * s0) / 1e6 / t.v - 1) < 0.12) { pairs.push(sOf(k, t.room)); usedI.add(t.room); }
    });
    if (pairs.length) mmPerPx = consensus(pairs, s0);
    for (const [k, i] of best.res) areaOf.set(i, areaTexts[k]!.v);
  }
  const rooms: VlmRoomLabel[] = [];
  per.forEach((list, i) => {
    const areaM2 = areaOf.get(i);
    if (!list.length && areaM2 === undefined) return;
    // Одно название — ближайшее к подписи площади (надписи с неточными рамками могут попасть
    // в чужое помещение; склеивать их нельзя).
    const areaAt = list.find((x) => x.c.area !== undefined && x.c.area === areaM2) ?? list.find((x) => x.c.area !== undefined);
    const ref = areaAt ? { x: areaAt.cx, y: areaAt.cy } : center[i]!;
    const named = list.filter((x) => x.c.word).sort((a, b) => Math.hypot(a.cx - ref.x, a.cy - ref.y) - Math.hypot(b.cx - ref.x, b.cy - ref.y));
    const words = named.length ? [named[0]!.c.word!] : [];
    const num = list.find((x) => x.c.number)?.c.number;
    const anchor = named[0] ?? areaAt ?? list[0];
    const at = anchor ? { x: anchor.cx, y: anchor.cy } : center[i]!;
    rooms.push({
      name: words.join(' ').trim(),
      x: (at.x / r.width) * 1000,
      y: (at.y / r.height) * 1000,
      ...(num ? { number: num } : {}),
      ...(areaM2 ? { areaM2 } : {}),
    });
  });
  const hasText = new Set<number>();
  per.forEach((list, i) => { if (list.length) hasText.add(i); });
  // Целевая площадь для слияния: совпавшая подпись или подпись-площадь внутри помещения.
  const wanted = new Map(areaOf);
  per.forEach((list, i) => {
    if (wanted.has(i)) return;
    const a = list.find((x) => x.c.area !== undefined && x.c.area >= 0.5 && !isTotal(x.c.area));
    if (a) wanted.set(i, a.c.area!);
  });
  // Несошедшиеся подписи-площади (рамка у модели могла уехать) — ближайшему помещению, которое
  // меньше подписи и может до неё «дорасти» слиянием с кусками.
  if (enough && mmPerPx) {
    const usedK = new Set(best.res.map(([k]) => k));
    const usedV = new Set(wanted.values());
    areaTexts.forEach((t, k) => {
      if (usedK.has(k) || usedV.has(t.v)) return;
      let pick = -1;
      let pd = Infinity;
      px.forEach((A, i) => {
        if (wanted.has(i)) return;
        const m = (A * mmPerPx! * mmPerPx!) / 1e6;
        const d = dist(k, i);
        if (m < t.v * 0.95 && m > t.v * 0.3 && d < D && d < pd) { pd = d; pick = i; }
      });
      if (pick >= 0) { wanted.set(pick, t.v); usedV.add(t.v); }
    });
  }
  // Подписи-площади внутри каждого помещения (для разреза слитых зон).
  const areasIn = new Map<number, { v: number; x: number; y: number }[]>();
  per.forEach((list, i) => {
    const seen = new Set<number>();
    const a = list.filter((x) => x.c.area !== undefined && x.c.area >= 0.5 && !isTotal(x.c.area) && !seen.has(x.c.area) && (seen.add(x.c.area), true)).map((x) => ({ v: x.c.area!, x: x.cx, y: x.cy }));
    if (a.length) areasIn.set(i, a);
  });
  return { rooms, mmPerPx: enough ? mmPerPx : undefined, areaOf, hasText, wanted, areasIn };
}

/**
 * Разрез слитых зон: в помещении несколько подписей-площадей, а площадь ≈ их сумме. Прямой разрез
 * между подписями делит их на две группы; части должны сойтись с суммами групп (±12 % каждая), а вдоль
 * разреза — быть линия (пунктир, кусок стены) хотя бы на трети длины. Три зоны режутся за два прохода.
 * Null — резать нечего.
 */
function splitPlan(r: RasterResult, areasIn: Map<number, { v: number; x: number; y: number }[]>, matched: Map<number, number>, s: number): RasterResult | null {
  let cur = r;
  let changed = false;
  const m2 = (px: number) => (px * s * s) / 1e6;
  const sum = (l: { v: number }[]) => l.reduce((a, b) => a + b.v, 0);
  for (const [i, list] of areasIn) {
    // Помещение уже сошлось с одной подписью — остальные в нём от соседей (рамки модели неточны).
    if (list.length < 2 || matched.has(i)) continue;
    const A = m2(Math.abs(signedArea(cur.rooms[i]!.polygon)));
    // Все подписи помещения, если площадь — их сумма; иначе пара с суммой ближе всего к площади
    // (среди подписей бывают размеры).
    let group: typeof list | undefined;
    let pe = Math.abs(A / sum(list) - 1);
    if (pe <= 0.15) group = list;
    else for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const e = Math.abs(A / (list[a]!.v + list[b]!.v) - 1);
      if (e < pe) { pe = e; group = [list[a]!, list[b]!]; }
    }
    if (!group || pe > 0.15) continue;
    let best: { axis: 'x' | 'y'; at: number; e: number } | undefined;
    for (const axis of ['x', 'y'] as const) {
      const cs = group.map((p) => p[axis]);
      const from = Math.min(...cs);
      const to = Math.max(...cs);
      if (to - from < 8) continue;
      for (let at = Math.ceil(from) + 2; at <= Math.floor(to) - 2; at++) {
        const lo = group.filter((p) => p[axis] < at);
        const hi = group.filter((p) => p[axis] >= at);
        if (!lo.length || !hi.length) continue;
        const [a, b] = cutAreas(cur, i, axis, at);
        const e = Math.abs(m2(a) / sum(lo) - 1) + Math.abs(m2(b) / sum(hi) - 1);
        if (e > 0.24 || (best && e >= best.e)) continue;
        if (cutEvidence(cur, i, axis, at) < 0.33) continue;
        best = { axis, at, e };
      }
    }
    if (best) { cur = splitRoom(cur, i, best.axis, best.at); changed = true; continue; }
    // Прямого разреза нет — зона в углу помещения, отделённая пунктиром углом (ниша гардероба у входа).
    if (group.length === 2) {
      const carved = carveCorner(cur, i, group as [typeof group[0], typeof group[0]], s);
      if (carved) return carved;
    }
  }
  return changed ? cur : null;
}

/** Отсечение многоугольника полуплоскостью по оси: lo — сторона меньших координат. */
function clipAxis(poly: Pt[], axis: 'x' | 'y', at: number, lo: boolean): Pt[] {
  const inside = (p: Pt) => (lo ? p[axis] <= at : p[axis] >= at);
  const res: Pt[] = [];
  poly.forEach((a, k) => {
    const b = poly[(k + 1) % poly.length]!;
    if (inside(a)) res.push(a);
    if (inside(a) !== inside(b)) {
      const t = (at - a[axis]) / (b[axis] - a[axis]);
      res.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    }
  });
  return res;
}

/** Доля отрезка внутри помещения i, под которой есть линия или стена (±2 пикс). */
function segEvidence(r: RasterResult, i: number, axis: 'x' | 'y', at: number, from: number, to: number): number {
  const { width: W, height: H } = r;
  let n = 0;
  let hit = 0;
  for (let u = Math.ceil(from); u <= Math.floor(to); u++) {
    const x = axis === 'x' ? Math.round(at) : u;
    const y = axis === 'x' ? u : Math.round(at);
    if (x < 0 || y < 0 || x >= W || y >= H || r.roomMap[y * W + x] !== i) continue;
    n++;
    for (let d = -2; d <= 2; d++) {
      const xx = axis === 'x' ? x + d : x;
      const yy = axis === 'x' ? y : y + d;
      if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      if (r.lines[yy * W + xx] || r.walls[yy * W + xx]) { hit++; break; }
    }
  }
  return n ? hit / n : 0;
}

/**
 * Вырез угла: прямоугольная зона в углу помещения i с одной подписью, остальное — с другой. Площади
 * частей сходятся с подписями (сумма ошибок ≤ 24 %), обе стороны выреза — по линии (пунктир) хотя бы
 * наполовину. Возвращает план с вырезанной зоной (остаток собран обратно в одно помещение) или null.
 */
function carveCorner(r: RasterResult, i: number, pair: [{ v: number; x: number; y: number }, { v: number; x: number; y: number }], s: number): RasterResult | null {
  const poly = r.rooms[i]!.polygon;
  const m2 = (px: number) => (px * s * s) / 1e6;
  const A = Math.abs(signedArea(poly));
  const xs = poly.map((p) => p.x);
  const ys = poly.map((p) => p.y);
  const [X0, X1, Y0, Y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const m = Math.max(3, r.thinWallPx * 2);
  let best: { lox: boolean; loy: boolean; xa: number; yb: number; e: number } | undefined;
  for (const lox of [true, false]) for (const loy of [true, false]) {
    for (const [inn, out] of [[pair[0], pair[1]], [pair[1], pair[0]]] as const) {
      for (let xa = Math.ceil(X0 + m); xa <= X1 - m; xa++) {
        // Подпись зоны — в вырезе, другая — вне его.
        if (lox ? inn.x >= xa : inn.x <= xa) continue;
        const half = clipAxis(poly, 'x', xa, lox);
        if (half.length < 3) continue;
        for (let yb = Math.ceil(Y0 + m); yb <= Y1 - m; yb++) {
          if (loy ? inn.y >= yb : inn.y <= yb) continue;
          if ((lox ? out.x < xa : out.x > xa) && (loy ? out.y < yb : out.y > yb)) continue;
          const rect = clipAxis(half, 'y', yb, loy);
          if (rect.length < 3) continue;
          const a = Math.abs(signedArea(rect));
          const e = Math.abs(m2(a) / inn.v - 1) + Math.abs(m2(A - a) / out.v - 1);
          if (e > 0.24 || (best && e >= best.e)) continue;
          if (segEvidence(r, i, 'x', xa, loy ? Y0 : yb, loy ? yb : Y1) < 0.5) continue;
          if (segEvidence(r, i, 'y', yb, lox ? X0 : xa, lox ? xa : X1) < 0.5) continue;
          best = { lox, loy, xa, yb, e };
        }
      }
    }
  }
  if (!best) return null;
  // Два прямых разреза и слияние остатка: по x (часть с вырезом), её — по y; остаток — к другой части.
  const n = r.rooms.length;
  const c1 = splitRoom(r, i, 'x', best.xa);
  const p = best.lox ? i : n;
  const c2 = splitRoom(c1, p, 'y', best.yb);
  const q = best.loy ? n + 1 : p;
  const into = c2.rooms.map((_, k) => k);
  into[q] = best.lox ? n : i;
  return mergeRooms(c2, into);
}

/** Какие куски слить (into[i] — цель) или null, если сливать нечего. */
function mergePlan(r: RasterResult, areaOf: Map<number, number>, hasText: Set<number>, s: number): number[] | null {
  // areaOf — целевая площадь помещения (подпись совпала или стоит внутри).
  const n = r.rooms.length;
  // Подписи надёжны, только если подписана заметная часть помещений.
  if (areaOf.size < 2 || (areaOf.size < 3 && areaOf.size < 0.3 * n)) return null;
  const into = r.rooms.map((_, i) => i);
  const m2 = (px: number) => (px * s * s) / 1e6;
  const area = r.rooms.map((x) => Math.abs(signedArea(x.polygon)));
  // Соседи — через перегородку или перемычку (не толще самой толстой стены).
  const d = Math.max(2, Math.round(r.wallThicknessPx * 0.8));
  const root = (k: number): number => (into[k] === k ? k : root(into[k]!));
  // Мелкие куски — первыми; промежуточный шаг допустим, если площадь приближается к подписи,
  // итог группы проверяем в конце.
  const free = r.rooms.map((_, i) => i).filter((i) => !areaOf.has(i) && !hasText.has(i)).sort((a, b) => area[a]! - area[b]!);
  for (const i of free) {
    let best = -1;
    let gain = 0;
    for (const [j] of roomNeighbors(r, i, d)) {
      const jt = root(j);
      if (jt === root(i)) continue;
      const v = areaOf.get(jt);
      if (v === undefined) continue;
      const before = Math.abs(m2(area[jt]!) - v);
      const after = Math.abs(m2(area[jt]! + area[i]!) - v);
      if (after < before && before - after > gain) { gain = before - after; best = jt; }
    }
    if (best >= 0) { into[i] = best; area[best]! += area[i]!; }
  }
  // Итог группы — по настоящей площади после слияния (щели между кусками закрываются); не попала
  // в подпись (±12 %) — откатываем группу целиком. Шаг слияния выше считает по сумме кусков (без щелей),
  // поэтому там допускаем и недобор.
  let merged = false;
  const trial = mergeRooms(r, into.map((_, i) => root(i)));
  const mergedArea = new Map<number, number>();
  {
    const order: number[] = [];
    r.rooms.forEach((_, i) => { const t = root(i); if (!order.includes(t)) order.push(t); });
    order.forEach((t, k) => mergedArea.set(t, Math.abs(signedArea(trial.rooms[k]!.polygon))));
  }
  for (const [t, v] of areaOf) {
    const members = r.rooms.map((_, i) => i).filter((i) => i !== t && root(i) === t);
    if (!members.length) continue;
    if (Math.abs(m2(mergedArea.get(t)!) / v - 1) < 0.12) merged = true;
    else for (const i of members) into[i] = i;
  }
  return merged ? into : null;
}

export function planFromRaster(r: RasterResult, labels: VlmLabels | null, opts: RecognizeOptions = {}): RecognizedPlan {
  labels = labels && { ...labels };
  const warnings: string[] = [];
  const toPx = (l: { x: number; y: number }): Pt => ({ x: (l.x / 1000) * r.width, y: (l.y / 1000) * r.height });

  // Надписи (OCR) — основной источник: подписи помещений и масштаб. Типы — из ответа «про помещения»,
  // по положению.
  let textScale: number | undefined;
  const original = labels;
  if (labels?.texts?.length) {
    const fromTexts = labelsFromTexts(r, labels.texts);
    textScale = fromTexts.mmPerPx;
    // Куски без подписи (комната, нарезанная мебелью; холл, разрезанный ложной перемычкой) —
    // присоединяем к подписанному соседу, если сумма ближе к его подписанной площади.
    // Две подписи-площади в одном помещении — слитые зоны (кухня и гостиная за пунктиром): режем.
    if (textScale && !opts.noSplit && (opts.splitDepth ?? 0) < 3) {
      const split = splitPlan(r, fromTexts.areasIn, fromTexts.areaOf, textScale);
      if (split) return planFromRaster(split, original, { ...opts, splitDepth: (opts.splitDepth ?? 0) + 1 });
    }
    if (textScale && !opts.noMerge) {
      const into = mergePlan(r, fromTexts.wanted, fromTexts.hasText, textScale);
      if (into) return planFromRaster(mergeRooms(r, into), original, { ...opts, noMerge: true });
    }
    // Тип и название из ответа «про помещения»: сначала по площади (рамки у модели неточны),
    // затем по положению.
    const usedRich = new Set<VlmRoomLabel>();
    for (const l of fromTexts.rooms) {
      let rich = l.areaM2 ? labels.rooms.find((x) => !usedRich.has(x) && x.areaM2 && Math.abs(x.areaM2 / l.areaM2! - 1) < 0.02) : undefined;
      if (!rich) {
        const room = r.rooms.find((x) => pointInPolygon(toPx(l), x.polygon));
        rich = room && labels.rooms.find((x) => !usedRich.has(x) && pointInPolygon(toPx(x), room.polygon));
      }
      if (!rich) continue;
      usedRich.add(rich);
      if (rich.type) l.type = rich.type;
      if (!l.name && rich.name) l.name = rich.name;
    }
    labels = { ...labels, rooms: fromTexts.rooms };
  }

  // Подписи → помещения: сначала подписи внутри контура, затем ближайшие центры; одна подпись на помещение.
  const assigned = new Map<number, VlmRoomLabel>();
  if (labels) {
    const pairs: { room: number; label: VlmRoomLabel; d: number }[] = [];
    r.rooms.forEach((room, i) => {
      for (const l of labels.rooms) {
        const p = toPx(l);
        const inside = pointInPolygon(p, room.polygon);
        const d = inside ? 0 : Math.hypot(p.x - room.center.x, p.y - room.center.y);
        if (inside || d < Math.max(r.width, r.height) * 0.15) pairs.push({ room: i, label: l, d });
      }
    });
    pairs.sort((a, b) => a.d - b.d);
    const used = new Set<VlmRoomLabel>();
    for (const p of pairs) {
      if (assigned.has(p.room) || used.has(p.label)) continue;
      assigned.set(p.room, p.label);
      used.add(p.label);
    }
    const lost = labels.rooms.filter((l) => !used.has(l)).map((l) => l.name || (l.number ? `№${l.number}` : l.areaM2 ? `${l.areaM2} м²` : '')).filter(Boolean);
    if (lost.length) warnings.push(`Подписи без помещения: ${lost.join(', ')} — проверьте контуры.`);
  }

  // Масштаб.
  let mmPerPx = opts.mmPerPx;
  let scaleSource: RecognizedPlan['scaleSource'] = 'manual';
  if (!mmPerPx && textScale) { mmPerPx = textScale; scaleSource = 'areas'; }
  if (!mmPerPx) {
    const byArea: number[] = [];
    for (const [i, l] of assigned) {
      if (!l.areaM2) continue;
      const px = Math.abs(signedArea(r.rooms[i]!.polygon));
      if (px > 0) byArea.push(Math.sqrt((l.areaM2 * 1e6) / px));
    }
    if (byArea.length >= 2 || (byArea.length === 1 && r.rooms.length === 1)) {
      mmPerPx = median(byArea);
      scaleSource = 'areas';
      const spread = Math.max(...byArea) / Math.min(...byArea);
      if (spread > 1.15) warnings.push('Площади на плане расходятся с контурами больше чем на 15 % — проверьте масштаб калибровкой.');
    }
  }
  if (!mmPerPx && labels) {
    const s = scaleFromDimensions(r, labels.dimensions);
    if (s) { mmPerPx = s; scaleSource = 'dimensions'; }
  }
  if (!mmPerPx) {
    const doorPx = r.openings.filter((o) => o.kind === 'door').map((o) => o.widthPx);
    if (doorPx.length) {
      mmPerPx = 800 / median(doorPx);
      scaleSource = 'doors';
    } else {
      mmPerPx = 10;
      scaleSource = 'default';
    }
    warnings.push('Масштаб определён приблизительно — откалибруйте по известному размеру.');
  }
  const s = mmPerPx;
  const mm = (p: Pt): Pt => ({ x: Math.round(p.x * s), y: Math.round(p.y * s) });

  const counters = new Map<string, number>();
  const guessed = guessTypes(r);
  const unlabeled: string[] = [];
  const guessedIds: string[] = [];
  const fragments: Room[] = [];
  let dropped = 0;
  const maxLabeled = Math.max(0, ...[...assigned.keys()].map((i) => Math.abs(signedArea(r.rooms[i]!.polygon)) * s * s));
  const byIndex: (Room | undefined)[] = r.rooms.map((room, i) => {
    const label = assigned.get(i);
    const byName = (label?.name ? roomTypeFromName(label.name) : undefined) ?? label?.type;
    const type = byName ?? guessed[i]!;
    const n = (counters.get(type) ?? 0) + 1;
    counters.set(type, n);
    // Название с плана; если его нет (план БТИ с номерами) — по типу и номеру помещения.
    const name = label?.name
      ? label.name.charAt(0).toUpperCase() + label.name.slice(1)
      : `${TYPE_NAMES[type] ?? 'Помещение'}${label?.number ? ` №${label.number}` : n > 1 ? ' ' + n : ''}`;
    const polygon = room.polygon.map(mm);
    // Модель прочитала подписи, а у этой области подписи нет и она мала — это сантехника, ниша
    // или пустота в стене, не помещение.
    if (labels?.rooms.length && !label && Math.abs(signedArea(polygon)) < 1.5e6) {
      dropped++;
      if (Math.abs(signedArea(polygon)) >= 0.3e6) fragments.push({ id: `F${fragments.length + 1}`, name: `Кусок ${fragments.length + 1}`, type, polygon });
      return undefined;
    }
    // …или огромна — больше самого большого подписанного помещения в 1,5 раза: поле листа, карман
    // между террасой и размерными линиями.
    if (labels?.rooms.length && !label && maxLabeled > 0 && Math.abs(signedArea(polygon)) > maxLabeled * 1.5) { dropped++; return undefined; }
    if (!byName) { unlabeled.push(name); guessedIds.push(`R${i + 1}`); }
    return { id: `R${i + 1}`, name, type, polygon };
  });
  const rooms = byIndex.filter((x): x is Room => !!x);
  if (dropped) warnings.push(`Отброшено мелких областей без подписи: ${dropped} (сантехника, ниши) — если это кладовые, добавьте вручную.`);
  if (unlabeled.length) warnings.push(`Тип угадан по планировке (подписи не прочитаны): ${unlabeled.join(', ')} — проверьте.`);

  const WET: RoomType[] = ['bathroom', 'wc', 'laundry', 'sauna'];
  const PASS: RoomType[] = ['hall', 'corridor'];
  const doors: Door[] = [];
  const windows: Window[] = [];
  for (const o of r.openings) {
    // Проём у отброшенной области не нужен.
    if (o.rooms.some((i) => !byIndex[i])) continue;
    const at = mm(o.at);
    // Дверь по засечке — ширина неизвестна: типовая (вход 900, межкомнатная 800, в санузел 700).
    const widthMm = o.widthPx > 0 ? Math.round((o.widthPx * s) / 10) * 10 : o.kind === 'entrance' ? 900 : o.rooms.some((i) => WET.includes(byIndex[i]?.type as RoomType)) ? 700 : 800;
    if (o.kind === 'window') {
      windows.push({ id: `W${windows.length + 1}`, at, widthMm, sillMm: opts.sillMm ?? 850, topMm: opts.windowTopMm ?? 2300 });
      continue;
    }
    if (o.kind === 'entrance') {
      doors.push({ id: `D${doors.length + 1}`, at, widthMm, swingInto: byIndex[o.rooms[0]!]!.id, hinge: 'left', entrance: true });
      continue;
    }
    // Межкомнатная: открывается в комнату из коридора; в санузел — наружу (в коридор).
    const [a, b] = o.rooms.map((i) => byIndex[i]!);
    let into = a!;
    if (PASS.includes(a!.type) && !PASS.includes(b!.type)) into = b!;
    if (WET.includes(into.type)) into = into === a ? b! : a!;
    // Широкий проём без полотна — портал.
    const portal = widthMm > 1300;
    doors.push({ id: `D${doors.length + 1}`, at, widthMm, swingInto: into.id, hinge: 'left', ...(portal ? { portal: true } : {}) });
  }
  if (!doors.some((d) => d.entrance)) warnings.push('Входная дверь не найдена — добавьте её инструментом «Дверь».');
  return { rooms, doors, windows, mmPerPx: s, scaleSource, warnings, guessed: guessedIds.filter((id) => rooms.some((r) => r.id === id)), fragments };
}


