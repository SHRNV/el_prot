// Правила расстановки точек по практике монтажа. Все размеры — мм.
// Высоты — от чистового пола до центра точки.
// Источники по пунктам — docs/PRACTICE.md, раздел 5.

/** Шаг модульной рамки (центр к центру соседних подрозетников). */
export const FRAME_STEP_MM = 71;

export const RULES = {
  /** Выключатель: высота не зависит от роста. */
  switchHeight: 900,
  /** От чернового края проёма до центра первого модуля. */
  switchFromOpening: 150,
  /** Выключатели над изголовьем кровати. */
  headboardSwitchHeight: 1200,
  /** Розетки и выключатели над прикроватными тумбами. */
  bedsideHeight: 700,
  /** Вывод под прикроватный светильник. */
  bedLampHeight: 1000,
  bedLampFromCenter: 600,
  /** Стандартная высота столешницы, от которой отсчитываются розетки над ней. */
  standardCountertop: 900,
  /** Розетки над стандартной столешницей. */
  countertopSocketHeight: 1100,
  /** Розетки под ТВ-тумбой — ниже её верха. */
  belowStandTop: 100,
  /** Минимальный канал между точками за ТВ и под тумбой. */
  tvChannelMinDiameter: 40,
  /** Ближайшая к стене гофра на потолке. */
  conduitFromWallMin: 150,
  conduitFromWallRecommended: 200,
  /** Микроволновка в колонне. */
  microwaveHeight: 1100,
} as const;

export type MattressWidth = 1600 | 1800;
export type BedReference = 'window-wall' | 'wardrobe-wall';

/** Половина кровати: (матрас + 100 мм рамы) / 2. */
export function halfBed(mattress: number): number {
  return (mattress + 100) / 2;
}

/**
 * Расстояние от опорной стены до оси кровати.
 * От стены с окном: фальш-стена 150 + шторы 150 + тумба 500 + половина кровати.
 * От стены со шкафом: шкаф 600 + проход 500 + тумба 500 + половина кровати.
 */
export function bedCenterOffset(
  mattress: number,
  from: BedReference,
  parts: Partial<{ falseWall: number; curtains: number; nightstand: number; wardrobe: number; passage: number }> = {},
): number {
  const nightstand = parts.nightstand ?? 500;
  if (from === 'window-wall') return (parts.falseWall ?? 150) + (parts.curtains ?? 150) + nightstand + halfBed(mattress);
  return (parts.wardrobe ?? 600) + (parts.passage ?? 500) + nightstand + halfBed(mattress);
}

export type PointKind =
  | 'switch' | 'pass-switch' | 'cross-switch' | 'socket' | 'usb-socket' | 'socket-ip44' | 'power-outlet'
  | 'lamp-outlet' | 'ceiling-light' | 'tv' | 'utp' | 'blank' | 'cable-outlet' | 'thermostat' | 'intercom';

export interface WallPoint {
  kind: PointKind;
  /** Смещение по стене от оси привязки (центр кровати, край проёма и т.п.), мм. */
  offsetMm: number;
  heightMm: number;
  label: string;
}

/**
 * Точки у кровати относительно её оси.
 * Обычное изголовье: 3 выключателя по центру на 1200 (средний — проходной основного света)
 * и выводы под светильники ±600 на 1000.
 * Высокое изголовье: над каждой тумбой — выключатель подсветки, проходной, 2 розетки на 700.
 */
export function bedPoints(mattress: number, highHeadboard: boolean): WallPoint[] {
  const pts: WallPoint[] = [];
  const lampX = RULES.bedLampFromCenter;
  pts.push({ kind: 'lamp-outlet', offsetMm: -lampX, heightMm: RULES.bedLampHeight, label: 'Ночной светильник слева' });
  pts.push({ kind: 'lamp-outlet', offsetMm: lampX, heightMm: RULES.bedLampHeight, label: 'Ночной светильник справа' });

  // Центр тумбы = половина кровати + половина тумбы 500: 1100 для 160, 1200 для 180.
  const standX = halfBed(mattress) + 250;
  for (const side of [-1, 1] as const) {
    const name = side < 0 ? 'слева' : 'справа';
    const base = side * standX;
    if (highHeadboard) {
      // Слева направо: выключатель подсветки, проходной основного света, розетки.
      const order: [PointKind, string][] = side < 0
        ? [['switch', `Подсветка ${name}`], ['pass-switch', 'Основной свет (проходной)'], ['socket', 'Розетка'], ['usb-socket', 'Розетка с USB']]
        : [['usb-socket', 'Розетка с USB'], ['socket', 'Розетка'], ['pass-switch', 'Основной свет (проходной)'], ['switch', `Подсветка ${name}`]];
      order.forEach(([kind, label], i) => {
        pts.push({ kind, offsetMm: base + (i - 1.5) * FRAME_STEP_MM, heightMm: RULES.bedsideHeight, label: `${label}, тумба ${name}` });
      });
    } else {
      pts.push({ kind: 'socket', offsetMm: base - FRAME_STEP_MM / 2, heightMm: RULES.bedsideHeight, label: `Розетка, тумба ${name}` });
      pts.push({ kind: 'usb-socket', offsetMm: base + FRAME_STEP_MM / 2, heightMm: RULES.bedsideHeight, label: `Розетка с USB, тумба ${name}` });
    }
  }
  if (!highHeadboard) {
    pts.push({ kind: 'switch', offsetMm: -FRAME_STEP_MM, heightMm: RULES.headboardSwitchHeight, label: 'Подсветка слева' });
    pts.push({ kind: 'pass-switch', offsetMm: 0, heightMm: RULES.headboardSwitchHeight, label: 'Основной свет (проходной)' });
    pts.push({ kind: 'switch', offsetMm: FRAME_STEP_MM, heightMm: RULES.headboardSwitchHeight, label: 'Подсветка справа' });
  }
  return pts;
}

