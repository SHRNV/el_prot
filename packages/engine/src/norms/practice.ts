// Профили практики поверх норм. Профиль задаёт значения по умолчанию;
// нормы (tables.ts) остаются нижней границей — профиль может быть только строже.
// Источники правил — docs/PRACTICE.md.

import type { BreakerCurve, CircuitKind } from '../model.js';
import type { Section } from './tables.js';

/** Типовые выделенные линии, для которых профиль фиксирует кабель и автомат. */
export type PracticeLine = 'oven' | 'hob' | 'instant-water-heater' | 'ac' | 'loggia';

export interface PracticeProfile {
  id: string;
  name: string;
  /** Характеристика автомата по умолчанию для типа линии. */
  curve: Record<CircuitKind, BreakerCurve>;
  /** Наибольший автомат для сечения. Сечения без записи — только по таблицам ГОСТ. */
  maxBreakerForSection: Partial<Record<Section, number>>;
  /** Стандартные линии: сечение и автомат. */
  lines: Partial<Record<PracticeLine, { sectionMm2: Section; ratingA: number; maxPowerW?: number; ref: string }>>;
  ref?: string;
}

/** Только нормы, без практических ограничений. */
export const NORMS_ONLY: PracticeProfile = {
  id: 'norms',
  name: 'Только нормы (ГОСТ Р 50571, ПУЭ)',
  curve: { lighting: 'C', sockets: 'C', dedicated: 'C' },
  maxBreakerForSection: {},
  lines: {},
};

/** Практика монтажа: сечения и автоматы с запасом поверх норм. */
export const PRACTICE: PracticeProfile = {
  id: 'practice',
  name: 'Практика монтажа',
  // розетки — B, свет — B или C, силовые и кондиционеры — C, D в квартире не применять.
  curve: { lighting: 'C', sockets: 'B', dedicated: 'C' },
  // 1,5 — 10 А; 2,5 — 16 А; 4 — 20 А; 6 — 32 А; «больше не надо и меньше тоже».
  maxBreakerForSection: { 1.5: 10, 2.5: 16, 4: 20, 6: 32 },
  lines: {
    oven: { sectionMm2: 4, ratingA: 20, maxPowerW: 6000, ref: 'практика монтажа' },
    hob: { sectionMm2: 6, ratingA: 32, maxPowerW: 6000, ref: 'практика монтажа' },
    'instant-water-heater': { sectionMm2: 6, ratingA: 32, ref: 'практика монтажа' },
    ac: { sectionMm2: 2.5, ratingA: 16, ref: 'практика монтажа' },
    loggia: { sectionMm2: 2.5, ratingA: 16, ref: 'практика монтажа: лоджия — одна линия на всё' },
  },
  ref: 'docs/PRACTICE.md',
};

export const DEFAULT_PROFILE = PRACTICE;
