// Распознавание геометрии планировки по картинке (скан БТИ, план застройщика, скриншот PDF).
// Без нейросетей: морфология на бинарных масках. Координаты результата — пиксели картинки.
//
// 1. Бинаризация по Оцу.
// 2. Толщина стен — по длинам тёмных серий по строкам и столбцам.
// 3. «Открытие» квадратом ~0,6 толщины стены убирает тонкие линии: текст, мебель, размеры, дуги дверей.
// 4. Закрытие проёмов вдоль стен (горизонтальное и вертикальное) — двери; закрытые пиксели = проёмы.
// 5. «Снаружи» — заливка от края картинки по всем чернилам (тонкие линии окон её останавливают).
// 6. Помещения — связные светлые области не снаружи; ниши окон срезаются открытием маски помещения.
// 7. Контур помещения — по клеткам, с выравниванием координат под прямые углы.

import type { Pt } from '../plan/model.js';

export interface RasterImage {
  width: number;
  height: number;
  /** RGBA, как у ImageData. */
  data: Uint8ClampedArray | Uint8Array;
}

export interface RasterOpening {
  kind: 'door' | 'window' | 'entrance';
  /** Центр проёма, пиксели. */
  at: Pt;
  /** Ширина проёма вдоль стены, пиксели; 0 — неизвестна (дверь по засечке). */
  widthPx: number;
  /** Ориентация стены. */
  horizontal: boolean;
  /** Индексы помещений по сторонам (для окна и входа — одно). */
  rooms: number[];
}

export interface RasterResult {
  rooms: { polygon: Pt[]; areaPx: number; center: Pt }[];
  openings: RasterOpening[];
  wallThicknessPx: number;
  /** Толщина самых тонких стен (перегородок). */
  thinWallPx: number;
  /** Стены были нарисованы контуром (две линии) и залиты при распознавании. */
  outlined: boolean;
  /**
   * Найденный перекос, градусы. Координаты результата — в выровненной картинке: она повёрнута
   * вокруг центра на этот угол (по часовой при оси Y вниз).
   */
  skewDeg: number;
  /** Маска стен с перемычками проёмов (для отладки и подсветки). */
  walls: Uint8Array;
  /** Улица: заливка от края картинки (для отладки). */
  outside: Uint8Array;
  /** Перемычки дверных проёмов (для отладки). */
  doorBridges: Uint8Array;
  /** Номер помещения для каждого пикселя (−1 — не помещение); для слияния кусков. */
  roomMap: Int32Array;
  /** Все линии, включая бледные (пунктир зон), — свидетельство для разреза помещения. */
  lines: Uint8Array;
  /** Полосы стен из подсказки модели (для отладки): 1 — приняты, 2 — отвергнуты. */
  hintBands?: Uint8Array;
  /** Перемычки окон и входа (для отладки). */
  envelope: Uint8Array;
  width: number;
  height: number;
}

export interface RasterOptions {
  /** Максимальная ширина дверного проёма в толщинах стены. По умолчанию 7. */
  doorGapWalls?: number;
  /**
   * Как нарисованы стены: auto — по толщине штрихов; lines — принудительно «две линии» (тонкие стены,
   * а толстые штрихи на плане — пунктир, штриховка, текст); solid — принудительно залитые.
   */
  walls?: 'auto' | 'lines' | 'solid';
  /** Выравнивать перекос скана (по умолчанию да). */
  deskew?: boolean;
  /** Минимальная площадь помещения в квадратах толщины перегородки. По умолчанию 25. */
  minRoomWalls2?: number;
  /**
   * Подсказка обученной модели сегментации (той же величины, что картинка, 0/1 на пиксель): где она
   * видит стены, окна и двери. Своё зрение остаётся главным — подсказка лишь дополняет его там,
   * где линии на плане есть, а стены по ним не собрались (остеклённые стены, двери без засечек).
   */
  hint?: { walls: Uint8Array; windows: Uint8Array; doors: Uint8Array };
}

type Mask = Uint8Array;

/**
 * Толщина самых тонких стен по брускам: серии поперёк только у штрихов длиной от L вдоль
 * (буквы и значки короче), гистограмма по массе пикселей; самый тонкий пик от 3 пикселей с массой
 * от 5 % наибольшего (тонкие перегородки весят мало, но толще линий текста и мебели). 0 — не нашлось.
 */
function barThickness(ink: Mask, W: number, H: number): number {
  const L = Math.max(20, Math.round(Math.max(W, H) * 0.03));
  const vert = dilate(erode(ink, W, H, 1, L), W, H, 1, L);
  const hor = dilate(erode(ink, W, H, L, 1), W, H, L, 1);
  const MAX = 150;
  const hist = new Float64Array(MAX + 2);
  const add = (n: number) => { if (n >= 1 && n <= MAX) hist[n]! += n; };
  for (let y = 0; y < H; y++) { let run = 0; for (let x = 0; x < W; x++) { if (vert[y * W + x]) run++; else { add(run); run = 0; } } add(run); }
  for (let x = 0; x < W; x++) { let run = 0; for (let y = 0; y < H; y++) { if (hor[y * W + x]) run++; else { add(run); run = 0; } } add(run); }
  let best = 0;
  for (let n = 1; n <= MAX; n++) best = Math.max(best, hist[n]!);
  for (let n = 3; n <= MAX; n++) {
    const v = hist[n]!;
    if (v >= best * 0.05 && v >= hist[n - 1]! && v >= hist[n + 1]!) return n;
  }
  return 0;
}

