// Сборка щита: ввод, группы УЗО/дифавтоматов, раскладка по фазам, баланс, модули, кабель.

import { designCircuit, type CircuitResult, type Earthing } from '../calc/circuit.js';
import type { CircuitInput, Note, Phase, RcdType } from '../model.js';
import { BREAKER_RATINGS, RCD_RATINGS, U0, U_LINE } from '../norms/tables.js';
import { DEFAULT_PROFILE, type PracticeProfile } from '../norms/practice.js';

export interface SupplyInput {
  phases: 1 | 3;
  /** Разрешённая мощность по ТУ, кВт. */
  allowedPowerKW: number;
  earthing: Earthing;
  /** Воздушный ввод (СИП) — повышенный риск перенапряжений. */
  overheadInput: boolean;
  /** Сопротивление петли внешней сети, Ом. По умолчанию 0,8 — осторожная оценка для частного сектора. */
  ZeOhm?: number;
  /** Деревянный или каркасный дом. */
  woodenBuilding?: boolean;
  /** Номинал вводного автомата из ТУ, А. */
  inputBreakerA?: number;
}

export interface HouseInput {
  supply: SupplyInput;
  circuits: CircuitInput[];
  /**
   * Коэффициент одновременности по дому поверх коэффициентов спроса потребителей.
   * По умолчанию 0,6 — допущение для частного дома, уточняется по сценариям жильцов.
   */
  simultaneity?: number;
  /** Мастер-выключатель у входа: импульсное реле / контактор на неприоритетные группы. */
  masterSwitch?: boolean;
  /** УЗО влажных зон (режим Pro). */
  wetRcdMa?: 'auto' | 10 | 30;
  /** Профиль практики. По умолчанию — практика монтажа. */
  profile?: PracticeProfile;
}

export type PhaseSlot = Phase | 'L1L2L3';

export interface RcdGroup {
  id: string;
  /** rcd — УЗО на несколько линий, rcbo — дифавтомат на одну линию. */
  device: 'rcd' | 'rcbo';
  ratingA: number;
  sensitivityMa: 10 | 30;
  type: RcdType;
  poles: 2 | 4;
  phase: PhaseSlot;
  circuitIds: string[];
}

export interface PanelCircuit extends CircuitResult {
  phase: PhaseSlot;
  /** id группы УЗО/дифавтомата, если линия под защитой. */
  rcdGroupId?: string;
}

export interface PanelResult {
  supply: {
    phases: 1 | 3;
    earthing: Earthing;
    inputBreaker: { ratingA: number; poles: 2 | 3 | 4; curve: 'C' };
    devices: { name: string; modules: number; note?: string }[];
  };
  circuits: PanelCircuit[];
  rcdGroups: RcdGroup[];
  phaseLoadW: Record<Phase, number>;
  installedKW: number;
  /** Σ P·Kспроса. */
  demandKW: number;
  /** demandKW × коэффициент одновременности — сравнивается с разрешённой мощностью. */
  designKW: number;
  simultaneity: number;
  allowedKW: number;
  modules: { used: number; withReserve: number; enclosure: number };
  cable: { mark: string; meters: number }[];
  notes: Note[];
}

const PHASES = ['L1', 'L2', 'L3'] as const;
const MAX_CIRCUITS_PER_RCD = 4;
const CABLE_MARGIN = 1.2; // запас на подъёмы, опуски и разделку
const ENCLOSURES = [12, 18, 24, 36, 48, 54, 72, 96, 120];

