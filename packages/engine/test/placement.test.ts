import { describe, expect, it } from 'vitest';
import {
  FRAME_STEP_MM, RULES, bedCenterOffset, bedPoints, countertopSocketHeight, multiPointSwitches, openingBlock, tvZone,
} from '../src/placement/rules.js';

describe('кровать', () => {
  it('ось кровати от стены с окном: 1650 / 1750', () => {
    expect(bedCenterOffset(1600, 'window-wall')).toBe(1650);
    expect(bedCenterOffset(1800, 'window-wall')).toBe(1750);
  });
  it('ось кровати от стены со шкафом: 2450 / 2550', () => {
    expect(bedCenterOffset(1600, 'wardrobe-wall')).toBe(2450);
    expect(bedCenterOffset(1800, 'wardrobe-wall')).toBe(2550);
  });
  it('обычное изголовье: 3 выключателя по центру на 1200, средний — проходной', () => {
    const sw = bedPoints(1600, false).filter((p) => p.heightMm === RULES.headboardSwitchHeight);
    expect(sw.map((p) => p.kind)).toEqual(['switch', 'pass-switch', 'switch']);
    expect(sw[1]!.offsetMm).toBe(0);
  });
  it('высокое изголовье: блоки над тумбами на 700, центр тумбы ±1100 для 160', () => {
    const pts = bedPoints(1600, true).filter((p) => p.heightMm === 700);
    expect(pts).toHaveLength(8);
    const left = pts.filter((p) => p.offsetMm < 0).map((p) => p.offsetMm);
    expect((Math.min(...left) + Math.max(...left)) / 2).toBeCloseTo(-1100);
    expect(pts.filter((p) => p.kind === 'pass-switch')).toHaveLength(2);
  });
});

describe('прочие точки', () => {
  it('блок у проёма: 150 мм от края, шаг рамки, 900 мм', () => {
    const b = openingBlock(['switch', 'switch']);
    expect(b.map((p) => p.offsetMm)).toEqual([150, 150 + FRAME_STEP_MM]);
    expect(b.every((p) => p.heightMm === 900)).toBe(true);
  });
  it('розетки над столешницей сдвигаются вместе со столешницей', () => {
    expect(countertopSocketHeight()).toBe(1100);
    expect(countertopSocketHeight(1000)).toBe(1200);
  });
  it('ТВ-зона: розетки под тумбой на 100 ниже её верха, правый пустой модуль под верхним', () => {
    const { points } = tvZone(1200, 500);
    const blanks = points.filter((p) => p.kind === 'blank');
    expect(blanks).toHaveLength(2);
    expect(blanks[0]!.offsetMm).toBe(blanks[1]!.offsetMm);
    expect(points.filter((p) => p.heightMm === 400 && p.kind === 'socket')).toHaveLength(5);
  });
  it('свет из 4 точек: 2 проходных + 2 перекрёстных', () => {
    expect(multiPointSwitches(4)).toEqual(['pass-switch', 'cross-switch', 'cross-switch', 'pass-switch']);
    expect(multiPointSwitches(1)).toEqual(['switch']);
  });
});
