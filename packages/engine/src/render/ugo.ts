// Условные графические обозначения. Все размеры — мм на бумаге.
//
// planSymbol: изображение на плане по ГОСТ 21.210-2014 (табл. 4–7). Локальные координаты:
// ось u — вдоль стены, ось v — внутрь помещения; основание символа лежит на линии стены (v = 0).
// frontIcon: вид спереди для развёрток (рамка модуля в масштабе + понятный значок).

import type { PointKind } from '../placement/rules.js';

export const LINE = { thick: 0.35, main: 0.25, thin: 0.13, hair: 0.09 };

const R = 1.5; // радиус полукруга розетки, мм
const STEM = 1.6;
const SW_R = 0.75; // кружок выключателя
const SW_LEN = 2.6;

/** Розетка скрытой установки с защитным контактом (ГОСТ 21.210, табл. 5, п. 9в): отвод сквозь полукруг + планка. */
function socketPlan(opts: { filled?: boolean; double?: boolean }): string {
  const dome = `<path d="M${-R},0 A${R},${R} 0 0 1 ${R},0 Z" fill="${opts.filled ? 'currentColor' : 'none'}"/>`;
  // Полукруг обращён внутрь помещения: в локальных осях v растёт внутрь, поэтому дуга идёт через (0, R).
  const domeIn = dome.replace(`0 0 1 ${R},0`, `0 0 0 ${R},0`);
  const stems = (opts.double ? [-0.55, 0.55] : [0]).map((u) => {
    const top = R + STEM;
    return `<line x1="${u}" y1="0" x2="${u}" y2="${top}"/><line x1="${u - 0.75}" y1="${top}" x2="${u + 0.75}" y2="${top}"/>`;
  });
  return domeIn + stems.join('');
}

/** Выключатель скрытой установки (табл. 5, п. 3): кружок у стены, наклонный отвод с поперечной планкой. */
function switchPlan(opts: { pass?: boolean; cross?: boolean; filled?: boolean }): string {
  const cx = 0;
  const cy = opts.pass || opts.cross ? SW_R + 1.4 : SW_R;
  const a = Math.PI / 3; // 60° к стене
  const arm = (dir: 1 | -1) => {
    const ex = cx + dir * Math.cos(a) * (SW_R + SW_LEN);
    const ey = cy + Math.sin(a) * (SW_R + SW_LEN);
    const sx = cx + dir * Math.cos(a) * SW_R;
    const sy = cy + Math.sin(a) * SW_R;
    // Планка перпендикулярно отводу.
    const px = -Math.sin(a) * dir * 0.6;
    const py = Math.cos(a) * 0.6;
    return `<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}"/><line x1="${ex - px}" y1="${ey - py}" x2="${ex + px}" y2="${ey + py}"/>`;
  };
  const circle = `<circle cx="${cx}" cy="${cy}" r="${SW_R}" fill="${opts.filled ? 'currentColor' : 'var(--paper, #fff)'}"/>`;
  const cross = opts.cross
    ? `<line x1="${-SW_R * 0.7}" y1="${cy - SW_R * 0.7}" x2="${SW_R * 0.7}" y2="${cy + SW_R * 0.7}"/><line x1="${-SW_R * 0.7}" y1="${cy + SW_R * 0.7}" x2="${SW_R * 0.7}" y2="${cy - SW_R * 0.7}"/>`
    : '';
  // Переключатель (табл. 5, п. 5): отвод проходит сквозь кружок; обратный конец короче, чтобы не уходить в стену.
  const back = () => {
    const len = SW_LEN * 0.55;
    const ex = cx - Math.cos(a) * (SW_R + len);
    const ey = cy - Math.sin(a) * (SW_R + len);
    const sx = cx - Math.cos(a) * SW_R;
    const sy = cy - Math.sin(a) * SW_R;
    const px = -Math.sin(a) * 0.6;
    const py = Math.cos(a) * 0.6;
    return `<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}"/><line x1="${ex - px}" y1="${ey - py}" x2="${ex + px}" y2="${ey + py}"/>`;
  };
  return arm(1) + (opts.pass || opts.cross ? back() : '') + circle + cross;
}

/** Нестандартные изделия — квадрат с буквами (ГОСТ 21.210, п. 4.7: допускается с пояснением). */
function boxPlan(text: string, filled = false): string {
  const s = 1.7;
  return `<rect x="${-s / 2}" y="0" width="${s}" height="${s}" fill="${filled ? 'currentColor' : 'var(--paper, #fff)'}"/>` +
    `<text x="0" y="${s * 0.72}" font-size="${text.length > 2 ? 0.8 : 1.05}" text-anchor="middle" stroke="none" fill="${filled ? 'var(--paper, #fff)' : 'currentColor'}" class="sym-t">${text}</text>`;
}

