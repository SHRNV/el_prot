import { describe, expect, it } from 'vitest';
import { buildPanel, type HouseInput } from '../src/panel/build.js';
import { appliance, forgottenChecklist, toLoad } from '../src/catalog/appliances.js';
import type { CircuitInput } from '../src/model.js';

const sockets = (id: string, powerW: number): CircuitInput => ({
  id, name: `Розетки ${id}`, kind: 'sockets', install: 'C', lengthM: 15, loads: [{ name: 'Нагрузка', powerW }],
});

describe('buildPanel', () => {
  it('квартира 1ф: розетки под общими УЗО по 4 линии, стиралка — свой диф', () => {
    const house: HouseInput = {
      supply: { phases: 1, allowedPowerKW: 10, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4 },
      circuits: [
        ...['S1', 'S2', 'S3', 'S4', 'S5'].map((id) => sockets(id, 1000)),
        { id: 'W', name: 'Стиралка', kind: 'dedicated', viaSocket: true, install: 'C', lengthM: 10, environment: 'wet',
          loads: [toLoad(appliance('washer'))] },
        { id: 'L', name: 'Свет', kind: 'lighting', install: 'C', lengthM: 20, loads: [{ name: 'LED', powerW: 500 }] },
      ],
    };
    const p = buildPanel(house);
    const shared = p.rcdGroups.filter((g) => g.device === 'rcd');
    expect(shared.map((g) => g.circuitIds.length)).toEqual([4, 1]);
    expect(p.rcdGroups.find((g) => g.circuitIds.includes('W'))?.device).toBe('rcbo');
    expect(p.circuits.find((c) => c.id === 'L')?.rcdGroupId).toBeUndefined();
    expect(p.circuits.every((c) => c.phase === 'L1')).toBe(true);
    expect(p.supply.inputBreaker.ratingA).toBe(50); // 10 кВт / 230 В = 43,5 А
  });

  it('дом 3ф: трёхфазная линия на всех фазах, остальные разложены с перекосом не больше 30 %', () => {
    const house: HouseInput = {
      supply: { phases: 3, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: true, ZeOhm: 0.6 },
      simultaneity: 1,
      circuits: [
        { id: 'SAUNA', name: 'Каменка', kind: 'dedicated', phases: 3, install: 'C', lengthM: 15,
          loads: [toLoad(appliance('sauna-heater'))] },
        ...['A', 'B', 'C', 'D', 'E', 'F'].map((id) => sockets(id, 800)),
      ],
    };
    const p = buildPanel(house);
    expect(p.circuits.find((c) => c.id === 'SAUNA')?.phase).toBe('L1L2L3');
    expect(p.circuits.find((c) => c.id === 'SAUNA')?.cable.cores).toBe(5);
    const loads = Object.values(p.phaseLoadW);
    const avg = loads.reduce((s, x) => s + x, 0) / 3;
    expect((Math.max(...loads) - Math.min(...loads)) / avg).toBeLessThanOrEqual(0.3);
    // все линии одного УЗО — на одной фазе
    for (const g of p.rcdGroups.filter((x) => x.device === 'rcd')) {
      const phases = new Set(p.circuits.filter((c) => g.circuitIds.includes(c.id)).map((c) => c.phase));
      expect(phases.size).toBe(1);
    }
    expect(p.supply.devices.some((d) => d.name.includes('УЗИП тип 1+2'))).toBe(true);
  });

  it('варочная 7,4 кВт на однофазной линии при вводе 25 А — ошибка с советом про 2 фазы', () => {
    const p = buildPanel({
      supply: { phases: 3, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.5 },
      circuits: [{ id: 'HOB', name: 'Варочная', kind: 'dedicated', install: 'C', lengthM: 10,
        loads: [toLoad(appliance('hob-induction'))] }],
    });
    const err = p.notes.find((n) => n.level === 'error');
    expect(err?.text).toContain('2–3 фазы');
  });

  it('превышение разрешённой мощности даёт предупреждение', () => {
    const p = buildPanel({
      supply: { phases: 1, allowedPowerKW: 5, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.5 },
      simultaneity: 1,
      circuits: [
        { id: 'O', name: 'Духовка', kind: 'dedicated', install: 'C', lengthM: 10, loads: [{ name: 'Духовка', powerW: 3500 }] },
        { id: 'W', name: 'Бойлер', kind: 'dedicated', install: 'C', lengthM: 10, loads: [{ name: 'Бойлер', powerW: 2000 }] },
      ],
    });
    expect(p.notes.some((n) => n.text.includes('больше разрешённой'))).toBe(true);
  });

  it('трёхфазный потребитель при однофазном вводе — исключение', () => {
    expect(() =>
      buildPanel({
        supply: { phases: 1, allowedPowerKW: 10, earthing: 'TN-C-S', overheadInput: false },
        circuits: [{ id: 'X', name: 'Котёл', kind: 'dedicated', phases: 3, install: 'C', lengthM: 5,
          loads: [{ name: 'Котёл', powerW: 9000 }] }],
      }),
    ).toThrow();
  });
});

describe('каталог', () => {
  it('чек-лист для прихожей включает робот-пылесос', () => {
    const ids = forgottenChecklist(['hall']).map((x) => x.id);
    expect(ids).toContain('robot-vacuum');
    expect(ids).toContain('lowvoltage-panel');
  });
  it('у каждого потребителя есть положительная мощность и помещения', () => {
    for (const id of ['washer', 'ac', 'robot-vacuum', 'ev-charger']) {
      const x = appliance(id);
      expect(x.powerW).toBeGreaterThan(0);
      expect(x.rooms.length).toBeGreaterThan(0);
    }
  });
});
