// Расстановка подписей точек на плане: подпись не должна закрывать ни значок, ни другую подпись.
// Координаты — мм на бумаге.

import type { Pt } from '../plan/model.js';
import type { PointKind } from '../placement/rules.js';

export interface Box { x0: number; y0: number; x1: number; y1: number }

/** Габарит значка из ugo.ts в осях стены: u — вдоль, v — внутрь помещения. */
export function symbolExtent(kind: PointKind): { u0: number; u1: number; v0: number; v1: number } | null {
  switch (kind) {
    case 'socket': case 'socket-ip44': return { u0: -1.5, u1: 1.5, v0: 0, v1: 3.2 };
    case 'usb-socket': return { u0: -1.5, u1: 3.5, v0: 0, v1: 3.2 };
    case 'switch': return { u0: -0.75, u1: 2.3, v0: 0, v1: 4 };
    case 'pass-switch': case 'cross-switch': return { u0: -1.8, u1: 2.3, v0: -0.1, v1: 5.4 };
    case 'lamp-outlet': return { u0: -1.2, u1: 1.2, v0: 0, v1: 3.3 };
    case 'cable-outlet': return { u0: -0.9, u1: 0.9, v0: 0, v1: 1.8 };
    case 'power-outlet': case 'tv': case 'utp': case 'thermostat': case 'intercom': return { u0: -0.85, u1: 0.85, v0: 0, v1: 1.7 };
    case 'blank': case 'ceiling-light': return null;
  }
}

export const boxOf = (pts: Pt[]): Box => ({
  x0: Math.min(...pts.map((p) => p.x)), y0: Math.min(...pts.map((p) => p.y)),
  x1: Math.max(...pts.map((p) => p.x)), y1: Math.max(...pts.map((p) => p.y)),
});

export const overlap = (a: Box, b: Box, gap = 0): number =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + gap) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + gap);

export interface LabelRequest {
  text: string;
  /** Середина блока на линии стены. */
  at: Pt;
  dir: Pt;
  /** Куда уходит подпись от стены. */
  out: Pt;
  /** Значки блока. */
  symbol: Box;
  /** Допустимо ли место (внутри помещения). */
  allowed: (b: Box) => boolean;
}

export interface PlacedLabel { text: string; x: number; y: number; box: Box; leader?: [Pt, Pt] }

export const LABEL_SIZE = 1.7;
const GAP = 0.35;

const labelBox = (c: Pt, w: number): Box => ({ x0: c.x - w / 2, x1: c.x + w / 2, y0: c.y - 0.75, y1: c.y + 0.75 });
const clampTo = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const nearestOn = (b: Box, p: Pt): Pt => ({ x: clampTo(p.x, b.x0, b.x1), y: clampTo(p.y, b.y0, b.y1) });

/** Сколько мм отрезка проходит по рамке. */
function crossing(a: Pt, b: Pt, box: Box): number {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.max(2, Math.ceil(len / 0.3));
  let hits = 0;
  for (let i = 0; i <= n; i++) {
    const x = a.x + ((b.x - a.x) * i) / n;
    const y = a.y + ((b.y - a.y) * i) / n;
    if (x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1) hits++;
  }
  return (hits / (n + 1)) * len;
}

/**
 * Для каждой подписи — ближайшее к своему блоку свободное место; если пришлось отойти, добавляется выноска.
 * hard — чужие и свои значки, названия помещений; soft — тонкие линии, пересекать их можно, но лучше не надо.
 */
export function placeLabels(reqs: LabelRequest[], hard: Box[], soft: Pt[] = []): PlacedLabel[] {
  const placed: PlacedLabel[] = [];
  for (const r of reqs) {
    const w = r.text.length * LABEL_SIZE * 0.48;
    const half = Math.abs(r.out.x) > Math.abs(r.out.y) ? w / 2 : 0.75;
    let best: { cost: number; label: PlacedLabel } | null = null;
    for (let depth = 0.6; depth <= 16; depth += 0.5) {
      for (let k = 0; k <= 48; k++) {
        const along = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.7;
        const c = { x: r.at.x + r.dir.x * along + r.out.x * (depth + half), y: r.at.y + r.dir.y * along + r.out.y * (depth + half) };
        const box = labelBox(c, w);
        const near = nearestOn(box, { x: (r.symbol.x0 + r.symbol.x1) / 2, y: (r.symbol.y0 + r.symbol.y1) / 2 });
        const from = nearestOn(r.symbol, near);
        const dist = Math.hypot(near.x - from.x, near.y - from.y);
        let cost = dist + Math.abs(along) * 0.15;
        if (best && cost >= best.cost) continue;
        let clash = r.allowed(box) ? 0 : 50;
        for (const b of hard) clash += overlap(box, b, GAP);
        for (const p of placed) clash += overlap(box, p.box, GAP);
        cost += clash * 100;
        if (best && cost >= best.cost) continue;
        for (const p of soft) if (p.x > box.x0 && p.x < box.x1 && p.y > box.y0 && p.y < box.y1) cost += 0.4;
        const leader: [Pt, Pt] | undefined = dist > 1.6 ? [from, near] : undefined;
        if (leader) {
          cost += 1;
          for (const b of hard) if (b !== r.symbol) cost += crossing(from, near, b) * 3;
          for (const p of placed) cost += crossing(from, near, p.box) * 6;
        }
        if (!best || cost < best.cost) best = { cost, label: { text: r.text, x: c.x, y: c.y + 0.55, box, ...(leader ? { leader } : {}) } };
      }
    }
    placed.push(best!.label);
  }
  return placed;
}

/** Позиции блока: «L.06…13», с пропусками — «L.06…08, 10…13». Порядок — по номеру, а не по месту на стене. */
export function idRange(cl: { id: string }[]): string {
  const prefix = cl[0]!.id.slice(0, cl[0]!.id.lastIndexOf('.') + 1);
  const nums = cl.map((p) => p.id.split('.').pop()!).sort((a, b) => Number(a) - Number(b));
  const runs: string[][] = [];
  for (const n of nums) {
    const last = runs[runs.length - 1];
    if (last && Number(n) === Number(last[last.length - 1]) + 1) last.push(n);
    else runs.push([n]);
  }
  return prefix + runs.map((r) => (r.length > 1 ? `${r[0]}…${r[r.length - 1]}` : r[0])).join(', ');
}
