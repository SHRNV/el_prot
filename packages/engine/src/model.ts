// Общие типы движка.

import type { PracticeLine } from './norms/practice.js';

export type Phase = 'L1' | 'L2' | 'L3';

/**
 * Способ прокладки по ГОСТ Р 50571.5.52 (IEC 60364-5-52), табл. B.52.1.
 * A1 — в трубе в теплоизолированной стене (каркасный дом, минвата);
 * B1 — одножильные провода в трубе/коробе на стене;
 * B2 — многожильный кабель в трубе/коробе на стене;
 * C  — кабель открыто на стене или в штробе под штукатуркой (в кладке);
 * D1 — кабель в трубе в земле.
 */
export type InstallMethod = 'A1' | 'B1' | 'B2' | 'C' | 'D1';

export type BreakerCurve = 'B' | 'C' | 'D';

export type CircuitKind = 'lighting' | 'sockets' | 'dedicated';

/** Условия среды по месту потребителя. */
export type Environment = 'dry' | 'wet' | 'outdoor';

export type RcdType = 'AC' | 'A';

export interface LoadInput {
  name: string;
  powerW: number;
  /** По умолчанию 1 (активная нагрузка). */
  cosPhi?: number;
  /** Коэффициент спроса 0..1. По умолчанию 1. */
  demandFactor?: number;
  quantity?: number;
  /** Пусковые токи (двигатель, компрессор), нужна характеристика C/D. */
  inrush?: boolean;
}

export interface CircuitInput {
  id: string;
  name: string;
  kind: CircuitKind;
  phases?: 1 | 3;
  loads: LoadInput[];
  /** Длина трассы от щита до самой дальней точки, м. */
  lengthM: number;
  install: InstallMethod;
  /** Помещение: при трёхфазном вводе все линии одного помещения — на одной фазе (практика монтажа). */
  room?: string;
  /** Сколько цепей проложено вместе (общая труба, лоток, пучок). По умолчанию 1. */
  bundled?: number;
  /** Температура среды, °C. По умолчанию 30 (воздух) или 20 (земля). */
  ambientC?: number;
  environment?: Environment;
  /** Типовая линия профиля практики (духовка, варочная и т.п.) — фиксирует кабель и автомат. */
  practiceLine?: PracticeLine;
  /** Выделенная линия заканчивается розеткой 16 А (стиралка, посудомойка), а не выводом кабеля. */
  viaSocket?: boolean;
  /** Устройство защиты от дугового пробоя (УЗДП) на линии. */
  afdd?: boolean;
  /** Требует собственного дифавтомата (стиралка, бойлер, улица и т.п.). */
  ownRcd?: boolean;
  rcdType?: RcdType;
  /** Принудительно задать характеристику автомата. */
  curve?: BreakerCurve;
}

export type NoteLevel = 'info' | 'warn' | 'error';

export interface Note {
  level: NoteLevel;
  text: string;
  /** Ссылка на норму или источник правила. */
  ref?: string;
}