export function buildPanel(house: HouseInput): PanelResult {
  const { supply } = house;
  const notes: Note[] = [];
  const ZeOhm = supply.ZeOhm ?? 0.8;
  if (supply.ZeOhm === undefined) {
    notes.push({ level: 'warn', text: 'Сопротивление внешней сети не задано, принято 0,8 Ом. Измерьте петлю фаза-ноль на вводе.' });
  }
  if (house.circuits.some((c) => (c.phases ?? 1) === 3) && supply.phases === 1) {
    throw new Error('Есть трёхфазные потребители, а ввод однофазный');
  }

  const profile = house.profile ?? DEFAULT_PROFILE;
  const designed = house.circuits.map((c) => designCircuit(c, { earthing: supply.earthing, ZeOhm, profile, wetRcdMa: house.wetRcdMa }));

  // 1. Фазы: каждую линию отдельно, крупные первыми, на наименее загруженную фазу (жадный LPT).
  const phaseLoadW: Record<Phase, number> = { L1: 0, L2: 0, L3: 0 };
  const phaseOf = new Map<string, PhaseSlot>();
  for (const c of designed.filter((x) => x.phases === 3)) {
    for (const p of PHASES) phaseLoadW[p] += c.designPowerW / 3;
    phaseOf.set(c.id, 'L1L2L3');
  }
  // Одно помещение — одна фаза (Энерголикбез Lg3lzb9T5oE): балансируем помещениями, а не линиями.
  const roomOf = new Map(house.circuits.map((c) => [c.id, c.room ?? c.id]));
  const byRoom = new Map<string, CircuitResult[]>();
  for (const c of designed.filter((x) => x.phases === 1)) {
    const r = roomOf.get(c.id)!;
    byRoom.set(r, [...(byRoom.get(r) ?? []), c]);
  }
  const roomUnits = [...byRoom.values()]
    .map((cs) => ({ cs, power: sum(cs.map((c) => c.designPowerW)) }))
    .sort((a, b) => b.power - a.power);
  for (const u of roomUnits) {
    const p: Phase =
      supply.phases === 1 ? 'L1' : PHASES.reduce((best, x) => (phaseLoadW[x] < phaseLoadW[best] ? x : best), 'L1' as Phase);
    phaseLoadW[p] += u.power;
    for (const c of u.cs) phaseOf.set(c.id, p);
  }

  // 2. УЗО: свои дифавтоматы и общие УЗО внутри одной фазы (не больше 4 линий и 40 А).
  const rcdGroups: RcdGroup[] = [];
  const groupOf = new Map<string, RcdGroup>();
  let rcboCount = 0;
  let rcdCount = 0;
  for (const c of designed) {
    if (c.rcd.need === 'none' || !c.rcd.own) continue;
    const g: RcdGroup = {
      id: `QFD${++rcboCount}`,
      device: 'rcbo',
      ratingA: c.breaker.ratingA,
      sensitivityMa: c.rcd.sensitivityMa,
      type: c.rcd.type,
      poles: c.phases === 3 ? 4 : 2,
      phase: phaseOf.get(c.id) ?? 'L1',
      circuitIds: [c.id],
    };
    rcdGroups.push(g);
    groupOf.set(c.id, g);
  }
  for (const p of PHASES) {
    // Порядок линий как во входных данных — в анкете они идут по помещениям.
    const shared = designed.filter((c) => c.rcd.need !== 'none' && !c.rcd.own && phaseOf.get(c.id) === p);
    let bucket: CircuitResult[] = [];
    const flush = () => {
      if (bucket.length === 0) return;
      const sumIb = sum(bucket.map((c) => c.designCurrentA));
      const maxIn = Math.max(...bucket.map((c) => c.breaker.ratingA));
      const ratingA = RCD_RATINGS.find((r) => r >= Math.max(sumIb, maxIn) && r >= 25) ?? 63;
      const g: RcdGroup = {
        id: `QD${++rcdCount}`,
        device: 'rcd',
        ratingA,
        sensitivityMa: 30,
        type: bucket.some((c) => c.rcd.type === 'A') ? 'A' : 'AC',
        poles: 2,
        phase: p,
        circuitIds: bucket.map((c) => c.id),
      };
      rcdGroups.push(g);
      for (const c of bucket) groupOf.set(c.id, g);
      bucket = [];
    };
    for (const c of shared) {
      const sumIb = sum(bucket.map((x) => x.designCurrentA)) + c.designCurrentA;
      if (bucket.length >= MAX_CIRCUITS_PER_RCD || sumIb > 40) flush();
      bucket.push(c);
    }
    flush();
  }

  const ko = house.simultaneity ?? 0.6;
  if (house.simultaneity === undefined) {
    notes.push({ level: 'info', text: 'Коэффициент одновременности по дому принят 0,6 (допущение)' });
  }
  for (const p of PHASES) phaseLoadW[p] *= ko;
  const installedKW = sum(designed.map((c) => c.installedPowerW)) / 1000;
  const demandKW = sum(designed.map((c) => c.designPowerW)) / 1000;
  const designKW = demandKW * ko;

  // 3. Ввод.
  const computedInput =
    supply.phases === 3
      ? (supply.allowedPowerKW * 1000) / (Math.sqrt(3) * U_LINE)
      : (supply.allowedPowerKW * 1000) / U0;
  const inputA = supply.inputBreakerA ?? BREAKER_RATINGS.find((r) => r >= computedInput) ?? 100;
  if (!supply.inputBreakerA) {
    notes.push({ level: 'info', text: `Вводной автомат ${inputA} А подобран по мощности; точный номинал указан в ТУ на присоединение` });
  }
  const nonSelective: string[] = [];
  for (const c of designed) {
    const r = c.breaker.ratingA;
    if (r >= inputA) {
      const hint = c.phases === 1 && supply.phases === 3
        ? ' Подключите потребителя на 2–3 фазы (большинство варочных панелей допускают схему 2N~) или ограничьте его мощность.'
        : ' Уменьшите мощность линии или увеличьте мощность по ТУ.';
      notes.push({ level: 'error', text: `«${c.name}»: автомат ${r} А не меньше вводного ${inputA} А.${hint}` });
    } else if (r * 1.6 > inputA) {
      nonSelective.push(`${c.id} (${r} А)`);
    }
  }
  if (nonSelective.length > 0) {
    notes.push({
      level: 'warn',
      text: `Нет селективности с вводным ${inputA} А: ${nonSelective.join(', ')}. При КЗ на этих линиях может отключиться весь дом. Решение: вводной автомат характеристики D или селективный (тип S/E).`,
    });
  }

  if (designKW > supply.allowedPowerKW) {
    notes.push({
      level: 'warn',
      text: `Расчётная мощность ${designKW.toFixed(1)} кВт (Ko = ${ko}) больше разрешённой ${supply.allowedPowerKW} кВт. Нужны реле приоритета (отключение бойлера/тёплого пола при включении плиты) или увеличение мощности по ТУ.`,
    });
  }
  if (supply.phases === 3) {
    const perPhaseW = (supply.allowedPowerKW * 1000) / 3;
    const loads = Object.values(phaseLoadW);
    const over = PHASES.filter((p) => phaseLoadW[p] > perPhaseW);
    if (over.length > 0) {
      const list = over.map((p) => `${p} ${(phaseLoadW[p] / 1000).toFixed(1)} кВт`).join(', ');
      notes.push({ level: 'warn', text: `Перегруз фаз: ${list} при допустимых ${(perPhaseW / 1000).toFixed(1)} кВт на фазу` });
    }
    const avg = sum(loads) / 3;
    const spread = avg > 0 ? (Math.max(...loads) - Math.min(...loads)) / avg : 0;
    if (spread > 0.3) notes.push({ level: 'warn', text: `Перекос фаз ${(spread * 100).toFixed(0)}% — переразложите группы вручную` });
  }

  const devices: PanelResult['supply']['devices'] = [];
  const multi = supply.phases === 3;
  devices.push({ name: `Вводной автомат C${inputA} ${multi ? '3P' : '2P'}`, modules: multi ? 3 : 2 });
  if (supply.overheadInput) {
    devices.push({ name: `УЗИП тип 1+2 ${multi ? '3P+N' : '1P+N'}`, modules: multi ? 4 : 2, note: 'ГОСТ Р 50571.4.44, раздел 443' });
  } else {
    devices.push({ name: `УЗИП тип 2 ${multi ? '3P+N' : '1P+N'}`, modules: multi ? 4 : 2, note: 'рекомендуется' });
  }
  devices.push({ name: `Реле напряжения ${multi ? '3ф' : '1ф'}`, modules: multi ? 3 : 2, note: 'обязательно на практике; с байпасом или надёжное, с уставкой по току (Энерголикбез)' });
  if (house.masterSwitch) {
    devices.push({ name: 'Импульсное реле (контактор) мастер-выключателя', modules: 1, note: 'отключает неприоритетные группы; холодильник, роутер, котёл и защита от протечек остаются (Энерголикбез)' });
  }
  const afdd = designed.filter((c) => c.afdd);
  if (afdd.length > 0) {
    notes.push({ level: 'info', text: `УЗДП на линиях: ${afdd.map((c) => c.id).join(', ')} — после УЗО и автомата, по 2 модуля`, ref: 'Энерголикбез lHZYE0FXW9o; СП 256 (с 2024)' });
  }
  const fireRating = RCD_RATINGS.find((r) => r >= inputA) ?? 100;
  devices.push({
    name: `Противопожарное УЗО ${fireRating} А 100–300 мА тип S ${multi ? '4P' : '2P'}`,
    modules: multi ? 4 : 2,
    note: supply.woodenBuilding ? 'обязательно: деревянный/каркасный дом' : 'обязательно на практике',
  });

  if (supply.earthing === 'TN-C-S') {
    notes.push({ level: 'info', text: 'TN-C-S: разделение PEN на PE и N на вводе, повторное заземление PEN', ref: 'ПУЭ, пп. 1.7.61, 1.7.135' });
  }
  if (supply.earthing === 'TT') {
    notes.push({ level: 'info', text: 'TT: все линии через УЗО; сопротивление заземлителя Ra·IΔn ≤ 50 В', ref: 'ГОСТ Р 50571.4.41, п. 411.5' });
  }
  notes.push({ level: 'info', text: 'Основная система уравнивания потенциалов: ГЗШ, трубы, металлоконструкции', ref: 'ПУЭ, п. 1.7.82' });
  notes.push({ level: 'info', text: 'Щит заводской сборки с паспортом, автоматы на гребёнке; раскладка в щите по помещениям', ref: 'практика монтажа' });
  if (supply.woodenBuilding) {
    notes.push({ level: 'warn', text: 'Деревянный/каркасный дом: скрытая проводка только в металлической трубе или металлорукаве, коробки металлические' });
  }

  // 4. Модули и корпус.
  let used = sum(devices.map((d) => d.modules)) + 2 * afdd.length;
  for (const g of rcdGroups) used += g.device === 'rcbo' ? g.poles : 2;
  for (const c of designed) if (!groupOf.get(c.id) || groupOf.get(c.id)!.device === 'rcd') used += c.breaker.poles;
  notes.push({ level: 'info', text: 'У каждого УЗО своя нейтральная шина; нейтрали разных УЗО не объединять', ref: 'Энерголикбез PvKUQIzOaH0' });
  const withReserve = Math.ceil(used * 1.2);
  const enclosure = ENCLOSURES.find((e) => e >= withReserve) ?? withReserve;

  // 5. Кабель по маркам (оценка до трассировки по плану).
  const cableMap = new Map<string, number>();
  for (const c of designed) {
    const key = `${c.cable.cores}×${c.cable.sectionMm2}`;
    cableMap.set(key, (cableMap.get(key) ?? 0) + c.cable.lengthM * CABLE_MARGIN);
  }
  const cable = [...cableMap.entries()]
    .map(([mark, m]) => ({ mark, meters: Math.ceil(m / 5) * 5 }))
    .sort((a, b) => a.mark.localeCompare(b.mark));
  notes.push({ level: 'info', text: 'Метраж кабеля оценочный (длина до дальней точки × 1,2); точный — после трассировки по плану' });

  const circuits: PanelCircuit[] = designed.map((c) => ({
    ...c,
    phase: phaseOf.get(c.id) ?? 'L1',
    rcdGroupId: groupOf.get(c.id)?.id,
  }));

  return {
    supply: {
      phases: supply.phases,
      earthing: supply.earthing,
      inputBreaker: { ratingA: inputA, poles: multi ? 3 : 2, curve: 'C' },
      devices,
    },
    circuits,
    rcdGroups,
    phaseLoadW: {
      L1: Math.round(phaseLoadW.L1),
      L2: Math.round(phaseLoadW.L2),
      L3: Math.round(phaseLoadW.L3),
    },
    installedKW: round1(installedKW),
    demandKW: round1(demandKW),
    designKW: round1(designKW),
    simultaneity: ko,
    allowedKW: supply.allowedPowerKW,
    modules: { used, withReserve, enclosure },
    cable,
    notes,
  };
}

function sum(xs: number[]): number {
  return xs.reduce((s, x) => s + x, 0);
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}