export function recognizeRaster(img: RasterImage, opts: RasterOptions = {}): RasterResult {
  const { width: W, height: H } = img;
  const gray = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const r = img.data[i * 4]!;
    const g = img.data[i * 4 + 1]!;
    const b = img.data[i * 4 + 2]!;
    const a = img.data[i * 4 + 3]!;
    // Прозрачный фон считаем белым.
    const v = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[i] = Math.round(255 - (a / 255) * (255 - v));
  }

  const t = otsu(gray);
  let ink: Mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) ink[i] = gray[i]! < t ? 1 : 0;
  // Перекос скана: выравниваем, дальше всё — в выровненной картинке (поворот вокруг центра).
  const skewDeg = opts.deskew === false ? 0 : estimateSkew(ink, W, H);
  let aligned: Uint8Array = gray;
  if (Math.abs(skewDeg) >= 0.1) {
    aligned = rotateGray(gray, W, H, skewDeg);
    for (let i = 0; i < W * H; i++) ink[i] = aligned[i]! < t ? 1 : 0;
  }
  // Бледные тонкие линии (рамы окон на сканах) — мягкий порог: всё заметно темнее бумаги.
  const faint: Mask = new Uint8Array(W * H);
  const faintT = (t + 2 * paperLevel(aligned)) / 3;
  for (let i = 0; i < W * H; i++) faint[i] = aligned[i]! < faintT ? 1 : 0;

  // Толщины: самые тонкие стены (перегородки) и самые толстые (наружные).
  let { thin: Tmin, thick: Tmax } = wallThickness(ink, W, H);
  // Стены контуром (две линии, иногда со штриховкой — БТИ): толстых серий нет. Заливаем узкие
  // замкнутые области между линиями — полосы стен и ячейки штриховки; широкие (помещения) остаются.
  let outlined = false;
  const wallMode = opts.walls ?? 'auto';
  // Толстые «стены» бывают и у контурного плана — жирные цифры подписей. Тогда парные бледные линии
  // заметно толще: стены нарисованы контуром.
  const outlineByPairs = () => {
    // Залитые стены — сеть через весь план; жирный текст — пятна. Размах самого большого толстого
    // пятна относительно чертежа.
    const k0 = Math.max(2, Math.round(Tmax * 0.6));
    const thick = dilate(erode(ink, W, H, k0, k0), W, H, k0, k0);
    const { labels, count } = components(thick, W, H);
    const bb = bboxes(labels, count, W);
    let span = 0;
    let ix0 = W, iy0 = H, ix1 = 0, iy1 = 0;
    for (let i = 0; i < W * H; i++) if (ink[i]) { const x = i % W; const y = (i / W) | 0; if (x < ix0) ix0 = x; if (x > ix1) ix1 = x; if (y < iy0) iy0 = y; if (y > iy1) iy1 = y; }
    const diag = Math.hypot(ix1 - ix0, iy1 - iy0) || 1;
    for (const b of bb) if (b) span = Math.max(span, Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / diag);
    if (span >= 0.15) return false;
    const fp = fillParallel(faint, W, H);
    return !!fp && Math.max(...fp.peaks) >= 2.5 * Tmax;
  };
  const lineMode = wallMode === 'lines' || (wallMode === 'auto' && (Tmax <= 4 || (Tmax <= 16 && outlineByPairs())));
  // Исходные линии (для засечек дверей на планах со стенами в две линии).
  let lineInk: Mask | null = null;
  const closeHatch = () => {
    // Штриховка: закрытие маленьким квадратом сплавляет штрихи в сплошную стену.
    for (const c of [3, 5, 7, 9]) {
      const closed = erode(dilate(ink, W, H, c, c), W, H, c, c);
      const t2 = wallThickness(closed, W, H);
      if (t2.thick >= Math.max(8, 2.5 * c)) {
        ink = closed;
        ({ thin: Tmin, thick: Tmax } = t2);
        outlined = true;
        return;
      }
    }
  };
  // Штриховка БТИ — много однопиксельных диагоналей (у остальных стилей их доли процента).
  if (lineMode && diagonalShare(ink, W, H) >= 0.04) closeHatch();
  if (lineMode && !outlined) {
    // Стены двумя линиями: заливаем полосы между парами длинных параллельных линий; если пар
    // не нашлось — замкнутые узкие полосы. Линии тонкие и сглаженные — по жёсткому порогу они
    // рвутся (контур стены «течёт» в помещение), поэтому берём мягкий: всё заметно темнее бумаги.
    // Но на фото мягкий порог ловит фактуру бумаги — берём его, только если он находит заметно более
    // толстые стены, чем жёсткий (наружные стены из бледных линий).
    const hard = fillParallel(ink, W, H);
    const soft = fillParallel(faint, W, H);
    const useSoft = !!soft && (!hard || Math.max(...soft.peaks) >= 1.5 * Math.max(...hard.peaks));
    if (useSoft) ink = faint.slice();
    const fp = useSoft ? soft : hard;
    const filled = fp?.walls ?? fillBands(ink, W, H);
    if (filled) {
      const t2 = wallThickness(filled, W, H);
      if (t2.thick > 4) {
        lineInk = ink;
        ink = filled;
        ({ thin: Tmin, thick: Tmax } = t2);
        outlined = true;
      }
    }
  }
  if (lineMode && !outlined) closeHatch();
  // Ядро открытия — от толщины перегородок. Тонкий пик Tmin по всем сериям обычно даёт текст и линии
  // мебели (3–4 пикс.), и тогда 2-пиксельные размерные линии и контуры мебели выживают и режут помещения.
  // Толщина по длинным брускам надёжнее; у контурных стен (залиты при распознавании) — прежняя.
  const Tbar = outlined ? 0 : barThickness(ink, W, H);
  const k = Math.max(2, Math.round((Tbar > Tmin && Tbar < Tmax ? Tbar : Tmin) * 0.6));
  const opened = dilate(erode(ink, W, H, k, k), W, H, k, k);
  // Стены здания — одна связная сеть; мелкие пятна (буквы, засечки размеров, мебель) отбрасываем.
  // Но кусок стены между дверью и окном тоже обособлен — его держим по форме: длинный брусок толщиной в стену.
  const walls = keepLarge(opened, W, H, 0.03, Tmax);
  // Пунктирные границы (зоны без стены у застройщика, перегородки на планах БТИ) — тонкая стена.
  {
    // Бледный тонкий пунктир (застройщики) — по мягкой маске; жирный (БТИ) — по обычной: на мягкой
    // сглаженные промежутки между штрихами сливаются.
    const dash = dashedLines(faint, walls, W, H, Tmax);
    const dash2 = dashedLines(ink, walls, W, H, Tmax);
    for (let i = 0; i < W * H; i++) if (dash2[i]) dash[i] = 1;
    const t = Math.max(2, Math.round(Tmin * 0.6));
    const thick = dilate(dash, W, H, t, t);
    for (let i = 0; i < W * H; i++) if (thick[i]) walls[i] = 1;
  }

  // Подсказка модели сегментации: её стены рыхлые и толще настоящих, поэтому сами по себе не берём —
  // только линии плана внутри них, сплавленные в сплошную стену (остеклённая стена, стена контуром,
  // которую парное заполнение не собрало). Двери модели — перемычки там, где своих нет.
  let hintDoors: Mask | null = null;
  let hintBands: Uint8Array | undefined;
  // Проёмы ищем по своим стенам: торцы полос из подсказки (окна, ставшие стеной) дали бы ложные
  // перемычки через комнату.
  const own = opts.hint ? walls.slice() : walls;
  if (opts.hint && opts.hint.walls.length === W * H) {
    const rot = (m: Mask): Mask => {
      if (Math.abs(skewDeg) < 0.1) return m;
      const g = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) g[i] = m[i] ? 0 : 255;
      const r = rotateGray(g, W, H, skewDeg);
      const o: Mask = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) o[i] = r[i]! < 128 ? 1 : 0;
      return o;
    };
    const hw = rot(opts.hint.walls);
    const hwin = rot(opts.hint.windows);
    const zone: Mask = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) zone[i] = hw[i] || hwin[i] ? 1 : 0;
    const near = dilate(zone, W, H, 3, 3);
    const lines: Mask = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) lines[i] = faint[i] && near[i] ? 1 : 0;
    const c = Math.max(3, Math.round(Tmax * 1.2));
    const fused = erode(dilate(lines, W, H, c, c), W, H, c, c);
    // Одиночная линия (край шкафа, ванны у стены) закрытием не толстеет — открытие в толщину
    // перегородки её убирает; пара линий стены, сплавленная в полосу, остаётся.
    const o = Math.max(3, Math.round(Math.max(Tmin, 4) * 0.8));
    const solid = keepLong(dilate(erode(fused, W, H, o, o), W, H, o, o), W, H, Math.max(4 * Tmax, 20));
    // Берём только перемычки между своими стенами: оба конца полосы упираются в стену. Обводы кровати,
    // стола, шкафа посреди комнаты модель тоже принимает за стены — у них свободен хотя бы один конец.
    const add: Mask = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) add[i] = solid[i] && zone[i] && !walls[i] ? 1 : 0;
    const ac = components(add, W, H);
    const ab = bboxes(ac.labels, ac.count, W);
    const hasWall = (x0: number, y0: number, x1: number, y1: number): boolean => {
      for (let y = Math.max(0, y0); y <= Math.min(H - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) if (walls[y * W + x]) return true;
      return false;
    };
    const keep = new Uint8Array(ac.count + 1);
    const r = Math.max(3, Math.round(Tmax * 0.5));
    // Принятая полоса сама становится опорой: остеклённые стены сходятся углом (несколько проходов).
    for (let pass = 0; pass < 4; pass++) {
      let added = false;
      for (let c = 1; c <= ac.count; c++) {
        const b = ab[c];
        if (!b || keep[c]) continue;
        const horiz = b.x1 - b.x0 >= b.y1 - b.y0;
        const ok = horiz
          ? hasWall(b.x0 - r, b.y0, b.x0 + r, b.y1) && hasWall(b.x1 - r, b.y0, b.x1 + r, b.y1)
          : hasWall(b.x0, b.y0 - r, b.x1, b.y0 + r) && hasWall(b.x0, b.y1 - r, b.x1, b.y1 + r);
        if (ok) { keep[c] = 1; added = true; }
      }
      if (!added) break;
      for (let i = 0; i < W * H; i++) if (keep[ac.labels[i]!]) walls[i] = 1;
    }
    hintBands = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) if (ac.labels[i]) hintBands[i] = keep[ac.labels[i]!] ? 1 : 2;
    hintDoors = rot(opts.hint.doors);
  }

  // Двери: перемычки вдоль стен. Окна и вход — такие же перемычки, но шире: только для отсечения улицы.
  // Засечки дверей (БТИ). Если они есть, двери берём по ним, а перемычку с торцом только с одной
  // стороны не ставим: на таких планах она режет помещения от торцов перегородок.
  const ticks = lineInk ? findTicks(lineInk, walls, W, H, Tmax) : [];
  // Между двумя торцами перегородок — и широкий проход (арка кухни-гостиной): граница помещений, но не дверь.
  const doorGap = Math.max(4, Math.round(Tmax * (opts.doorGapWalls ?? 5)));
  const doors = bridges(own, W, H, doorGap, Tmax * 1.6, Tmin, ticks.length < 2, Math.round(doorGap * 2.2));
  if (hintDoors) for (let i = 0; i < W * H; i++) if (hintDoors[i] && !walls[i]) doors[i] = 1;
  const envelope = bridges(own, W, H, Math.round(Tmax * 14), Tmax * 1.6, Tmin, true);
  const walls2: Mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) walls2[i] = walls[i] || doors[i] ? 1 : 0;

  // Снаружи: заливка от края по стенам с перемычками. Тонкие линии её не держат — иначе карманы
  // между размерными и выносными линиями оказались бы «внутри» и слились с помещениями через окна.
  const barrier: Mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) barrier[i] = walls2[i] || envelope[i] ? 1 : 0;
  const outside = floodFromBorder(barrier, W, H);
  // Перемычки окон и входа — только те, что граничат с улицей; внутренние длинные перемычки
  // (поперёк холла между торцами) помещения не делят.
  const ext = touching(envelope, outside, W, H);

  // Помещения: связные области внутри, не стены. Тонкие линии (мебель, текст) — часть помещения.
  const free: Mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) free[i] = !walls2[i] && !ext[i] && !outside[i] ? 1 : 0;
  const { labels, count } = components(free, W, H);
  const box = bboxes(labels, count, W);
  const minArea = Math.max((opts.minRoomWalls2 ?? 25) * Tmin * Tmin, 2 * Tmax * Tmax);
  const rooms: RasterResult['rooms'] = [];
  const roomOf = new Int32Array(count + 1).fill(-1);
  for (let c = 1; c <= count; c++) {
    const b = box[c]!;
    if (b.n < minArea) continue;
    if (b.x0 === 0 || b.y0 === 0 || b.x1 === W - 1 || b.y1 === H - 1) continue;
    const bw = b.x1 - b.x0 + 1;
    const bh = b.y1 - b.y0 + 1;
    let m: Mask = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) m[y * bw + x] = labels[(y + b.y0) * W + x + b.x0] === c ? 1 : 0;
    // Узкие отростки (щели у проёмов, хвосты линий) срезаем открытием.
    const o = Math.max(3, Math.round(Tmin * 1.5));
    m = dilate(erode(m, bw, bh, o, o), bw, bh, o, o);
    let poly = traceOrthogonal(m, bw, bh, Math.max(1, Math.round(Tmin / 2)), Tmin * 0.9);
    // Неглубокие выступы (ниши окон в толще наружной стены) — убираем.
    poly = removeShallowSteps(poly, Tmax * 1.3);
    if (poly.length < 4) continue;
    // Щель уже самой толстой стены — пустота внутри стены (у стены лоджии, у шахты), не помещение.
    {
      const xs = poly.map((p) => p.x);
      const ys = poly.map((p) => p.y);
      if (Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < Tmax * 0.9) continue;
    }
    const shifted = poly.map((p) => ({ x: p.x + b.x0, y: p.y + b.y0 }));
    const cx = shifted.reduce((s, p) => s + p.x, 0) / shifted.length;
    const cy = shifted.reduce((s, p) => s + p.y, 0) / shifted.length;
    roomOf[c] = rooms.length;
    rooms.push({ polygon: shifted, areaPx: b.n, center: { x: cx, y: cy } });
  }

  // Проёмы: все перемычки. Что по сторонам — два помещения (дверь) или помещение и улица
  // (окно, если поперёк проёма идут линии рамы, иначе вход).
  const gapMask: Mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) gapMask[i] = (doors[i] || ext[i]) && !walls[i] ? 1 : 0;
  const gc = components(gapMask, W, H);
  const openings: RasterOpening[] = [];
  const OUT = -2;
  const probe = (x: number, y: number, dx: number, dy: number): number => {
    for (let s = 0; s < Tmax * 3; s++, x += dx, y += dy) {
      if (x < 0 || y < 0 || x >= W || y >= H) return OUT;
      const i = y * W + x;
      if (outside[i]) return OUT;
      if (labels[i]) return roomOf[labels[i]!]!;
    }
    return -1;
  };
  // Перемычка l в рамке b → проём (outerOnly — только окно с рамой).
  const consider = (l: number, b: Box, outerOnly: boolean) => {
    const w = b.x1 - b.x0 + 1;
    const h = b.y1 - b.y0 + 1;
    const horizontal = w >= h;
    const len = Math.max(w, h);
    // Стороны: пробы в трёх точках вдоль проёма, по большинству.
    const sideA: number[] = [];
    const sideB: number[] = [];
    for (const f of [0.3, 0.5, 0.7]) {
      if (horizontal) {
        const x = Math.round(b.x0 + f * (w - 1));
        sideA.push(probe(x, b.y0 - 1, 0, -1));
        sideB.push(probe(x, b.y1 + 1, 0, 1));
      } else {
        const y = Math.round(b.y0 + f * (h - 1));
        sideA.push(probe(b.x0 - 1, y, -1, 0));
        sideB.push(probe(b.x1 + 1, y, 1, 0));
      }
    }
    const ra = mode(sideA);
    const rb = mode(sideB);
    // Линии рамы: ряд вдоль проёма, почти целиком из чернил.
    let lines = 0;
    const along = horizontal ? w : h;
    // Крайние ряды перемычки у залитых стен — сглаженный край стены, а не рама.
    const e0 = outlined ? 0 : 1;
    for (let t = (horizontal ? b.y0 : b.x0) + e0; t <= (horizontal ? b.y1 : b.x1) - e0; t++) {
      let n = 0;
      for (let u = horizontal ? b.x0 : b.y0; u <= (horizontal ? b.x1 : b.y1); u++) {
        const i = horizontal ? t * W + u : u * W + t;
        if (gc.labels[i] === l && faint[i]) n++;
      }
      if (n >= along * 0.6) lines++;
    }
    const at = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
    if (ra >= 0 && rb >= 0 && ra !== rb) { if (len <= doorGap && !outerOnly) openings.push({ kind: 'door', at, widthPx: len, horizontal, rooms: [ra, rb] }); }
    else if (((ra >= 0 && rb === OUT) || (rb >= 0 && ra === OUT)) && (lines > 0 || !outerOnly)) {
      const room = Math.max(ra, rb);
      // Блок «окно + балконная дверь»: стекло только на части длины, у одного края его нет — там дверь.
      // Делим на окно и дверь без рамы (вход; в балконную дверь её превращает сверка проёмов).
      if (lines > 0) {
        const glass: boolean[] = [];
        for (let u = horizontal ? b.x0 : b.y0; u <= (horizontal ? b.x1 : b.y1); u++) {
          let g = false;
          for (let t = (horizontal ? b.y0 : b.x0) + e0; t <= (horizontal ? b.y1 : b.x1) - e0 && !g; t++) {
            const i = horizontal ? t * W + u : u * W + t;
            g = gc.labels[i] === l && !!faint[i];
          }
          glass.push(g);
        }
        // Самый длинный участок без стекла; у края допускаем узкую кромку (сглаженный торец стены).
        let d0 = -1;
        let d1 = -2;
        for (let i = 0; i < glass.length;) {
          if (glass[i]) { i++; continue; }
          let e = i;
          while (e + 1 < glass.length && !glass[e + 1]) e++;
          if (e - i > d1 - d0) [d0, d1] = [i, e];
          i = e + 1;
        }
        const edge = Math.max(3, Math.round(Tmin * 0.6));
        const run = d1 - d0 + 1;
        const atEnd = d0 >= 0 && (d0 <= edge || d1 >= glass.length - 1 - edge);
        if (atEnd && run >= Math.max(Tmin * 3, Tmax * 1.2, len * 0.25) && len - run >= len * 0.3) {
          const u0 = horizontal ? b.x0 : b.y0;
          // Дверь — от края до конца участка без стекла, окно — остальное.
          const [p0, p1] = d0 <= edge ? [0, d1] : [d0, glass.length - 1];
          const [q0, q1] = d0 <= edge ? [d1 + 1, glass.length - 1] : [0, d0 - 1];
          const c = horizontal ? at.y : at.x;
          const pt = (a: number, z: number) => (horizontal ? { x: u0 + (a + z) / 2, y: c } : { x: c, y: u0 + (a + z) / 2 });
          openings.push({ kind: 'entrance', at: pt(p0, p1), widthPx: p1 - p0 + 1, horizontal, rooms: [room] });
          openings.push({ kind: 'window', at: pt(q0, q1), widthPx: q1 - q0 + 1, horizontal, rooms: [room] });
          return;
        }
      }
      openings.push({ kind: lines > 0 ? 'window' : 'entrance', at, widthPx: len, horizontal, rooms: [room] });
    }
  };
  const thick: [number, Box][] = [];
  for (const [l, b] of bboxes(gc.labels, gc.count, W).entries()) {
    if (!b) continue;
    const w = b.x1 - b.x0 + 1;
    const h = b.y1 - b.y0 + 1;
    if (Math.max(w, h) < Tmin * 3) continue;
    if (Math.min(w, h) > Tmax * 1.6) thick.push([l, b]);
    else consider(l, b, false);
  }
  // Толстая перемычка — полоса окна, слипшаяся с длинными перемычками вдоль перегородок (уступ
  // наружной стены у застройщика). Берём из неё ряды (столбцы) почти во всю ширину полосы — сами окна,
  // и только окна с рамой: ни двери между помещениями, ни вход по таким кускам не ставим.
  for (const [l, b] of thick) {
    for (const horiz of [true, false]) {
      const [t0, t1, u0, u1] = horiz ? [b.y0, b.y1, b.x0, b.x1] : [b.x0, b.x1, b.y0, b.y1];
      const cnt: number[] = [];
      for (let t = t0; t <= t1; t++) {
        let n = 0;
        for (let u = u0; u <= u1; u++) if (gc.labels[horiz ? t * W + u : u * W + t] === l) n++;
        cnt.push(n);
      }
      const thr = Math.max(Tmin * 3, Math.max(...cnt) * 0.5);
      for (let t = t0; t <= t1;) {
        if (cnt[t - t0]! < thr) { t++; continue; }
        let e = t;
        while (e + 1 <= t1 && cnt[e + 1 - t0]! >= thr) e++;
        let lo = u1;
        let hi = u0;
        for (let q = t; q <= e; q++) for (let u = u0; u <= u1; u++) if (gc.labels[horiz ? q * W + u : u * W + q] === l) { lo = Math.min(lo, u); hi = Math.max(hi, u); }
        if (e - t + 1 <= Tmax * 1.6 && hi - lo + 1 > (e - t + 1) * 2) {
          consider(l, horiz ? { x0: lo, y0: t, x1: hi, y1: e, n: 0 } : { x0: t, y0: lo, x1: e, y1: hi, n: 0 }, true);
        }
        t = e + 1;
      }
    }
  }
  // Двери-засечки (БТИ): короткий штрих поперёк стены насквозь; линии стены через проём могут
  // не прерываться. Где рядом уже есть проём — не дублируем.
  if (lineInk) {
    for (const t of ticks) {
      if (openings.some((o) => Math.hypot(o.at.x - t.at.x, o.at.y - t.at.y) < Tmax * 2)) continue;
      const [x, y] = [Math.round(t.at.x), Math.round(t.at.y)];
      const ra = t.horizontal ? probe(x, t.from - 1, 0, -1) : probe(t.from - 1, y, -1, 0);
      const rb = t.horizontal ? probe(x, t.to + 1, 0, 1) : probe(t.to + 1, y, 1, 0);
      if (ra >= 0 && rb >= 0 && ra !== rb) openings.push({ kind: 'door', at: t.at, widthPx: 0, horizontal: t.horizontal, rooms: [ra, rb] });
      else if ((ra >= 0 && rb === OUT) || (rb >= 0 && ra === OUT)) openings.push({ kind: 'entrance', at: t.at, widthPx: 0, horizontal: t.horizontal, rooms: [Math.max(ra, rb)] });
    }
  }
  const roomMap = new Int32Array(W * H).fill(-1);
  for (let i = 0; i < W * H; i++) { const l = labels[i]!; if (l && roomOf[l]! >= 0) roomMap[i] = roomOf[l]!; }
  return { rooms, openings, wallThicknessPx: Tmax, thinWallPx: Tmin, skewDeg, outlined, walls: walls2, outside, doorBridges: doors, envelope: ext, roomMap, lines: faint, hintBands, width: W, height: H };
}