/**
 * Блок у проёма: первый модуль в 150 мм от чернового края, следующие — с шагом рамки,
 * все на 900 мм. `direction` — в какую сторону от проёма идёт блок (+1 / −1).
 */
export function openingBlock(kinds: PointKind[], direction: 1 | -1 = 1): WallPoint[] {
  return kinds.map((kind, i) => ({
    kind,
    offsetMm: direction * (RULES.switchFromOpening + i * FRAME_STEP_MM),
    heightMm: kind === 'thermostat' ? eyeLevel() : RULES.switchHeight,
    label: kind === 'thermostat' ? 'Терморегулятор (на одной оси с выключателем)' : 'Выключатель',
  }));
}

/** Розетки над столешницей: при нестандартной столешнице сдвигаются на ту же разницу. */
export function countertopSocketHeight(countertopMm: number = RULES.standardCountertop): number {
  return RULES.countertopSocketHeight + (countertopMm - RULES.standardCountertop);
}

/**
 * Уровень глаз для видеодомофона и терморегулятора.
 * Глаза ≈ 93 % роста — антропометрическое приближение.
 */
export function eyeLevel(heightCm = 175): number {
  return Math.round((heightCm * 10 * 0.93) / 10) * 10;
}

/** Что стоит в модуле рамки ТВ-зоны — для ведомости точек. */
const TV_LABELS: Partial<Record<PointKind, string>> = { socket: 'розетка', tv: 'ТВ-кабель', utp: 'витая пара', blank: 'пустой модуль' };

/**
 * ТВ-зона на стене с тумбой. Оси — от центра ТВ.
 * За ТВ: рамка 4 модуля — розетка, ТВ, витая пара, пустой (под канал).
 * Под тумбой: два блока по 4 — 5 розеток, ТВ, витая пара, пустой; правый блок точно под верхним.
 */
export function tvZone(tvCenterHeightMm: number, standTopMm: number): { points: WallPoint[]; channel: string } {
  const pts: WallPoint[] = [];
  const top: PointKind[] = ['socket', 'tv', 'utp', 'blank'];
  const start = -1.5 * FRAME_STEP_MM;
  top.forEach((k, i) => pts.push({ kind: k, offsetMm: start + i * FRAME_STEP_MM, heightMm: tvCenterHeightMm, label: `За ТВ: ${TV_LABELS[k]}` }));
  const lowH = standTopMm - RULES.belowStandTop;
  const right: PointKind[] = ['socket', 'tv', 'utp', 'blank'];
  const left: PointKind[] = ['socket', 'socket', 'socket', 'socket'];
  right.forEach((k, i) => pts.push({ kind: k, offsetMm: start + i * FRAME_STEP_MM, heightMm: lowH, label: `Под тумбой: ${TV_LABELS[k]}` }));
  left.forEach((k, i) => pts.push({ kind: k, offsetMm: start - 4 * FRAME_STEP_MM + i * FRAME_STEP_MM, heightMm: lowH, label: `Под тумбой: ${TV_LABELS[k]}` }));
  return { points: pts, channel: `Вертикальный канал ≥ Ø${RULES.tvChannelMinDiameter} мм между пустыми модулями` };
}

/** Схема управления светом из N точек: 2 проходных + (N−2) перекрёстных. */
export function multiPointSwitches(points: number): PointKind[] {
  if (points <= 1) return ['switch'];
  return ['pass-switch', ...Array.from({ length: points - 2 }, () => 'cross-switch' as const), 'pass-switch'];
}
