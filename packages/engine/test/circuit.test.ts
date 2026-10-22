import { describe, expect, it } from 'vitest';
import { designCircuit, type CircuitOptions } from '../src/calc/circuit.js';
import { groupingFactor, temperatureFactor } from '../src/norms/tables.js';
import { NORMS_ONLY } from '../src/norms/practice.js';

const opts: CircuitOptions = { earthing: 'TN-C-S', ZeOhm: 0.6 };

describe('designCircuit', () => {
  it('освещение: C10, 1,5 мм², без УЗО', () => {
    const r = designCircuit(
      { id: 'L1', name: 'Свет', kind: 'lighting', install: 'C', lengthM: 25, loads: [{ name: 'LED', powerW: 600 }] },
      opts,
    );
    expect(r.breaker).toEqual({ ratingA: 10, curve: 'C', poles: 1 });
    expect(r.cable.sectionMm2).toBe(1.5);
    expect(r.rcd.need).toBe('none');
    expect(r.voltageDropPct).toBeLessThan(3);
  });

  it('розетки: 16 А, 2,5 мм², УЗО обязательно (ПУЭ 7.1.79)', () => {
    const r = designCircuit(
      { id: 'S1', name: 'Розетки', kind: 'sockets', install: 'C', lengthM: 20, loads: [{ name: 'ТВ', powerW: 300 }] },
      opts,
    );
    expect(r.breaker.ratingA).toBe(16);
    expect(r.cable.sectionMm2).toBe(2.5);
    expect(r.rcd.need).toBe('required');
    expect(r.rcd.own).toBe(false);
  });

  it('варочная 7,4 кВт по нормам: 40 А, 6 мм²', () => {
    const r = designCircuit(
      { id: 'H', name: 'Варочная', kind: 'dedicated', install: 'C', lengthM: 10,
        loads: [{ name: 'Индукция', powerW: 7400, demandFactor: 0.65 }] },
      { ...opts, profile: NORMS_ONLY },
    );
    expect(r.currentA).toBeCloseTo(32.2, 1);
    expect(r.breaker.ratingA).toBe(40);
    expect(r.cable.sectionMm2).toBe(6);
    expect(r.rcd.own).toBe(true); // > 25 А — свой дифавтомат
  });

  it('варочная до 6 кВт — 6 мм² / 32 А', () => {
    const r = designCircuit(
      { id: 'H', name: 'Варочная', kind: 'dedicated', practiceLine: 'hob', install: 'C', lengthM: 10,
        loads: [{ name: 'Индукция', powerW: 5800 }] },
      opts,
    );
    expect(r.breaker.ratingA).toBe(32);
    expect(r.cable.sectionMm2).toBe(6);
    expect(r.notes.some((n) => n.level === 'warn')).toBe(false);
  });

  it('варочная 7,4 кВт не влезает в стандарт — 10 мм² / 40 А и предупреждение', () => {
    const r = designCircuit(
      { id: 'H', name: 'Варочная', kind: 'dedicated', practiceLine: 'hob', install: 'C', lengthM: 10,
        loads: [{ name: 'Индукция', powerW: 7400 }] },
      opts,
    );
    expect(r.breaker.ratingA).toBe(40);
    expect(r.cable.sectionMm2).toBe(10);
    expect(r.notes.some((n) => n.level === 'warn' && n.text.includes('до 6 кВт'))).toBe(true);
  });

  it('духовка — 4 мм² / 20 А даже при небольшой мощности', () => {
    const r = designCircuit(
      { id: 'O', name: 'Духовка', kind: 'dedicated', practiceLine: 'oven', install: 'C', lengthM: 10,
        loads: [{ name: 'Духовка', powerW: 3500 }] },
      opts,
    );
    expect(r.breaker).toEqual({ ratingA: 20, curve: 'C', poles: 1 });
    expect(r.cable.sectionMm2).toBe(4);
  });

  it('розетки на автомате B, по нормам — C', () => {
    const c = { id: 'S', name: 'Розетки', kind: 'sockets' as const, install: 'C' as const, lengthM: 15, loads: [] };
    expect(designCircuit(c, opts).breaker.curve).toBe('B');
    expect(designCircuit(c, { ...opts, profile: NORMS_ONLY }).breaker.curve).toBe('C');
  });

  it('автомат и кабель выбираются по полной мощности, а не с коэффициентом спроса', () => {
    const r = designCircuit(
      { id: 'D', name: 'Бойлер', kind: 'dedicated', install: 'C', lengthM: 10,
        loads: [{ name: 'Бойлер', powerW: 3000, demandFactor: 0.3 }] },
      opts,
    );
    expect(r.breaker.ratingA).toBe(16);
    expect(r.cable.sectionMm2).toBe(2.5); // 1,5 мм² по практике — не больше 10 А
  });

  it('длинная линия в гараж: сечение растёт из-за потери напряжения', () => {
    const r = designCircuit(
      { id: 'G', name: 'Гараж', kind: 'sockets', install: 'D1', lengthM: 60, environment: 'outdoor', loads: [] },
      opts,
    );
    expect(r.cable.sectionMm2).toBe(4);
    expect(r.voltageDropPct).toBeLessThanOrEqual(5);
    expect(r.notes.some((n) => n.text.includes('Сечение увеличено'))).toBe(true);
    expect(r.rcd.own).toBe(true); // улица — свой дифавтомат
  });

  it('без УЗО длинная линия должна пройти по петле фаза-ноль — иначе сечение увеличивается', () => {
    const r = designCircuit(
      { id: 'L', name: 'Свет беседки', kind: 'lighting', install: 'C', lengthM: 90, loads: [{ name: 'LED', powerW: 100 }] },
      { earthing: 'TN-C-S', ZeOhm: 1.0 },
    );
    expect(r.rcd.need).toBe('none');
    expect(r.loop.ok).toBe(true);
    expect(r.loop.impedanceOhm).toBeLessThanOrEqual(r.loop.maxOhm);
  });

  it('ванная: УЗО обязательно и свой дифавтомат', () => {
    const r = designCircuit(
      { id: 'B', name: 'Ванная', kind: 'sockets', install: 'C', lengthM: 10, environment: 'wet', loads: [] },
      opts,
    );
    expect(r.rcd.need).toBe('required');
    expect(r.notes.some((n) => n.ref?.includes('50571.7.701'))).toBe(true);
    expect(r.rcd.own).toBe(true);
  });

  it('система TT: УЗО на всех линиях, включая свет', () => {
    const r = designCircuit(
      { id: 'L', name: 'Свет', kind: 'lighting', install: 'C', lengthM: 10, loads: [{ name: 'LED', powerW: 100 }] },
      { earthing: 'TT', ZeOhm: 0.6 },
    );
    expect(r.rcd.need).toBe('required');
  });

  it('пучок из 4 линий в каркасной стене (A1) уменьшает допустимый ток', () => {
    const base = { id: 'X', name: 'X', kind: 'dedicated' as const, lengthM: 10, loads: [{ name: 'Нагрузка', powerW: 4400 }] };
    const free = designCircuit({ ...base, install: 'C' }, opts);
    const bundled = designCircuit({ ...base, install: 'A1', bundled: 4 }, opts);
    expect(free.cable.sectionMm2).toBe(4); // 4400 Вт = 19,1 А → 20 А, на практике 4 мм²
    expect(bundled.cable.sectionMm2).toBeGreaterThan(free.cable.sectionMm2);
  });

  it('розеточная группа с перегрузом даёт ошибку', () => {
    const r = designCircuit(
      { id: 'K', name: 'Кухня', kind: 'sockets', install: 'C', lengthM: 10,
        loads: [{ name: 'Чайник', powerW: 2200 }, { name: 'Духовка', powerW: 3500 }] },
      opts,
    );
    expect(r.notes.some((n) => n.level === 'error')).toBe(true);
  });
});

describe('поправочные коэффициенты', () => {
  it('температура', () => {
    expect(temperatureFactor(30, false)).toBe(1);
    expect(temperatureFactor(35, false)).toBe(0.94);
    expect(temperatureFactor(32, false)).toBe(0.94); // промежуточное — в запас
    expect(temperatureFactor(20, true)).toBe(1);
  });
  it('групповая прокладка', () => {
    expect(groupingFactor(1)).toBe(1);
    expect(groupingFactor(3)).toBe(0.7);
    expect(groupingFactor(10)).toBe(0.45);
  });
});