/** Компоненты маски m, касающиеся маски t (по 4-соседству). */
function touching(m: Mask, t: Mask, W: number, H: number): Mask {
  const { labels, count } = components(m, W, H);
  const hit = new Uint8Array(count + 1);
  for (let i = 0; i < W * H; i++) {
    const l = labels[i]!;
    if (!l || hit[l]) continue;
    const x = i % W;
    if ((x > 0 && t[i - 1]) || (x < W - 1 && t[i + 1]) || (i >= W && t[i - W]) || (i < W * (H - 1) && t[i + W])) hit[l] = 1;
  }
  const out: Mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (hit[labels[i]!]) out[i] = 1;
  return out;
}

/**
 * Стены двумя линиями (БТИ, техпланы): стена — пара длинных параллельных линий на расстоянии
 * толщины стены. Короткие штрихи (текст, сантехника, засечки дверей) в пары не складываются.
 * Толщины — пики гистограммы расстояний внутри обособленных пар длинных линий; заливаем только
 * пары с расстоянием, близким к одной из них.
 */
function fillParallel(ink: Mask, W: number, H: number): { walls: Mask; windows: Mask; peaks: number[] } | null {
  const L = Math.max(12, Math.round(Math.max(W, H) * 0.035));
  const hl = dilate(erode(ink, W, H, L, 1), W, H, L, 1);
  const vl = dilate(erode(ink, W, H, 1, L), W, H, 1, L);
  // Центры линий вдоль каждого столбца (для горизонтальных) и строки (для вертикальных).
  const centers = (m: Mask, horizontal: boolean): number[][] => {
    const res: number[][] = [];
    const n = horizontal ? W : H;
    const len = horizontal ? H : W;
    const s0 = horizontal ? W : 1;
    for (let line = 0; line < n; line++) {
      const c: number[] = [];
      const base = horizontal ? line : line * W;
      for (let t = 0; t < len; ) {
        if (!m[base + t * s0]) { t++; continue; }
        let e = t;
        while (e < len && m[base + e * s0]) e++;
        c.push((t + e - 1) / 2);
        t = e;
      }
      res.push(c);
    }
    return res;
  };
  const ch = centers(hl, true);
  const cv = centers(vl, false);
  const maxG = Math.round(Math.max(W, H) * 0.08);
  const hist = new Float64Array(maxG + 2);
  // Только обособленные пары: соседние линии дальше двух таких расстояний. Пачки линий (окна)
  // и промежутки между стенами (помещения) так в оценку не попадают.
  for (const list of [...ch, ...cv]) for (let k = 1; k < list.length; k++) {
    const g = list[k]! - list[k - 1]!;
    const before = k >= 2 ? list[k - 1]! - list[k - 2]! : Infinity;
    const after = k + 1 < list.length ? list[k + 1]! - list[k]! : Infinity;
    if (before <= 2 * g || after <= 2 * g) continue;
    const gi = Math.round(g);
    if (gi >= 2 && gi <= maxG) hist[gi]!++;
  }
  const sm = (g: number) => (hist[g - 1] ?? 0) + hist[g]! + (hist[g + 1] ?? 0);
  let best = 0;
  for (let g = 2; g <= maxG; g++) best = Math.max(best, sm(g));
  if (best < 20) return null;
  // Толщины стен — пики гистограммы (перегородки, наружные, стена лоджии…).
  const peaks: number[] = [];
  for (let g = 2; g <= maxG; g++) if (sm(g) >= best * 0.15 && sm(g) >= sm(g - 1) && sm(g) > sm(g + 1)) peaks.push(g);
  // Тонкий пик рядом с более сильным (перегородки санузла 6 пикс. рядом со стенами 10) сглаживание
  // съедает — добавляем его по исходной гистограмме, если он отделён провалом.
  for (let g = 3; g <= maxG; g++) {
    if (peaks.some((p) => Math.abs(p - g) <= 2) || hist[g]! < best * 0.15) continue;
    if (hist[g]! > 2 * hist[g - 1]! && hist[g]! > 2 * hist[g + 1]!) peaks.push(g);
  }
  peaks.sort((a, b) => a - b);
  if (!peaks.length) return null;
  const Tw = peaks[peaks.length - 1]!;
  const isWall = (g: number) => peaks.some((p) => Math.abs(g - p) <= Math.max(2, p * 0.25));
  const spanMax = Tw * 1.6;
  const out: Mask = ink.slice();
  const classOf = (g: number) => {
    let best = -1;
    let d = Infinity;
    peaks.forEach((p, k) => { const e = Math.abs(g - p); if (e <= Math.max(2, p * 0.25) && e < d) { d = e; best = k; } });
    return best;
  };
  // Длина линии через пиксель (по её направлению).
  const runLen = (m: Mask, horizontal: boolean) => {
    const r = new Uint16Array(W * H);
    const n = horizontal ? H : W;
    const len = horizontal ? W : H;
    for (let line = 0; line < n; line++) {
      const idx = (t: number) => (horizontal ? line * W + t : t * W + line);
      for (let t = 0; t < len; ) {
        if (!m[idx(t)]) { t++; continue; }
        let e = t;
        while (e < len && m[idx(e)]) e++;
        for (let u = t; u < e; u++) r[idx(u)] = e - t;
        t = e;
      }
    }
    return r;
  };
  const hLen = runLen(hl, true);
  const vLen = runLen(vl, false);
  const fill: Mask = new Uint8Array(W * H);
  const pass = (lists: number[][], horizontal: boolean) => {
    const lenAt = (line: number, c: number) => (horizontal ? hLen[Math.round(c) * W + line]! : vLen[line * W + Math.round(c)]!);
    lists.forEach((c, line) => {
      // Пара — стена, если расстояние совпадает с толщиной, а линии длинные: так отсеиваются ванна,
      // мойка, плита (короткие линии) при той же ширине. Сначала — пары с самыми длинными линиями;
      // каждая линия — в одной паре.
      const cand: [number, number][] = [];
      for (let k = 0; k + 1 < c.length; k++) {
        const g = c[k + 1]! - c[k]!;
        const cls = classOf(g);
        if (cls < 0) continue;
        const la = lenAt(line, c[k]!);
        const lb = lenAt(line, c[k + 1]!);
        const p = peaks[cls]!;
        // Одна линия — длинная (наружная грань идёт мимо окон и углов), вторая — не короче длинной линии.
        if (Math.max(la, lb) >= Math.max(3 * p, L) && Math.min(la, lb) >= L) cand.push([k, Math.min(la, lb)]);
      }
      cand.sort((x, y) => y[1] - x[1]);
      const used = new Uint8Array(c.length);
      for (const [k] of cand) {
        if (used[k] || used[k + 1]) continue;
        used[k] = used[k + 1] = 1;
        for (let u = Math.ceil(c[k]!); u <= Math.floor(c[k + 1]!); u++) fill[horizontal ? u * W + line : line * W + u] = 1;
      }
    });
  };
  pass(ch, true);
  pass(cv, false);
  // Окна: в залитой полосе стены три и больше линий поперёк (рама, стекло, подоконник).
  const windows: Mask = new Uint8Array(W * H);
  const markWindows = (lists: number[][], horizontal: boolean) => {
    const lenAt = (line: number, c: number) => (horizontal ? hLen[Math.round(c) * W + line]! : vLen[line * W + Math.round(c)]!);
    lists.forEach((c, line) => {
      // Группа 3–5 соседних линий на ширину стены; внутренние линии (рама, стекло) длинные.
      for (let k = 0; k + 2 < c.length; k++) {
        for (let j = k + 2; j <= Math.min(k + 4, c.length - 1); j++) {
          const span = c[j]! - c[k]!;
          if (classOf(span) < 0 || peaks[classOf(span)]! < 10) continue;
          let ok = true;
          for (let q = k + 1; q < j; q++) if (lenAt(line, c[q]!) < L || c[q]! - c[q - 1]! < 2) ok = false;
          if (!ok || c[j]! - c[j - 1]! < 2) continue;
          for (let u = Math.ceil(c[k]!); u <= Math.floor(c[j]!); u++) windows[horizontal ? u * W + line : line * W + u] = 1;
          break;
        }
      }
    });
  };
  markWindows(ch, true);
  markWindows(cv, false);
  for (let i = 0; i < W * H; i++) if (fill[i]) out[i] = 1;
  // Углы и примыкания: замкнутые дыры, у которых заметная часть границы — сами залитые полосы.
  const bg: Mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) bg[i] = out[i] ? 0 : 1;
  const { labels, count } = components(bg, W, H);
  const box = bboxes(labels, count, W);
  const edgeN = new Int32Array(count + 1);
  const fillN = new Int32Array(count + 1);
  for (let i = 0; i < W * H; i++) {
    const l = labels[i]!;
    if (!l) continue;
    const x = i % W;
    const a = x > 0 ? i - 1 : -1;
    const b = x < W - 1 ? i + 1 : -1;
    const c = i >= W ? i - W : -1;
    const d = i < W * (H - 1) ? i + W : -1;
    if (a < 0 || b < 0 || c < 0 || d < 0 || labels[a] !== l || labels[b] !== l || labels[c] !== l || labels[d] !== l) {
      edgeN[l]!++;
      if ((a >= 0 && fill[a]) || (b >= 0 && fill[b]) || (c >= 0 && fill[c]) || (d >= 0 && fill[d])) fillN[l]!++;
    }
  }
  for (let i = 0; i < W * H; i++) {
    const l = labels[i]!;
    const b = box[l];
    if (!b || b.x1 - b.x0 > spanMax || b.y1 - b.y0 > spanMax) continue;
    // Торец стены ступенькой (откос входной двери) размером с квадрат толщины стены касается залитой
    // полосы только с одной стороны — ему хватает 15 %. Мелким обрывкам среди сантехники — 40 %.
    const capSized = b.n >= 0.8 * Tw * Tw;
    if (fillN[l]! >= (capSized ? 0.15 : 0.4) * edgeN[l]!) fill[i] = 1;
  }
  // Стены — только залитые полосы с ограничивающими их линиями; текст, сантехника, засечки дверей
  // и выносные линии (на фото они в 2–3 пикселя и иначе сошли бы за перегородки) отбрасываются.
  const edge = dilate(fill, W, H, 5, 5);
  const walls: Mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) walls[i] = fill[i] || (ink[i] && edge[i]) ? 1 : 0;
  // Перегородки бывают и сплошной линией толщиной в перегородку (стены контуром, перегородки — заливкой):
  // длинный штрих не тоньше половины самой тонкой стены и не тоньше 5 пикселей (размерные линии тоньше).
  {
    const tLo = Math.max(5, peaks[0]! * 0.5);
    const across = (m: Mask, horizontal: boolean) => {
      // horizontal — линия горизонтальная, толщина — по столбцу.
      const n = horizontal ? W : H;
      const len = horizontal ? H : W;
      const s0 = horizontal ? W : 1;
      for (let line = 0; line < n; line++) {
        const base = horizontal ? line : line * W;
        for (let t = 0; t < len; ) {
          if (!m[base + t * s0]) { t++; continue; }
          let e = t;
          while (e < len && m[base + e * s0]) e++;
          if (e - t >= tLo && e - t <= Tw * 1.6) for (let u = t; u < e; u++) extra[base + u * s0] = 1;
          t = e;
        }
      }
    };
    const extra: Mask = new Uint8Array(W * H);
    across(hl, true);
    across(vl, false);
    // Перегородка примыкает к стене: хотя бы один конец штриха (вдоль длинной стороны) — у залитой полосы.
    // Мебель и подписи посреди помещения так не проходят.
    const { labels: el, count: ec } = components(extra, W, H);
    const eb = bboxes(el, ec, W);
    const near = dilate(fill, W, H, 2 * Math.round(Tw) + 1, 2 * Math.round(Tw) + 1);
    const endA = new Uint8Array(ec + 1);
    const endB = new Uint8Array(ec + 1);
    for (let i = 0; i < W * H; i++) {
      const l = el[i]!;
      if (!l || !near[i]) continue;
      const b = eb[l]!;
      const x = i % W;
      const y = (i / W) | 0;
      const hor = b.x1 - b.x0 >= b.y1 - b.y0;
      const u = hor ? x : y;
      const u0 = hor ? b.x0 : b.y0;
      const u1 = hor ? b.x1 : b.y1;
      if (u - u0 <= 2) endA[l] = 1;
      if (u1 - u <= 2) endB[l] = 1;
    }
    for (let i = 0; i < W * H; i++) { const l = el[i]!; if (l && (endA[l] || endB[l])) walls[i] = 1; }
  }
  // Окно вырезаем из стены: останется проём с линиями рамы — дальше он распознается как окно.
  const win = keepLong(windows, W, H, Math.round(L * 1.5), 3);
  for (let i = 0; i < W * H; i++) if (win[i]) walls[i] = 0;
  return { walls, windows: win, peaks };
}