/** Вывод кабеля: кружок с точкой (поясняется в условных обозначениях). */
function outletPlan(): string {
  return `<circle cx="0" cy="${0.9}" r="0.9" fill="var(--paper, #fff)"/><circle cx="0" cy="0.9" r="0.28" fill="currentColor" stroke="none"/>`;
}

/** Настенный светильник (бра): кружок на кронштейне. */
function wallLampPlan(): string {
  return `<line x1="0" y1="0" x2="0" y2="0.9"/><circle cx="0" cy="2.1" r="1.2" fill="var(--paper, #fff)"/><line x1="-0.85" y1="1.25" x2="0.85" y2="2.95"/><line x1="-0.85" y1="2.95" x2="0.85" y2="1.25"/>`;
}

export function planSymbol(kind: PointKind, opts: { usb?: boolean } = {}): string {
  switch (kind) {
    case 'socket': return socketPlan({});
    case 'usb-socket': return socketPlan({}) + `<text x="${R + 0.4}" y="${R + 0.6}" font-size="1" stroke="none" fill="currentColor" class="sym-t">USB</text>`;
    case 'socket-ip44': return socketPlan({ filled: true });
    case 'power-outlet': return boxPlan('С', true);
    case 'switch': return switchPlan({});
    case 'pass-switch': return switchPlan({ pass: true });
    case 'cross-switch': return switchPlan({ cross: true });
    case 'lamp-outlet': return wallLampPlan();
    case 'cable-outlet': return outletPlan();
    case 'tv': return boxPlan('TV');
    case 'utp': return boxPlan('LAN');
    case 'thermostat': return boxPlan('t°');
    case 'intercom': return boxPlan('ВД');
    case 'blank': return '';
    case 'ceiling-light': return '';
  }
}

/** Потолочный светильник (табл. 6, п. 3: светодиодный, форма отличная от линейной) — в координатах плана. */
export function ceilingLightPlan(cx: number, cy: number, r = 2.2): string {
  return `<g class="sym"><circle cx="${cx}" cy="${cy}" r="${r}" fill="var(--paper, #fff)"/>` +
    `<line x1="${cx - r * 0.35}" y1="${cy - r * 0.94}" x2="${cx - r * 0.35}" y2="${cy + r * 0.94}"/>` +
    `<line x1="${cx + r * 0.35}" y1="${cy - r * 0.94}" x2="${cx + r * 0.35}" y2="${cy + r * 0.94}"/></g>`;
}

/** Точечный светильник на плане: маленький круг с точкой. */
export function spotLightPlan(cx: number, cy: number, r = 1.3): string {
  return `<g class="sym"><circle cx="${cx}" cy="${cy}" r="${r}" fill="var(--paper, #fff)"/><circle cx="${cx}" cy="${cy}" r="${r * 0.3}" fill="currentColor"/></g>`;
}

/**
 * Вид спереди на развёртке: рамка модуля 71 мм в масштабе и значок.
 * (cx, cy) — центр модуля на бумаге, s — сторона модуля на бумаге.
 */
