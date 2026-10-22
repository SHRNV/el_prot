// Табличные данные из норм. Все значения — медные жилы, ПВХ-изоляция (70 °C).
// Перед коммерческим запуском сверить с официальным текстом (см. docs/NORMS.md).

import type { InstallMethod } from '../model.js';

export const U0 = 230; // фазное напряжение, В (ГОСТ 29322-2014)
export const U_LINE = 400; // линейное напряжение, В

/** Ряд сечений, мм². */
export const SECTIONS = [1.5, 2.5, 4, 6, 10, 16, 25, 35] as const;
export type Section = (typeof SECTIONS)[number];

/** Ряд номиналов модульных автоматов, А. */
export const BREAKER_RATINGS = [6, 10, 13, 16, 20, 25, 32, 40, 50, 63, 80, 100] as const;

/** Ряд номиналов УЗО, А. */
export const RCD_RATINGS = [16, 25, 40, 63, 80, 100] as const;

/**
 * Допустимые длительные токи, А. ГОСТ Р 50571.5.52-2011, табл. B.52.2 (2 нагруженные жилы)
 * и B.52.4 (3 нагруженные жилы); медь, ПВХ; воздух 30 °C, земля 20 °C.
 * Индекс совпадает с SECTIONS.
 */
const AMPACITY: Record<InstallMethod, { 2: number[]; 3: number[] }> = {
  A1: { 2: [14.5, 19.5, 26, 34, 46, 61, 80, 99], 3: [13.5, 18, 24, 31, 42, 56, 73, 89] },
  B1: { 2: [17.5, 24, 32, 41, 57, 76, 101, 125], 3: [15.5, 21, 28, 36, 50, 68, 89, 110] },
  B2: { 2: [16.5, 23, 30, 38, 52, 69, 90, 111], 3: [15, 20, 27, 34, 46, 62, 80, 99] },
  C: { 2: [19.5, 27, 36, 46, 63, 85, 112, 138], 3: [17.5, 24, 32, 41, 57, 76, 96, 119] },
  D1: { 2: [22, 29, 37, 46, 60, 78, 99, 119], 3: [18, 24, 30, 38, 50, 64, 82, 98] },
};

export function baseAmpacity(section: Section, method: InstallMethod, loadedConductors: 2 | 3): number {
  const i = SECTIONS.indexOf(section);
  const v = AMPACITY[method][loadedConductors][i];
  if (v === undefined) throw new Error(`Нет данных для ${section} мм², ${method}`);
  return v;
}

/** Поправка на температуру воздуха, ПВХ. ГОСТ Р 50571.5.52, табл. B.52.14. */
const TEMP_AIR: [number, number][] = [
  [10, 1.22], [15, 1.17], [20, 1.12], [25, 1.06], [30, 1.0],
  [35, 0.94], [40, 0.87], [45, 0.79], [50, 0.71], [55, 0.61], [60, 0.5],
];

/** Поправка на температуру грунта, ПВХ. ГОСТ Р 50571.5.52, табл. B.52.15. */
const TEMP_GROUND: [number, number][] = [
  [10, 1.1], [15, 1.05], [20, 1.0], [25, 0.95], [30, 0.89], [35, 0.84], [40, 0.77],
];

export function temperatureFactor(ambientC: number, inGround: boolean): number {
  const table = inGround ? TEMP_GROUND : TEMP_AIR;
  // Берём ближайшую строку не ниже фактической температуры — в запас.
  for (const [t, k] of table) if (ambientC <= t) return k;
  return table[table.length - 1]![1];
}

/** Поправка на групповую прокладку (пучок, общая труба). ГОСТ Р 50571.5.52, табл. B.52.17, п. 1. */
const GROUPING = [1.0, 0.8, 0.7, 0.65, 0.6, 0.57, 0.54, 0.52, 0.5];

export function groupingFactor(circuits: number): number {
  if (circuits <= 1) return 1;
  if (circuits <= GROUPING.length) return GROUPING[circuits - 1]!;
  if (circuits <= 12) return 0.45;
  if (circuits <= 16) return 0.41;
  return 0.38;
}

/**
 * Удельное сопротивление меди при 70 °C, Ом·мм²/м (1,25 × ρ20).
 * ГОСТ Р 50571.5.52, прил. G.
 */
export const RHO_CU_70 = 0.0225;
/** Удельное индуктивное сопротивление кабеля, Ом/м. Там же. */
export const LAMBDA = 0.00008;

/** Допустимая потеря напряжения от ввода, %. ГОСТ Р 50571.5.52, прил. G, табл. G.52.1. */
export const VDROP_LIMIT_PCT = { lighting: 3, other: 5 } as const;

/** Кратность тока мгновенного расцепления (верхняя граница), × In. ГОСТ IEC 60898-1. */
export const INSTANT_TRIP_MULTIPLE = { B: 5, C: 10, D: 20 } as const;