/**
 * Пунктир: в строке (столбце) подряд ≥ 3 коротких тонких штриха с короткими промежутками; линия
 * длиннее 40 пикселей, оба конца упираются в стены. Буквы не проходят: штрих буквы толстый поперёк.
 */
function dashedLines(ink: Mask, walls: Mask, W: number, H: number, Tmax: number): Mask {
  // Кандидаты: серии штрихов; концы проверяем потом — они могут упираться в стену или в другой
  // пунктир (перегородки БТИ сходятся буквой Т).
  const cands: { horizontal: boolean; line: number; a: number; b: number }[] = [];
  for (const horizontal of [true, false]) {
    const n = horizontal ? H : W;
    const len = horizontal ? W : H;
    const idx = (line: number, t: number) => (horizontal ? line * W + t : t * W + line);
    // Толщина штриха поперёк линии.
    const across = (line: number, t: number) => {
      let a = line;
      let b = line;
      while (a > 0 && ink[idx(a - 1, t)]) a--;
      while (b < n - 1 && ink[idx(b + 1, t)]) b++;
      return b - a + 1;
    };
    for (let line = 1; line < n - 1; line++) {
      const runs: [number, number][] = [];
      for (let t = 0; t < len; ) {
        if (!ink[idx(line, t)] || walls[idx(line, t)]) { t++; continue; }
        let e = t;
        while (e < len && ink[idx(line, e)] && !walls[idx(line, e)]) e++;
        runs.push([t, e]);
        t = e;
      }
      let k = 0;
      while (k < runs.length) {
        let e = k;
        const ok = (j: number) => {
          const [a, b] = runs[j]!;
          return b - a >= 2 && b - a <= 25 && across(line, Math.floor((a + b) / 2)) <= 6;
        };
        if (!ok(k)) { k++; continue; }
        while (e + 1 < runs.length && ok(e + 1) && runs[e + 1]![0] - runs[e]![1] >= 2 && runs[e + 1]![0] - runs[e]![1] <= 20) e++;
        const a = runs[k]![0];
        const b = runs[e]![1];
        if (e - k >= 2 && b - a >= 40) cands.push({ horizontal, line, a, b });
        k = e + 1;
      }
    }
  }
  const out: Mask = new Uint8Array(W * H);
  if (!cands.length) return out;
  const all: Mask = new Uint8Array(W * H);
  // Отдельно горизонтальные (1) и вертикальные (2) — для примыкания буквой Т.
  for (const c of cands) for (let t = c.a; t < c.b; t++) { const i = c.horizontal ? c.line * W + t : t * W + c.line; all[i] = all[i]! | (c.horizontal ? 1 : 2); }
  const r = Math.round(Tmax * 1.2) | 1;
  const nearWall = dilate(walls, W, H, r, r);
  for (const c of cands) {
    const at = (t: number) => (c.horizontal ? c.line * W + t : t * W + c.line);
    const len = c.horizontal ? W : H;
    // Конец упирается в стену или в чужой пунктир (смотрим чуть дальше конца, чтобы не засчитать себя).
    const wallEnd = (t: number, dir: number) => !!nearWall[at(Math.min(len - 1, Math.max(0, t + dir * 2)))];
    const endOk = (t: number, dir: number) => {
      if (wallEnd(t, dir)) return true;
      const cross = c.horizontal ? 2 : 1;
      for (let s = -3; s <= 8; s++) {
        const u = t + dir * s;
        if (u < 0 || u >= len) continue;
        // Пунктир поперёк — рядом с концом по другой оси; конец может и заходить в него (примыкание буквой Т).
        for (let q = -3; q <= 3; q++) {
          const i = c.horizontal ? (c.line + q) * W + u : u * W + c.line + q;
          if (i >= 0 && i < W * H && all[i]! & cross) return true;
        }
      }
      return false;
    };
    // Хотя бы один конец — у настоящей стены: доски террасы и выносные линии стен не касаются.
    const ea = endOk(c.a, -1);
    const eb = endOk(c.b - 1, 1);
    const wa = wallEnd(c.a, -1);
    const wb = wallEnd(c.b - 1, 1);
    if (ea && eb && (wa || wb)) for (let t = c.a; t < c.b; t++) out[at(t)] = 1;
  }
  return out;
}

