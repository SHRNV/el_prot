// Агент «Проёмы»: модель зрения ищет входную дверь, сверка правит проёмы геометрии (raster.ts).
//
// Двери, окна и проходы точнее находит своя геометрия: модель (qwen3-vl-8b) на планах ставит рамки
// дверей сеткой наугад, а окна почти не видит (docs/agents/openings.md — что пробовали). Надёжно она
// видит только вход. Сверка: вход — там, где его нашла модель; «вход» геометрии в жилую комнату — окно
// без нарисованной рамы или балконная дверь рядом с окном.

import type { RoomType } from '../catalog/appliances.js';
import { wallOfPoint } from '../plan/geometry.js';
import type { Door, Pt, Window } from '../plan/model.js';
import { dropLattice, type ImageFrame } from './furniture.js';
import type { AskVlm } from './pipeline.js';
import type { RecognizedPlan } from './recognize.js';

export type OpeningLabel = 'door' | 'opening' | 'window' | 'balcony_door' | 'entrance';

/** Проём с плана: тип и рамка 0–1000 от ширины и высоты картинки. */
export interface VlmOpening { label: OpeningLabel; x1: number; y1: number; x2: number; y2: number }

/** Входная дверь (у дома — все наружные двери). Узкий вопрос: общий «найди все проёмы» модель не тянет. */
export const VLM_ENTRANCE_PROMPT = `This is a floor plan of an apartment or a house (top view). Find the entrance door: the door through which you enter the apartment from the stairwell, or the house from the street or porch. It is a gap in an outer wall with a door leaf and a swing arc, usually leading into the hall. Return only JSON:
{"openings":[{"label":"entrance","bbox_2d":[x1,y1,x2,y2]}]}
bbox_2d — box around the door leaf and its arc, coordinates 0–1000 relative to image width and height. A house may have several outer doors — list each. Windows and doors between rooms are not entrances.
`;

const LABELS: Record<string, OpeningLabel> = {
  door: 'door', interior_door: 'door', opening: 'opening', doorway: 'opening', passage: 'opening', arch: 'opening',
  window: 'window', balcony_door: 'balcony_door', entrance: 'entrance', entrance_door: 'entrance', front_door: 'entrance',
};

const num = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};

/** Проёмы по одному из битого JSON (модель иногда теряет число в рамке). */
function looseItems(text: string): unknown[] {
  const res: unknown[] = [];
  const re = /"label"\s*:\s*"([^"]*)"[^{}]*?"bbox(?:_2d)?"\s*:\s*\[([^\]]*)\]/g;
  for (let m; (m = re.exec(text));) res.push({ label: m[1], bbox_2d: m[2]!.split(',').map((s) => s.trim()).filter((s) => s !== '') });
  return res;
}

export function parseVlmOpenings(text: string): VlmOpening[] {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  let list: unknown[] | undefined;
  if (a >= 0 && b > a) {
    try {
      const o = JSON.parse(text.slice(a, b + 1)) as { openings?: unknown[]; items?: unknown[] };
      list = o.openings ?? o.items;
    } catch { /* попробуем массив */ }
  }
  if (!list) {
    const c = text.indexOf('[');
    const d = text.lastIndexOf(']');
    if (c >= 0 && d > c) try { list = JSON.parse(text.slice(c, d + 1)) as unknown[]; } catch { /* по одному */ }
  }
  if (!Array.isArray(list)) list = looseItems(text);
  const res: VlmOpening[] = [];
  for (const it of list) {
    const o = (it ?? {}) as Record<string, unknown>;
    const raw = o.bbox_2d ?? o.bbox;
    if (!Array.isArray(raw) || raw.length !== 4) continue;
    const bb = raw.map(num);
    if (bb.some((v) => v === undefined)) continue;
    const [x1, y1, x2, y2] = bb as number[];
    const label = LABELS[typeof o.label === 'string' ? o.label.trim().toLowerCase().replace(/[\s-]+/g, '_') : ''];
    if (!label || [x1, y1, x2, y2].some((v) => v! < 0 || v! > 1000) || x2! <= x1! || y2! <= y1!) continue;
    if (res.some((r) => r.label === label && r.x1 === x1 && r.y1 === y1 && r.x2 === x2 && r.y2 === y2)) continue;
    res.push({ label, x1: x1!, y1: y1!, x2: x2!, y2: y2! });
  }
  return res;
}

/** Агент «Проёмы»: один запрос (вход); сбой — пустой список (останутся проёмы геометрии). */
export async function openingsAgent(ask: AskVlm): Promise<VlmOpening[]> {
  try { return parseVlmOpenings(await ask(VLM_ENTRANCE_PROMPT, 'ent')); } catch { return []; }
}

// ---------------------------------------------------------------- сверка с проёмами геометрии

