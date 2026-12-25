// Распознавание плана — четыре независимых агента и сборка.
//
//   «Площади»  — модель зрения читает подписи: площади, названия, номера, размеры (recognize.ts);
//   «Мебель»   — модель зрения находит мебель и сантехнику рамками (furniture.ts);
//   «Проёмы»   — модель находит вход; сверка правит типы проёмов геометрии (openings.ts);
//   «Геометрия» — своё компьютерное зрение: стены, двери, окна, контуры помещений (raster.ts).
//
// Агенты не знают друг о друге и работают параллельно; сборка (planFromRaster + furnitureFromBoxes)
// раздаёт подписи помещениям, выбирает масштаб, ставит мебель к стенам и уточняет типы по мебели.
// У каждого агента своя метрика на настоящих планах — eval/agents.ts.

import type { WallFurniture } from '../plan/model.js';
import { askFurniture, furnitureFromBoxes, typesFromFurniture, type VlmFurniture } from './furniture.js';
import { openingsAgent, reconcileOpenings, type VlmOpening } from './openings.js';
import { recognizeRaster, type RasterImage, type RasterOptions, type RasterResult } from './raster.js';
import {
  parseVlmJson, parseVlmTexts, planFromRaster, VLM_OCR_PROMPT, VLM_PROMPT, VLM_TEXTS_PROMPT,
  type RecognizedPlan, type RecognizeOptions, type VlmLabels,
} from './recognize.js';

/** Запрос к модели зрения: текст ответа. kind — имя запроса (для кеша и журнала). */
export type AskVlm = (prompt: string, kind: string) => Promise<string>;

/** Агент «Площади»: три запроса параллельно — помещения с типами, все надписи, надписи в помещениях. */
export async function areasAgent(ask: AskVlm): Promise<VlmLabels> {
  const [rich, all, inRooms] = await Promise.all([
    ask(VLM_PROMPT, 'rooms'),
    ask(VLM_TEXTS_PROMPT, 'ocr'),
    ask(VLM_OCR_PROMPT, 'ocr2'),
  ]);
  let labels: VlmLabels = { rooms: [], dimensions: [] };
  try { labels = parseVlmJson(rich); } catch { /* пустой ответ — обойдёмся надписями */ }
  return { ...labels, texts: [...parseVlmTexts(all), ...parseVlmTexts(inRooms)] };
}

/**
 * Агент «Мебель»: мебель и сантехника рамками (0–1000) — два запроса параллельно (общий и с приметами
 * символов), слитые вместе (docs/agents/furniture.md). Сбой — пустой список, план и без мебели.
 */
export async function furnitureAgent(ask: AskVlm): Promise<VlmFurniture[]> {
  try { return await askFurniture(ask); } catch { return []; }
}

/** Агент «Геометрия»: стены, проёмы, помещения в пикселях картинки. */
export function geometryAgent(img: RasterImage, opts: RasterOptions = {}): RasterResult {
  return recognizeRaster(img, opts);
}

export interface PipelineResult {
  plan: RecognizedPlan;
  /** Мебель с плана (до проверки помещений пользователем). */
  furniture: WallFurniture[];
  /** Сырые ответы агентов — для отладки и метрик. */
  labels: VlmLabels | null;
  items: VlmFurniture[];
  raster: RasterResult;
  /** Время агентов, с. */
  seconds: { areas: number; furniture: number; openings: number; geometry: number; total: number };
  /** Модель не участвовала — почему. */
  vlmSkipped?: string;
}

export interface PipelineOptions extends RecognizeOptions {
  walls?: RasterOptions['walls'];
  hint?: RasterOptions['hint'];
  /** Ход работы агентов — для строки статуса. */
  onProgress?: (agent: 'areas' | 'furniture' | 'openings' | 'geometry' | 'assembly', state: 'start' | 'done') => void;
}

/**
 * Четыре агента параллельно и сборка. ask = null — без модели (только геометрия, масштаб по дверям).
 * План — в мм от левого верхнего угла картинки; мебель привязана к стенам и сдвиг плана переживает.
 */
export async function recognizePlan(img: RasterImage, ask: AskVlm | null, opts: PipelineOptions = {}): Promise<PipelineResult> {
  const t0 = performance.now();
  const sec = (t: number) => (performance.now() - t) / 1000;
  const p = opts.onProgress ?? (() => {});
  let vlmSkipped: string | undefined;
  const timed = async <T>(agent: 'areas' | 'furniture' | 'openings', run: () => Promise<T>): Promise<{ v: T | null; s: number }> => {
    const t = performance.now();
    p(agent, 'start');
    try {
      const v = await run();
      p(agent, 'done');
      return { v, s: sec(t) };
    } catch (e) {
      vlmSkipped ??= e instanceof Error ? e.message : String(e);
      p(agent, 'done');
      return { v: null, s: sec(t) };
    }
  };
  // Модель — параллельно с геометрией (геометрия синхронная, запросы уже ушли).
  const areasP = ask ? timed('areas', () => areasAgent(ask)) : Promise.resolve({ v: null, s: 0 });
  const furnP = ask ? timed('furniture', () => furnitureAgent(ask)) : Promise.resolve({ v: [] as VlmFurniture[], s: 0 });
  const openP = ask ? timed('openings', () => openingsAgent(ask)) : Promise.resolve({ v: [] as VlmOpening[], s: 0 });
  p('geometry', 'start');
  await new Promise((r) => setTimeout(r, 0));
  const tg = performance.now();
  const raster = geometryAgent(img, { walls: opts.walls, hint: opts.hint });
  const geometry = sec(tg);
  p('geometry', 'done');
  const [areas, furn, open] = await Promise.all([areasP, furnP, openP]);

  p('assembly', 'start');
  let plan = planFromRaster(raster, areas.v, opts);
  const s = plan.mmPerPx;
  const frame = { x0: 0, y0: 0, widthMm: raster.width * s, heightMm: raster.height * s };
  const items = furn.v ?? [];
  const furniture = furnitureFromBoxes(plan.rooms, items, frame);
  plan.rooms = typesFromFurniture(plan.rooms, furniture, plan.guessed ?? []);
  // Проёмы — после типов помещений: правило «вход в жилую комнату — окно или балконная дверь».
  // Без модели сверка тоже полезна (рамок нет, правила по типам работают).
  plan = reconcileOpenings(plan, open.v ?? [], frame);
  p('assembly', 'done');
  return {
    plan, furniture, labels: areas.v, items, raster, vlmSkipped,
    seconds: { areas: areas.s, furniture: furn.s, openings: open.s, geometry, total: sec(t0) },
  };
}