export function frontIcon(kind: PointKind, cx: number, cy: number, s: number): string {
  const h = s / 2;
  const frame = `<rect x="${cx - h}" y="${cy - h}" width="${s}" height="${s}" rx="${s * 0.12}" class="mod"/>`;
  const r = s * 0.3;
  const dot = (x: number, y: number, rr = s * 0.055) => `<circle cx="${x}" cy="${y}" r="${rr}" fill="currentColor" stroke="none"/>`;
  const txt = (t: string, size = s * 0.36) => `<text x="${cx}" y="${cy + size * 0.36}" font-size="${size}" text-anchor="middle" stroke="none" fill="currentColor" class="sym-t">${t}</text>`;
  switch (kind) {
    case 'socket':
      return frame + `<circle cx="${cx}" cy="${cy}" r="${r}"/>` + dot(cx - r * 0.45, cy) + dot(cx + r * 0.45, cy);
    case 'usb-socket':
      return frame + `<circle cx="${cx}" cy="${cy - s * 0.06}" r="${r * 0.85}"/>` + dot(cx - r * 0.4, cy - s * 0.06) + dot(cx + r * 0.4, cy - s * 0.06) +
        `<rect x="${cx - s * 0.12}" y="${cy + s * 0.3}" width="${s * 0.24}" height="${s * 0.08}" fill="currentColor" stroke="none"/>`;
    case 'socket-ip44':
      return frame + `<circle cx="${cx}" cy="${cy}" r="${r}" class="ip44"/>` + dot(cx - r * 0.45, cy) + dot(cx + r * 0.45, cy) +
        `<line x1="${cx - h * 0.8}" y1="${cy - h * 0.72}" x2="${cx + h * 0.8}" y2="${cy - h * 0.72}"/>`;
    case 'power-outlet':
      return frame.replace('class="mod"', 'class="mod power"') + txt('С', s * 0.5);
    case 'switch':
      return frame + `<rect x="${cx - h * 0.55}" y="${cy - h * 0.7}" width="${s * 0.55}" height="${s * 0.7}" rx="${s * 0.05}"/>`;
    case 'pass-switch':
      return frame + `<rect x="${cx - h * 0.55}" y="${cy - h * 0.7}" width="${s * 0.55}" height="${s * 0.7}" rx="${s * 0.05}"/>` +
        `<path d="M${cx},${cy - s * 0.2} l${-s * 0.08},${s * 0.1} M${cx},${cy - s * 0.2} l${s * 0.08},${s * 0.1} M${cx},${cy + s * 0.2} l${-s * 0.08},${-s * 0.1} M${cx},${cy + s * 0.2} l${s * 0.08},${-s * 0.1}"/>`;
    case 'cross-switch':
      return frame + `<rect x="${cx - h * 0.55}" y="${cy - h * 0.7}" width="${s * 0.55}" height="${s * 0.7}" rx="${s * 0.05}"/>` +
        `<path d="M${cx - s * 0.13},${cy - s * 0.18} L${cx + s * 0.13},${cy + s * 0.18} M${cx - s * 0.13},${cy + s * 0.18} L${cx + s * 0.13},${cy - s * 0.18}"/>`;
    case 'tv':
      return frame + `<circle cx="${cx}" cy="${cy}" r="${r * 0.75}"/>` + dot(cx, cy, s * 0.07) + `<text x="${cx}" y="${cy + h * 0.92}" font-size="${s * 0.2}" text-anchor="middle" stroke="none" fill="currentColor" class="sym-t">TV</text>`;
    case 'utp':
      return frame + `<rect x="${cx - s * 0.2}" y="${cy - s * 0.15}" width="${s * 0.4}" height="${s * 0.28}"/>` + `<text x="${cx}" y="${cy + h * 0.92}" font-size="${s * 0.2}" text-anchor="middle" stroke="none" fill="currentColor" class="sym-t">LAN</text>`;
    case 'thermostat':
      return frame + txt('t°', s * 0.42);
    case 'intercom':
      return `<rect x="${cx - s * 1.1}" y="${cy - s * 1.4}" width="${s * 2.2}" height="${s * 2.8}" rx="${s * 0.1}" class="mod"/>` +
        `<rect x="${cx - s * 0.8}" y="${cy - s * 1.1}" width="${s * 1.6}" height="${s * 1.4}"/>` + `<text x="${cx}" y="${cy + s * 0.95}" font-size="${s * 0.35}" text-anchor="middle" stroke="none" fill="currentColor" class="sym-t">ВД</text>`;
    case 'lamp-outlet':
    case 'cable-outlet':
      return `<circle cx="${cx}" cy="${cy}" r="${s * 0.32}" class="mod"/><path d="M${cx - s * 0.22},${cy - s * 0.22} L${cx + s * 0.22},${cy + s * 0.22} M${cx - s * 0.22},${cy + s * 0.22} L${cx + s * 0.22},${cy - s * 0.22}"/>`;
    case 'blank':
      return frame;
    case 'ceiling-light':
      return '';
  }
}

export const KIND_NAMES: Record<PointKind, string> = {
  socket: 'Розетка скрытой установки с защитным контактом, 16 А',
  'usb-socket': 'Розетка с защитным контактом и USB',
  'socket-ip44': 'Розетка с защитным контактом и крышкой, IP44',
  'power-outlet': 'Силовой вывод / силовая розетка (варочная, духовка)',
  switch: 'Выключатель одноклавишный скрытой установки',
  'pass-switch': 'Переключатель проходной (на два направления)',
  'cross-switch': 'Переключатель перекрёстный',
  'lamp-outlet': 'Вывод под настенный светильник (бра)',
  'cable-outlet': 'Вывод кабеля (подсветка, кондиционер, вентилятор, нагреватель)',
  'ceiling-light': 'Светильник потолочный',
  tv: 'Розетка телевизионная',
  utp: 'Розетка компьютерная RJ45',
  blank: 'Заглушка (под канал)',
  thermostat: 'Терморегулятор тёплого пола',
  intercom: 'Монитор видеодомофона',
};