/** Компоненты маски длиной не меньше L и вытянутые (длина ≥ aspect × ширина). */
function keepLong(m: Mask, W: number, H: number, L: number, aspect = 1): Mask {
  const { labels, count } = components(m, W, H);
  const b = bboxes(labels, count, W);
  const out: Mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const x = b[labels[i]!];
    if (!x) continue;
    const len = Math.max(x.x1 - x.x0, x.y1 - x.y0) + 1;
    const wid = Math.min(x.x1 - x.x0, x.y1 - x.y0) + 1;
    if (len >= L && len >= aspect * wid) out[i] = 1;
  }
  return out;
}

/**
 * Засечки дверей: штрих исходных линий пересекает полосу стены насквозь и выходит за обе грани
 * на 3+ пикселя, но не тянется дальше нескольких толщин (выносные и размерные линии длиннее).
 */
function findTicks(lines: Mask, walls: Mask, W: number, H: number, Tmax: number): { at: Pt; horizontal: boolean; from: number; to: number }[] {
  const res: { at: Pt; horizontal: boolean; from: number; to: number }[] = [];
  for (const horizontal of [true, false]) {
    // horizontal — стена горизонтальная, штрих вертикальный: идём по столбцам.
    const n = horizontal ? W : H;
    const len = horizontal ? H : W;
    const at = (m: Mask, line: number, t: number) => (horizontal ? m[t * W + line] : m[line * W + t]);
    const along = (line: number, t: number) => {
      // Длина полосы стены вдоль её направления в этой точке.
      let a = line;
      let b = line;
      while (a > 0 && at(walls, a - 1, t)) a--;
      while (b < n - 1 && at(walls, b + 1, t)) b++;
      return b - a + 1;
    };
    const hits: { line: number; c: number; from: number; to: number }[] = [];
    for (let line = 0; line < n; line++) {
      for (let t = 0; t < len; ) {
        if (!at(lines, line, t)) { t++; continue; }
        let e = t;
        while (e < len && at(lines, line, e)) e++;
        // Полоса стены внутри штриха.
        for (let u = t; u < e; ) {
          if (!at(walls, line, u)) { u++; continue; }
          let v = u;
          while (v < e && at(walls, line, v)) v++;
          const band = v - u;
          if (band >= 3 && u - t >= 3 && e - v >= 3 && e - t <= band + 6 * Tmax && along(line, Math.round((u + v) / 2)) >= 3 * band) {
            hits.push({ line, c: (u + v - 1) / 2, from: u, to: v - 1 });
          }
          u = v;
        }
        t = e;
      }
    }
    // Соседние столбцы одного штриха — одна засечка; широкие пачки (не штрих) отбрасываем.
    hits.sort((a, b) => a.c - b.c || a.line - b.line);
    const used = new Set<number>();
    hits.forEach((h, i) => {
      if (used.has(i)) return;
      const group = [h];
      used.add(i);
      for (let j = i + 1; j < hits.length; j++) {
        const o = hits[j]!;
        if (used.has(j)) continue;
        if (Math.abs(o.c - h.c) <= 2 && o.line - group[group.length - 1]!.line <= 1) { group.push(o); used.add(j); }
      }
      if (group.length > 5) return;
      const line = (group[0]!.line + group[group.length - 1]!.line) / 2;
      res.push({ at: horizontal ? { x: line, y: h.c } : { x: h.c, y: line }, horizontal, from: h.from, to: h.to });
    });
  }
  return res;
}

/** Доля чернил на однопиксельных диагональных линиях — признак штриховки. */
function diagonalShare(ink: Mask, W: number, H: number): number {
  let n = 0;
  let diag = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (!ink[i]) continue;
      n++;
      if (ink[i - 1] || ink[i + 1]) continue;
      if ((ink[i - W - 1] && ink[i + W + 1]) || (ink[i - W + 1] && ink[i + W - 1])) diag++;
    }
  }
  return n ? diag / n : 0;
}

/**
 * Стены контуром: заливаем замкнутые области фона, похожие на полосы стен — вытянутые
 * (площадь ≥ 12 квадратов полуширины) и узкие (полуширина ≤ 22 % от самого широкого помещения).
 * Полосы окон (пачки параллельных полос), зоны открывания дверей и помещения остаются.
 * Возвращает null, если полос не нашлось.
 */