/** Жилые комнаты: вход из подъезда или с улицы ведёт не в них (у дома — в прихожую, тамбур, котельную). */
const HABITABLE: RoomType[] = ['living', 'bedroom', 'kids', 'office', 'kitchen'];

const NO_ENTRANCE = 'Входная дверь не найдена — добавьте её инструментом «Дверь».';

/**
 * Сверка проёмов геометрии с ответом модели (рамки 0–1000 картинки, frame — где картинка на плане).
 * 1. Наружная дверь геометрии в рамке входа модели — вход (геометрия могла счесть её балконной дверью
 *    или проходом). Окно в рамке входа — вход, только если оно в нежилом помещении (прихожая, тамбур):
 *    окно жилой комнаты рядом со входом модель путает со входом чаще, чем геометрия — дверь с окном.
 * 2. «Вход» геометрии (наружный проём без линий рамы), не подтверждённый моделью, в жилую комнату:
 *    вплотную к окну на той же стене — балконная дверь (блок «окно + дверь»), иначе — окно.
 * Новых проёмов не добавляет и не удаляет: ложный проём хуже пропущенного, а рамки модели неточны.
 */
export function reconcileOpenings(plan: RecognizedPlan, items: VlmOpening[], frame: ImageFrame): RecognizedPlan {
  const toMm = (it: VlmOpening) => ({
    x1: frame.x0 + (it.x1 / 1000) * frame.widthMm, y1: frame.y0 + (it.y1 / 1000) * frame.heightMm,
    x2: frame.x0 + (it.x2 / 1000) * frame.widthMm, y2: frame.y0 + (it.y2 / 1000) * frame.heightMm,
  });
  // Сетка одинаковых рамок вплотную — вырожденный ответ модели (как у мебели).
  const entrances = (dropLattice(items) as VlmOpening[]).filter((x) => x.label === 'entrance').map(toMm);
  const inBox = (b: ReturnType<typeof toMm>, p: Pt) => p.x >= b.x1 - 150 && p.x <= b.x2 + 150 && p.y >= b.y1 - 150 && p.y <= b.y2 + 150;
  const roomsAt = (p: Pt) => plan.rooms.filter((r) => wallOfPoint(r, p, 400));
  let doors: Door[] = plan.doors.map((d) => ({ ...d }));
  const windows: Window[] = plan.windows.map((w) => ({ ...w }));
  const confirmed = new Set<Door>();

  for (const b of entrances) {
    const c = { x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 };
    const dist = (p: Pt) => Math.hypot(p.x - c.x, p.y - c.y);
    const door = doors.filter((d) => inBox(b, d.at) && roomsAt(d.at).length <= 1).sort((a, z) => dist(a.at) - dist(z.at))[0];
    if (door) {
      door.entrance = true;
      delete door.portal;
      confirmed.add(door);
      continue;
    }
    // «Окно» геометрии (дверь со стеклом или линиями порога) в прихожей, тамбуре, техпомещении — вход.
    const win = windows.filter((w) => inBox(b, w.at) && roomsAt(w.at).length === 1 && !HABITABLE.includes(roomsAt(w.at)[0]!.type))
      .sort((a, z) => dist(a.at) - dist(z.at))[0];
    if (!win) continue;
    windows.splice(windows.indexOf(win), 1);
    let n = 1;
    while (doors.some((d) => d.id === `D${n}`)) n++;
    const d: Door = { id: `D${n}`, at: win.at, widthMm: win.widthMm, swingInto: roomsAt(win.at)[0]!.id, hinge: 'left', entrance: true };
    doors.push(d);
    confirmed.add(d);
  }

  doors = doors.filter((d) => {
    if (!d.entrance || confirmed.has(d)) return true;
    const rooms = roomsAt(d.at);
    if (!rooms.length || !rooms.every((r) => HABITABLE.includes(r.type))) return true;
    const nextToWindow = windows.some((w) => Math.hypot(w.at.x - d.at.x, w.at.y - d.at.y) <= (w.widthMm + d.widthMm) / 2 + 300
      && (Math.abs(w.at.x - d.at.x) < 100 || Math.abs(w.at.y - d.at.y) < 100));
    if (nextToWindow) {
      delete d.entrance;
      d.swingInto = rooms[0]!.id;
      return true;
    }
    let n = 1;
    while (windows.some((w) => w.id === `W${n}`)) n++;
    windows.push({ id: `W${n}`, at: d.at, widthMm: d.widthMm, sillMm: windows[0]?.sillMm ?? 850, topMm: windows[0]?.topMm ?? 2300 });
    return false;
  });

  const warnings = plan.warnings.filter((w) => w !== NO_ENTRANCE);
  if (!doors.some((d) => d.entrance)) warnings.push(NO_ENTRANCE);
  return { ...plan, doors, windows, warnings };
}
