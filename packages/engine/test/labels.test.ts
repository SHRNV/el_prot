import { describe, expect, it } from 'vitest';
import { demoFlat, designProject } from '../src/index.js';
import { idRange, overlap } from '../src/render/labels.js';
import { fitPlan, planLabelLayout } from '../src/render/sheets.js';

const { placement } = designProject(demoFlat, { phases: 1, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4, inputBreakerA: 63 });
const v = fitPlan(demoFlat, { x: 26, y: 19, w: 291, h: 241 });
const isLight = (k: string) => /switch|lamp|light/.test(k);

describe.each([
  ['розетки', placement.points.filter((p) => !isLight(p.kind) && p.kind !== 'blank')],
  ['освещение', placement.points.filter((p) => isLight(p.kind))],
])('подписи на плане: %s', (_name, pts) => {
  const { labels, symbols } = planLabelLayout(demoFlat, v, pts, pts.filter((p) => p.kind !== 'ceiling-light'));
  it('не закрывают значки', () => {
    expect(labels.length).toBeGreaterThan(10);
    expect(labels.filter((l) => symbols.some((s) => overlap(l.box, s) > 0)).map((l) => l.text)).toEqual([]);
  });
  it('не накладываются друг на друга', () => {
    expect(labels.flatMap((a, i) => labels.slice(i + 1).filter((b) => overlap(a.box, b.box) > 0).map((b) => `${a.text} / ${b.text}`))).toEqual([]);
  });
});

it('диапазон позиций — по номерам, с пропусками', () => {
  const ids = (...n: string[]) => idRange(n.map((x) => ({ id: `L.${x}` })));
  expect(ids('10', '11', '06', '07')).toBe('L.06…07, 10…11');
  expect(ids('15', '14')).toBe('L.14…15');
  expect(ids('03')).toBe('L.03');
});