function fillBands(ink: Mask, W: number, H: number): Mask | null {
  // Расстояние до чернил (шаблон 3-4, два прохода), в пикселях ×3.
  const INF = 1 << 20;
  const d = new Int32Array(W * H);
  for (let i = 0; i < W * H; i++) d[i] = ink[i] ? 0 : INF;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (!d[i]) continue;
    let v = d[i]!;
    if (x > 0) v = Math.min(v, d[i - 1]! + 3);
    if (y > 0) { v = Math.min(v, d[i - W]! + 3); if (x > 0) v = Math.min(v, d[i - W - 1]! + 4); if (x < W - 1) v = Math.min(v, d[i - W + 1]! + 4); }
    d[i] = v;
  }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const i = y * W + x;
    if (!d[i]) continue;
    let v = d[i]!;
    if (x < W - 1) v = Math.min(v, d[i + 1]! + 3);
    if (y < H - 1) { v = Math.min(v, d[i + W]! + 3); if (x < W - 1) v = Math.min(v, d[i + W + 1]! + 4); if (x > 0) v = Math.min(v, d[i + W - 1]! + 4); }
    d[i] = v;
  }
  const bg: Mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) bg[i] = ink[i] ? 0 : 1;
  const { labels, count } = components(bg, W, H);
  const m = new Float64Array(count + 1);
  const area = new Float64Array(count + 1);
  const border = new Uint8Array(count + 1);
  for (let i = 0; i < W * H; i++) {
    const l = labels[i]!;
    if (!l) continue;
    area[l]!++;
    if (d[i]! / 3 > m[l]!) m[l] = d[i]! / 3;
    const x = i % W;
    if (x === 0 || x === W - 1 || i < W || i >= W * (H - 1)) border[l] = 1;
  }
  // Мерило — самая широкая область в пределах чертежа (помещение; поля листа не в счёт).
  let bx0 = W, by0 = H, bx1 = 0, by1 = 0;
  for (let i = 0; i < W * H; i++) if (ink[i]) { const x = i % W; const y = (i / W) | 0; if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
  let mRef = 0;
  for (let i = 0; i < W * H; i++) {
    if (!labels[i]) continue;
    const x = i % W; const y = (i / W) | 0;
    if (x > bx0 && x < bx1 && y > by0 && y < by1) mRef = Math.max(mRef, d[i]! / 3);
  }
  const box = bboxes(labels, count, W);
  const bands: number[] = [];
  for (let c = 1; c <= count; c++) {
    if (border[c] || m[c]! < 1.5 || m[c]! > mRef * 0.22) continue;
    if (area[c]! >= 12 * m[c]! * m[c]!) bands.push(c);
  }
  if (bands.length < 3) return null;
  // Окно — пачка параллельных полос одной длины вплотную друг к другу; у полосы стены такой соседки нет.
  const fill = new Uint8Array(count + 1);
  for (const c of bands) fill[c] = 1;
  for (const a of bands) {
    const A = box[a]!;
    const ah = A.x1 - A.x0 >= A.y1 - A.y0;
    for (const b of bands) {
      if (a === b) continue;
      const B = box[b]!;
      if ((B.x1 - B.x0 >= B.y1 - B.y0) !== ah) continue;
      const same = ah
        ? Math.abs(A.x0 - B.x0) <= 3 && Math.abs(A.x1 - B.x1) <= 3 && Math.max(A.y0, B.y0) - Math.min(A.y1, B.y1) <= 4
        : Math.abs(A.y0 - B.y0) <= 3 && Math.abs(A.y1 - B.y1) <= 3 && Math.max(A.x0, B.x0) - Math.min(A.x1, B.x1) <= 4;
      if (same) { fill[a] = 0; fill[b] = 0; }
    }
  }
  const out: Mask = ink.slice();
  for (let i = 0; i < W * H; i++) if (fill[labels[i]!]) out[i] = 1;
  return out;
}

/**
 * Перекос по профилю проекций: при правильном угле стены дают резкие пики в гистограммах строк
 * и столбцов. Перебор ±3° с шагом 0,1°, уточнение 0,01°; знак — как у поворота, который выравнивает картинку.
 */
function estimateSkew(ink: Mask, W: number, H: number): number {
  const pts: number[] = [];
  const step = Math.max(1, Math.floor(Math.sqrt((W * H) / 1500000)));
  for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) if (ink[y * W + x]) pts.push(x - W / 2, y - H / 2);
  if (pts.length < 200) return 0;
  const R = Math.ceil(Math.hypot(W, H) / 2) + 2;
  const score = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const hy = new Float64Array(2 * R);
    const hx = new Float64Array(2 * R);
    for (let i = 0; i < pts.length; i += 2) {
      const x = pts[i]!;
      const y = pts[i + 1]!;
      // Ячейка — шаг выборки: иначе при угле 0 прореженная сетка даёт ложно резкий профиль.
      hy[Math.round((-x * s + y * c) / step) + R]!++;
      hx[Math.round((x * c + y * s) / step) + R]!++;
    }
    let v = 0;
    for (let i = 0; i < 2 * R; i++) v += hy[i]! * hy[i]! + hx[i]! * hx[i]!;
    return v;
  };
  let best = 0;
  let bestV = score(0);
  for (let d = -3; d <= 3.0001; d += 0.1) { const v = score(d); if (v > bestV) { bestV = v; best = d; } }
  const coarse = best;
  for (let d = coarse - 0.15; d <= coarse + 0.1501; d += 0.01) { const v = score(d); if (v > bestV) { bestV = v; best = d; } }
  return Math.round(best * 100) / 100;
}

/** Поворот серой картинки вокруг центра (билинейно, фон белый): строки под углом deg становятся горизонтальными. */
function rotateGray(g: Uint8Array, W: number, H: number, deg: number): Uint8Array {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const out = new Uint8Array(W * H);
  const cx = W / 2;
  const cy = H / 2;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Точка (x, y) выровненной картинки — это точка исходной, повёрнутая обратно.
      const dx = x - cx;
      const dy = y - cy;
      const sx = dx * c - dy * s + cx;
      const sy = dx * s + dy * c + cy;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) { out[y * W + x] = 255; continue; }
      const fx = sx - x0;
      const fy = sy - y0;
      const i = y0 * W + x0;
      out[y * W + x] = Math.round(g[i]! * (1 - fx) * (1 - fy) + g[i + 1]! * fx * (1 - fy) + g[i + W]! * (1 - fx) * fy + g[i + W + 1]! * fx * fy);
    }
  }
  return out;
}

/**
 * Крупные компоненты (не меньше frac от самой большой). С заданной толщиной стены T — ещё и бруски:
 * длиной от 4T, толщиной (медиана меньшей из серий через пиксель) от T/2 до 1,5T, почти сплошные.
 */
function keepLarge(m: Mask, W: number, H: number, frac: number, T = 0): Mask {
  const { labels, count } = components(m, W, H);
  const area = new Int32Array(count + 1);
  for (let i = 0; i < W * H; i++) area[labels[i]!]!++;
  let max = 0;
  for (let c = 1; c <= count; c++) max = Math.max(max, area[c]!);
  const keep = new Uint8Array(count + 1);
  for (let c = 1; c <= count; c++) if (area[c]! >= max * frac) keep[c] = 1;
  if (T > 0) {
    const box = bboxes(labels, count, W);
    const cand = new Uint8Array(count + 1);
    for (let c = 1; c <= count; c++) {
      const b = box[c];
      if (!b || keep[c]) continue;
      const bw = b.x1 - b.x0 + 1;
      const bh = b.y1 - b.y0 + 1;
      if (Math.max(bw, bh) >= 4 * T) cand[c] = 1;
      // Простенок между окнами — сплошной квадрат со стороной в толщину стены.
      else if (Math.min(bw, bh) >= 0.7 * T && Math.max(bw, bh) <= 2 * T && area[c]! >= 0.85 * bw * bh) keep[c] = 1;
    }
    // Толщина в пикселе — меньшая из длин серий по строке и столбцу.
    const th = new Map<number, number[]>();
    const hr = new Uint16Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; ) {
      if (!cand[labels[y * W + x]!]) { x++; continue; }
      let e = x;
      while (e < W && m[y * W + e]) e++;
      for (let t = x; t < e; t++) hr[y * W + t] = e - x;
      x = e;
    }
    for (let x = 0; x < W; x++) for (let y = 0; y < H; ) {
      const l = labels[y * W + x]!;
      if (!cand[l]) { y++; continue; }
      let e = y;
      while (e < H && m[e * W + x]) e++;
      let arr = th.get(l);
      if (!arr) th.set(l, (arr = []));
      for (let t = y; t < e; t++) arr.push(Math.min(e - y, hr[t * W + x]!));
      y = e;
    }
    for (const [c, arr] of th) {
      arr.sort((a, b) => a - b);
      const med = arr[arr.length >> 1]!;
      const b = box[c]!;
      const len = Math.max(b.x1 - b.x0, b.y1 - b.y0) + 1;
      if (med >= Math.max(3, T / 2) && med <= 1.5 * T && area[c]! >= 0.5 * len * med) keep[c] = 1;
    }
  }
  const out: Mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) { const l = labels[i]!; if (keep[l]) out[i] = 1; }
  return out;
}

function mode(v: number[]): number {
  const c = new Map<number, number>();
  for (const x of v) c.set(x, (c.get(x) ?? 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1])[0]![0];
}

/**
 * Перемычки проёмов: промежуток до g между стенами в одной строке (столбце) закрываем, если хотя бы
 * с одной стороны — торец стены, идущей вдоль строки (поперёк не толще maxAcross и вдоль не короче,
 * чем поперёк). Промежуток между двумя боковинами перпендикулярных стен — это помещение, не проём.
 * Между двумя торцами — до g2 (широкий проход, арка).
 */
