// Подложка: чертёж DXF или картинка (скан БТИ, фото, скриншот PDF), по которой обводят помещения.
// Хранится отдельно от проекта: может быть большой и не нужна в файле проекта.

import { detectRooms, parseDxf, type DxfDrawing, type Pt, type Segment } from '@el-prot/engine';

export type Underlay =
  | { kind: 'dxf'; name: string; segments: Segment[]; opacity: number; visible: boolean }
  | { kind: 'image'; name: string; src: string; x: number; y: number; widthMm: number; heightMm: number; opacity: number; visible: boolean; calibrated?: boolean;
      /** Поворот картинки вокруг её центра, градусы (выравнивание перекошенного скана). */
      rotationDeg?: number };

const KEY = 'el-prot:underlay:v1';

export function loadUnderlay(): Underlay | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Underlay) : null;
  } catch {
    return null;
  }
}

/** Возвращает false, если подложка слишком большая для хранилища браузера. */
export function saveUnderlay(u: Underlay | null): boolean {
  try {
    if (u) localStorage.setItem(KEY, JSON.stringify(u));
    else localStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}

export interface DxfImport { underlay: Underlay; rooms: Pt[][]; drawing: DxfDrawing }

export function importDxf(name: string, text: string): DxfImport {
  const drawing = parseDxf(text);
  if (drawing.segments.length === 0) throw new Error('В файле нет линий (поддерживаются LINE, POLYLINE, LWPOLYLINE, ARC, CIRCLE, блоки)');
  return { underlay: { kind: 'dxf', name, segments: drawing.segments, opacity: 0.7, visible: true }, rooms: detectRooms(drawing), drawing };
}

export function importImage(name: string, file: File, widthGuessMm: number): Promise<Underlay> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error('Не удалось прочитать картинку'));
    r.onload = () => {
      const src = String(r.result);
      const img = new Image();
      img.onload = () => {
        const heightMm = (widthGuessMm * img.naturalHeight) / img.naturalWidth;
        resolve({ kind: 'image', name, src, x: 0, y: 0, widthMm: widthGuessMm, heightMm, opacity: 0.6, visible: true });
      };
      img.onerror = () => reject(new Error('Формат картинки не поддерживается'));
      img.src = src;
    };
    r.readAsDataURL(file);
  });
}

/** Масштабирование подложки вокруг точки a с коэффициентом k (калибровка по известному размеру). */
export function scaleUnderlay(u: Underlay, a: Pt, k: number): Underlay {
  if (u.kind === 'dxf') {
    return { ...u, segments: u.segments.map(([x1, y1, x2, y2]) => [a.x + (x1 - a.x) * k, a.y + (y1 - a.y) * k, a.x + (x2 - a.x) * k, a.y + (y2 - a.y) * k]) };
  }
  return { ...u, x: a.x + (u.x - a.x) * k, y: a.y + (u.y - a.y) * k, widthMm: u.widthMm * k, heightMm: u.heightMm * k, calibrated: true };
}

export function moveUnderlay(u: Underlay, d: Pt): Underlay {
  if (u.kind === 'dxf') return { ...u, segments: u.segments.map(([x1, y1, x2, y2]) => [x1 + d.x, y1 + d.y, x2 + d.x, y2 + d.y]) };
  return { ...u, x: u.x + d.x, y: u.y + d.y };
}

/** Концы отрезков DXF — точки привязки при обводке. */
export function underlaySnapPoints(u: Underlay | null): Pt[] {
  if (!u || u.kind !== 'dxf' || !u.visible) return [];
  const seen = new Set<string>();
  const res: Pt[] = [];
  for (const [x1, y1, x2, y2] of u.segments) {
    for (const p of [{ x: x1, y: y1 }, { x: x2, y: y2 }]) {
      const k = `${Math.round(p.x / 5)},${Math.round(p.y / 5)}`;
      if (!seen.has(k)) { seen.add(k); res.push(p); }
    }
  }
  return res;
}