function bridges(walls: Mask, W: number, H: number, g: number, maxAcross: number, minEnd: number, oneSided: boolean, g2 = g): Mask {
  const res: Mask = new Uint8Array(W * H);
  const minAcross = Math.max(2, minEnd * 0.6);
  const passes: { labels: Int32Array; box: (Box | undefined)[]; horizontal: boolean }[] = [];
  // Длина серии стены через пиксель — по столбцу (vrun) и по строке (hrun).
  const vrun = new Uint16Array(W * H);
  const hrun = new Uint16Array(W * H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; ) {
      if (!walls[y * W + x]) { y++; continue; }
      let e = y;
      while (e < H && walls[e * W + x]) e++;
      for (let t = y; t < e; t++) vrun[t * W + x] = e - y;
      y = e;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; ) {
      if (!walls[y * W + x]) { x++; continue; }
      let e = x;
      while (e < W && walls[y * W + e]) e++;
      for (let t = x; t < e; t++) hrun[y * W + t] = e - x;
      x = e;
    }
  }
  for (const horizontal of [true, false]) {
    const added: Mask = new Uint8Array(W * H);
    const n = horizontal ? H : W;
    const len = horizontal ? W : H;
    const idx = horizontal ? (line: number, t: number) => line * W + t : (line: number, t: number) => t * W + line;
    const cross = horizontal ? vrun : hrun;
    const along = horizontal ? hrun : vrun;
    // Торец стены, идущей вдоль линии: тонкая поперёк и вытянутая вдоль; оценка — во сколько раз
    // (выступ на перегородке, где к ней примыкает полотно двери, — не торец).
    const endScore = (i: number) => (cross[i]! <= maxAcross ? along[i]! / Math.max(cross[i]!, minEnd) : 0);
    for (let line = 0; line < n; line++) {
      let lastWall = -1;
      for (let t = 0; t < len; t++) {
        if (!walls[idx(line, t)]) continue;
        const gap = t - lastWall - 1;
        const a = endScore(idx(line, lastWall));
        const b = endScore(idx(line, t));
        // Оба торца — обычный проём; один — у угла: тогда торец должен быть заметно длиннее выступа.
        if (lastWall >= 0 && gap > 0 && ((gap <= g2 && a >= 1.5 && b >= 1.5) || (gap <= g && oneSided && Math.max(a, b) >= 2.5))) {
          for (let u = lastWall + 1; u < t; u++) added[idx(line, u)] = 1;
        }
        lastWall = t;
      }
    }
    const { labels, count } = components(added, W, H);
    const box = bboxes(labels, count, W);
    passes.push({ labels, box, horizontal });
  }
  // Перемычка не тоньше перегородки (однопиксельные — ступеньки наклонных линий) и не толще стены.
  const ok = (b: Box, horizontal: boolean) => {
    const across = horizontal ? b.y1 - b.y0 + 1 : b.x1 - b.x0 + 1;
    return across <= maxAcross && across >= minAcross;
  };
  for (const { labels, box, horizontal } of passes) {
    for (let i = 0; i < W * H; i++) {
      const b = box[labels[i]!];
      if (!b || !ok(b, horizontal)) continue;
      res[i] = 1;
    }
  }
  return res;
}

interface Box { x0: number; y0: number; x1: number; y1: number; n: number }

function bboxes(labels: Int32Array, count: number, W: number): (Box | undefined)[] {
  const res: (Box | undefined)[] = new Array(count + 1);
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i]!;
    if (!l) continue;
    const x = i % W;
    const y = (i / W) | 0;
    const b = res[l];
    if (!b) res[l] = { x0: x, y0: y, x1: x, y1: y, n: 1 };
    else {
      if (x < b.x0) b.x0 = x;
      if (x > b.x1) b.x1 = x;
      if (y < b.y0) b.y0 = y;
      if (y > b.y1) b.y1 = y;
      b.n++;
    }
  }
  return res;
}

/**
 * Ступенька «внутрь-вдоль-обратно» с плечами не длиннее depth — ниша или выступ в толще стены.
 * Сводим её к прямой стене, по которой идёт соседнее (более длинное) ребро.
 */
function removeShallowSteps(poly: Pt[], depth: number): Pt[] {
  let pts = poly.map((p) => ({ ...p }));
  for (let guard = 0; guard < 200 && pts.length > 4; guard++) {
    const n = pts.length;
    let done = true;
    for (let i = 0; i < n; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % n]!;
      const c = pts[(i + 2) % n]!;
      const d = pts[(i + 3) % n]!;
      const e1 = { x: b.x - a.x, y: b.y - a.y };
      const e3 = { x: d.x - c.x, y: d.y - c.y };
      const l1 = Math.abs(e1.x) + Math.abs(e1.y);
      const l3 = Math.abs(e3.x) + Math.abs(e3.y);
      // Плечи противоположны и коротки.
      if (l1 > depth || l3 > depth) continue;
      if (e1.x * e3.x + e1.y * e3.y >= 0) continue;
      // Ребро b→c переносим на линию a (линию соседнего ребра до ступеньки).
      if (e1.x === 0) { b.y = a.y; c.y = a.y; } else { b.x = a.x; c.x = a.x; }
      done = false;
      break;
    }
    pts = simplifyOrtho(pts);
    if (done) break;
  }
  return pts;
}

// ---------------------------------------------------------------- примитивы

/** Яркость бумаги — самая частая яркость в светлой половине. */
function paperLevel(gray: Uint8Array): number {
  const hist = new Array<number>(256).fill(0);
  for (const v of gray) hist[v]!++;
  let best = 255;
  for (let v = 128; v < 256; v++) if (hist[v]! > hist[best]!) best = v;
  return best;
}

function otsu(gray: Uint8Array): number {
  const hist = new Array<number>(256).fill(0);
  for (const v of gray) hist[v]!++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i]!;
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let thr = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]!;
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i]!;
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; thr = i; }
  }
  return Math.min(thr + 1, 200);
}

/**
 * Толщины стен по длинам тёмных серий (по строкам и столбцам): каждая стена даёт много серий
 * длиной в свою толщину. Пики гистограммы (по числу серий) — перегородки и наружные стены.
 */
function wallThickness(ink: Mask, W: number, H: number): { thin: number; thick: number } {
  const MAX = 150;
  const hist = new Float64Array(MAX + 2);
  const add = (n: number) => { if (n >= 3 && n <= MAX) hist[n]! += 1; };
  for (let y = 0; y < H; y++) {
    let run = 0;
    for (let x = 0; x < W; x++) { if (ink[y * W + x]) run++; else { add(run); run = 0; } }
    add(run);
  }
  for (let x = 0; x < W; x++) {
    let run = 0;
    for (let y = 0; y < H; y++) { if (ink[y * W + x]) run++; else { add(run); run = 0; } }
    add(run);
  }
  const sm = (n: number) => hist[n - 1]! + hist[n]! + hist[n + 1]!;
  let best = 0;
  for (let n = 3; n <= MAX; n++) best = Math.max(best, sm(n));
  if (!best) return { thin: 4, thick: 4 };
  const peaks: number[] = [];
  for (let n = 3; n <= MAX; n++) {
    const v = sm(n);
    if (v >= best * 0.1 && v >= sm(n - 1) && v >= sm(n + 1)) peaks.push(n);
  }
  return { thin: peaks[0]!, thick: peaks[peaks.length - 1]! };
}

/** Эрозия прямоугольником kw×kh (сепарабельно, скользящая сумма). */
export function erode(m: Mask, W: number, H: number, kw: number, kh: number): Mask {
  return morph(m, W, H, kw, kh, true);
}

export function dilate(m: Mask, W: number, H: number, kw: number, kh: number): Mask {
  return morph(m, W, H, kw, kh, false);
}

function morph(m: Mask, W: number, H: number, kw: number, kh: number, isErode: boolean): Mask {
  const tmp = new Uint8Array(W * H);
  const out = new Uint8Array(W * H);
  if (kw > 1) slide(m, tmp, W, H, W, 1, kw, isErode);
  else tmp.set(m);
  if (kh > 1) slide(tmp, out, H, W, 1, W, kh, isErode);
  else out.set(tmp);
  return out;
}

/** Проход скользящей суммой по линиям (без замыканий: это самый горячий цикл распознавания). */
function slide(src: Mask, dst: Mask, len: number, n: number, stride: number, step: number, k: number, isErode: boolean): void {
  const r0 = (k - 1) >> 1;
  const r1 = k - 1 - r0;
  // Окно [i - r0, i + r1]; за краем — 0 для дилатации и 1 для эрозии (края не «съедаются»).
  const pad = isErode ? 1 : 0;
  for (let line = 0; line < n; line++) {
    const base = line * stride;
    let sum = 0;
    for (let i = -r0; i <= r1; i++) sum += i < 0 || i >= len ? pad : src[base + i * step]!;
    for (let i = 0; i < len; i++) {
      dst[base + i * step] = isErode ? (sum === k ? 1 : 0) : sum > 0 ? 1 : 0;
      const a = i + r1 + 1;
      const b = i - r0;
      sum += (a >= len ? pad : src[base + a * step]!) - (b < 0 ? pad : src[base + b * step]!);
    }
  }
}

function floodFromBorder(barrier: Mask, W: number, H: number): Mask {
  const out = new Uint8Array(W * H);
  const stack: number[] = [];
  const push = (i: number) => { if (!barrier[i] && !out[i]) { out[i] = 1; stack.push(i); } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W;
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (i >= W) push(i - W);
    if (i < W * (H - 1)) push(i + W);
  }
  return out;
}

function components(m: Mask, W: number, H: number): { labels: Int32Array; count: number } {
  const labels = new Int32Array(W * H);
  let count = 0;
  const stack: number[] = [];
  for (let s = 0; s < W * H; s++) {
    if (!m[s] || labels[s]) continue;
    count++;
    labels[s] = count;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % W;
      if (x > 0 && m[i - 1] && !labels[i - 1]) { labels[i - 1] = count; stack.push(i - 1); }
      if (x < W - 1 && m[i + 1] && !labels[i + 1]) { labels[i + 1] = count; stack.push(i + 1); }
      if (i >= W && m[i - W] && !labels[i - W]) { labels[i - W] = count; stack.push(i - W); }
      if (i < W * (H - 1) && m[i + W] && !labels[i + W]) { labels[i + W] = count; stack.push(i + W); }
    }
  }
  return { labels, count };
}

/**
 * Ортогональный контур маски: клетки cell×cell (занята, если занята большая часть),
 * обход границы по рёбрам клеток, затем выравнивание близких координат (ступеньки → прямые).
 */
export function traceOrthogonal(m: Mask, W: number, H: number, cell: number, snap: number): Pt[] {
  const cw = Math.ceil(W / cell);
  const ch = Math.ceil(H / cell);
  const occ = new Uint8Array(cw * ch);
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      let n = 0;
      let tot = 0;
      for (let y = cy * cell; y < Math.min(H, (cy + 1) * cell); y++) {
        for (let x = cx * cell; x < Math.min(W, (cx + 1) * cell); x++) { tot++; n += m[y * W + x]!; }
      }
      occ[cy * cw + cx] = n * 2 >= tot ? 1 : 0;
    }
  }
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < cw && y < ch ? occ[y * cw + x]! : 0);
  // Направленные рёбра границы: занятая клетка справа по ходу (обход по часовой при оси Y вниз).
  const next = new Map<string, string>();
  const key = (x: number, y: number) => `${x},${y}`;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (!at(x, y)) continue;
      if (!at(x, y - 1)) next.set(key(x, y), key(x + 1, y));
      if (!at(x + 1, y)) next.set(key(x + 1, y), key(x + 1, y + 1));
      if (!at(x, y + 1)) next.set(key(x + 1, y + 1), key(x, y + 1));
      if (!at(x - 1, y)) next.set(key(x, y + 1), key(x, y));
    }
  }
  // Самая длинная петля.
  const seen = new Set<string>();
  let best: string[] = [];
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop: string[] = [];
    let cur: string | undefined = start;
    while (cur && !seen.has(cur)) { seen.add(cur); loop.push(cur); cur = next.get(cur); }
    if (loop.length > best.length) best = loop;
  }
  let pts = simplifyOrtho(best.map((s) => { const [x, y] = s.split(',').map(Number); return { x: x! * cell, y: y! * cell }; }));
  // Выравнивание: координаты, отличающиеся меньше snap, сводим к среднему.
  const cluster = (vals: number[]) => {
    const sorted = [...new Set(vals)].sort((a, b) => a - b);
    const map = new Map<number, number>();
    let group: number[] = [];
    const flush = () => { const avg = group.reduce((s, v) => s + v, 0) / group.length; for (const v of group) map.set(v, Math.round(avg)); group = []; };
    for (const v of sorted) { if (group.length && v - group[0]! > snap) flush(); group.push(v); }
    if (group.length) flush();
    return map;
  };
  const mx = cluster(pts.map((p) => p.x));
  const my = cluster(pts.map((p) => p.y));
  pts = pts.map((p) => ({ x: mx.get(p.x)!, y: my.get(p.y)! }));
  return simplifyOrtho(pts);
}

/** Убираем повторы и вершины на прямой. */
function simplifyOrtho(pts: Pt[]): Pt[] {
  let res = pts.filter((p, i) => { const q = pts[(i + 1) % pts.length]!; return p.x !== q.x || p.y !== q.y; });
  let changed = true;
  while (changed && res.length > 3) {
    changed = false;
    for (let i = 0; i < res.length; i++) {
      const a = res[(i - 1 + res.length) % res.length]!;
      const p = res[i]!;
      const b = res[(i + 1) % res.length]!;
      if ((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y) || (p.x === b.x && p.y === b.y)) {
        res = res.filter((_, j) => j !== i);
        changed = true;
        break;
      }
    }
  }
  return res;
}

/** Соседи помещения: сколько пикселей других помещений в полосе d вокруг него (через тонкие перегородки). */
export function roomNeighbors(r: RasterResult, i: number, d: number): Map<number, number> {
  const { width: W, height: H, roomMap } = r;
  const res = new Map<number, number>();
  const xs = r.rooms[i]!.polygon.map((p) => p.x);
  const ys = r.rooms[i]!.polygon.map((p) => p.y);
  const x0 = Math.max(0, Math.floor(Math.min(...xs)) - d);
  const x1 = Math.min(W - 1, Math.ceil(Math.max(...xs)) + d);
  const y0 = Math.max(0, Math.floor(Math.min(...ys)) - d);
  const y1 = Math.min(H - 1, Math.ceil(Math.max(...ys)) + d);
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const m: Mask = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) m[y * bw + x] = roomMap[(y + y0) * W + x + x0] === i ? 1 : 0;
  const grown = dilate(m, bw, bh, 2 * d + 1, 2 * d + 1);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    if (!grown[y * bw + x]) continue;
    const j = roomMap[(y + y0) * W + x + x0]!;
    if (j >= 0 && j !== i) res.set(j, (res.get(j) ?? 0) + 1);
  }
  return res;
}

/**
 * Слияние помещений: into[i] — в какое помещение войдёт i. Пиксели группы объединяются, щели между
 * ними (тонкая линия, перемычка) закрываются, контур строится заново; проёмы внутри группы убираются.
 */
export function mergeRooms(r: RasterResult, into: number[]): RasterResult {
  const { width: W, height: H } = r;
  const root = (i: number): number => (into[i] === i ? i : root(into[i]!));
  const groups = new Map<number, number[]>();
  r.rooms.forEach((_, i) => { const t = root(i); groups.set(t, [...(groups.get(t) ?? []), i]); });
  const newIndex = new Map<number, number>();
  const rooms: RasterResult['rooms'] = [];
  const roomMap = new Int32Array(W * H).fill(-1);
  const T = r.thinWallPx;
  for (const [t, members] of groups) {
    newIndex.set(t, rooms.length);
    const idx = rooms.length;
    if (members.length === 1) {
      rooms.push(r.rooms[t]!);
      for (let i = 0; i < W * H; i++) if (r.roomMap[i] === t) roomMap[i] = idx;
      continue;
    }
    const set = new Set(members);
    let bx0 = W, by0 = H, bx1 = 0, by1 = 0;
    for (const m of members) for (const p of r.rooms[m]!.polygon) { bx0 = Math.min(bx0, p.x); by0 = Math.min(by0, p.y); bx1 = Math.max(bx1, p.x); by1 = Math.max(by1, p.y); }
    const pad = Math.ceil(T * 3) + 2;
    const x0 = Math.max(0, Math.floor(bx0) - pad);
    const y0 = Math.max(0, Math.floor(by0) - pad);
    const x1 = Math.min(W - 1, Math.ceil(bx1) + pad);
    const y1 = Math.min(H - 1, Math.ceil(by1) + pad);
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    let m: Mask = new Uint8Array(bw * bh);
    let n = 0;
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (set.has(r.roomMap[(y + y0) * W + x + x0]!)) { m[y * bw + x] = 1; n++; }
    // Закрытие щелей между кусками (линия мебели, перемычка — не толще пары перегородок).
    const k = Math.max(3, Math.round(T * 2.5)) | 1;
    m = erode(dilate(m, bw, bh, k, k), bw, bh, k, k);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (m[y * bw + x]) { const i = (y + y0) * W + x + x0; if (roomMap[i]! < 0) roomMap[i] = idx; }
    let poly = traceOrthogonal(m, bw, bh, Math.max(1, Math.round(T / 2)), T * 0.9);
    poly = removeShallowSteps(poly, r.wallThicknessPx * 1.3).map((p) => ({ x: p.x + x0, y: p.y + y0 }));
    const cx = poly.reduce((a, p) => a + p.x, 0) / poly.length;
    const cy = poly.reduce((a, p) => a + p.y, 0) / poly.length;
    rooms.push({ polygon: poly, areaPx: n, center: { x: cx, y: cy } });
  }
  const mapRoom = (i: number) => newIndex.get(root(i))!;
  const openings = r.openings
    .map((o) => ({ ...o, rooms: o.rooms.map(mapRoom) }))
    .filter((o) => !(o.kind === 'door' && o.rooms[0] === o.rooms[1]));
  return { ...r, rooms, openings, roomMap };
}

/** Отсечение многоугольника полуплоскостью (axis = 'x' | 'y', оставляем v ≤ at при keepLow). */
export function clipHalf(poly: Pt[], axis: 'x' | 'y', at: number, keepLow: boolean): Pt[] {
  const inside = (p: Pt) => (keepLow ? p[axis] <= at : p[axis] >= at);
  const res: Pt[] = [];
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length]!;
    const ia = inside(a);
    const ib = inside(b);
    if (ia) res.push(a);
    if (ia !== ib) {
      const t = (at - a[axis]) / (b[axis] - a[axis]);
      res.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  });
  return simplifyOrtho(res.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })));
}

export function polygonArea(poly: Pt[]): number {
  let s = 0;
  poly.forEach((a, i) => { const b = poly[(i + 1) % poly.length]!; s += a.x * b.y - b.x * a.y; });
  return Math.abs(s) / 2;
}

/** Площади двух частей помещения при разрезе по оси (пиксели²). */
export function cutAreas(r: RasterResult, i: number, axis: 'x' | 'y', at: number): [number, number] {
  const poly = r.rooms[i]!.polygon;
  return [polygonArea(clipHalf(poly, axis, at, true)), polygonArea(clipHalf(poly, axis, at, false))];
}

/** Доля линии разреза (внутри помещения), под которой есть линия или стена — пунктир, кусок стены. */
export function cutEvidence(r: RasterResult, i: number, axis: 'x' | 'y', at: number): number {
  const { width: W, height: H } = r;
  const poly = r.rooms[i]!.polygon;
  const other = axis === 'x' ? poly.map((p) => p.y) : poly.map((p) => p.x);
  const lo = Math.ceil(Math.min(...other));
  const hi = Math.floor(Math.max(...other));
  let n = 0;
  let hit = 0;
  for (let u = lo; u <= hi; u++) {
    const x = axis === 'x' ? Math.round(at) : u;
    const y = axis === 'x' ? u : Math.round(at);
    if (x < 0 || y < 0 || x >= W || y >= H || r.roomMap[y * W + x] !== i) continue;
    n++;
    let found = false;
    for (let d = -2; d <= 2 && !found; d++) {
      const xx = axis === 'x' ? x + d : x;
      const yy = axis === 'x' ? y : y + d;
      if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      const k = yy * W + xx;
      if (r.lines[k] || r.walls[k]) found = true;
    }
    if (found) hit++;
  }
  return n ? hit / n : 0;
}

/** Разрез помещения i по оси: две части вместо одной; проёмы — по сторонам. */
export function splitRoom(r: RasterResult, i: number, axis: 'x' | 'y', at: number): RasterResult {
  const room = r.rooms[i]!;
  const a = clipHalf(room.polygon, axis, at, true);
  const b = clipHalf(room.polygon, axis, at, false);
  const mk = (poly: Pt[]) => {
    const cx = poly.reduce((s, p) => s + p.x, 0) / poly.length;
    const cy = poly.reduce((s, p) => s + p.y, 0) / poly.length;
    return { polygon: poly, areaPx: polygonArea(poly), center: { x: cx, y: cy } };
  };
  const rooms = [...r.rooms];
  rooms[i] = mk(a);
  const j = rooms.length;
  rooms.push(mk(b));
  const roomMap = r.roomMap.slice();
  const { width: W } = r;
  for (let k = 0; k < roomMap.length; k++) {
    if (roomMap[k] !== i) continue;
    const v = axis === 'x' ? k % W : Math.floor(k / W);
    if (v > at) roomMap[k] = j;
  }
  const openings = r.openings.map((o) => ({ ...o, rooms: o.rooms.map((q) => (q === i && o.at[axis] > at ? j : q)) }));
  return { ...r, rooms, roomMap, openings };
}
