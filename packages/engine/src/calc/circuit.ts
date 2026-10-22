// Расчёт одной групповой линии: ток, автомат, сечение, ΔU, петля фаза-ноль, требование УЗО.

import type { BreakerCurve, CircuitInput, CircuitKind, Note, RcdType } from '../model.js';
import {
  BREAKER_RATINGS,
  INSTANT_TRIP_MULTIPLE,
  LAMBDA,
  RHO_CU_70,
  SECTIONS,
  U0,
  U_LINE,
  VDROP_LIMIT_PCT,
  baseAmpacity,
  groupingFactor,
  temperatureFactor,
  type Section,
} from '../norms/tables.js';
import { DEFAULT_PROFILE, type PracticeProfile } from '../norms/practice.js';

export type Earthing = 'TN-C-S' | 'TN-S' | 'TT';

export interface CircuitOptions {
  earthing: Earthing;
  /** Сопротивление внешней сети до ввода (петля), Ом. Лучше измерить на объекте. */
  ZeOhm: number;
  /** Профиль практики. По умолчанию — практика монтажа. */
  profile?: PracticeProfile;
  /** УЗО влажных зон: 'auto' — 10 мА, если позволяет утечка (по умолчанию); 10 или 30 — принудительно. */
  wetRcdMa?: 'auto' | 10 | 30;
}

export type RcdNeed = 'required' | 'recommended' | 'none';

export interface CircuitResult {
  id: string;
  name: string;
  kind: CircuitKind;
  phases: 1 | 3;
  installedPowerW: number;
  designPowerW: number;
  /** Ток при полной мощности потребителей — по нему выбираются автомат и кабель. */
  currentA: number;
  /** Ток с учётом коэффициентов спроса — для УЗО и баланса фаз. */
  designCurrentA: number;
  /** poles: 2 — отключение L и N (влажные зоны). */
  breaker: { ratingA: number; curve: BreakerCurve; poles: 1 | 2 | 3 };
  cable: { sectionMm2: Section; cores: 3 | 5; mark: string; ampacityA: number; lengthM: number };
  voltageDropPct: number;
  loop: { impedanceOhm: number; maxOhm: number; ok: boolean };
  rcd: { need: RcdNeed; sensitivityMa: 10 | 30; type: RcdType; own: boolean; leakageMa: number };
  afdd: boolean;
  notes: Note[];
}

interface Totals {
  installedW: number;
  designW: number;
  currentA: number;
  designCurrentA: number;
  cosPhi: number;
  inrush: boolean;
}

function totals(c: CircuitInput, phases: 1 | 3): Totals {
  let installedW = 0;
  let designW = 0;
  let apparentVA = 0;
  let designVA = 0;
  let inrush = false;
  for (const l of c.loads) {
    const q = l.quantity ?? 1;
    const p = l.powerW * q;
    const pd = p * (l.demandFactor ?? 1);
    installedW += p;
    designW += pd;
    apparentVA += p / (l.cosPhi ?? 1);
    designVA += pd / (l.cosPhi ?? 1);
    inrush ||= l.inrush ?? false;
  }
  const cosPhi = apparentVA > 0 ? installedW / apparentVA : 1;
  const toCurrent = (va: number) => (phases === 3 ? va / (Math.sqrt(3) * U_LINE) : va / U0);
  return { installedW, designW, currentA: toCurrent(apparentVA), designCurrentA: toCurrent(designVA), cosPhi, inrush };
}

function nextRating(currentA: number): number {
  const r = BREAKER_RATINGS.find((x) => x >= currentA);
  if (r === undefined) throw new Error(`Ток ${currentA.toFixed(1)} А выше ряда модульных автоматов`);
  return r;
}

function voltageDropPct(phases: 1 | 3, lengthM: number, section: number, currentA: number, cosPhi: number): number {
  // ГОСТ Р 50571.5.52, прил. G: u = b·(ρ·L/S·cosφ + λ·L·sinφ)·Ib, b = 2 для 1ф, 1 для 3ф (относительно U0).
  const b = phases === 1 ? 2 : 1;
  const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
  const u = b * ((RHO_CU_70 * lengthM) / section * cosPhi + LAMBDA * lengthM * sinPhi) * currentA;
  return (u / U0) * 100;
}

function loopImpedance(ZeOhm: number, lengthM: number, section: number): number {
  // Фаза + PE одного сечения, сопротивление при рабочей температуре — в запас.
  return ZeOhm + (2 * RHO_CU_70 * lengthM) / section;
}

function rcdNeed(c: CircuitInput, earthing: Earthing): { need: RcdNeed; ref?: string } {
  if (earthing === 'TT') return { need: 'required', ref: 'ГОСТ Р 50571.4.41, п. 411.5 (система TT)' };
  if (c.environment === 'wet') return { need: 'required', ref: 'ГОСТ Р 50571.7.701, п. 701.411.3.3' };
  if (c.environment === 'outdoor') return { need: 'required', ref: 'ГОСТ Р 50571.4.41, п. 411.3.3' };
  if (c.kind === 'sockets') return { need: 'required', ref: 'ПУЭ, п. 7.1.79' };
  if (c.ownRcd) return { need: 'required', ref: 'практика: потребитель с водой/металлическим корпусом' };
  if (c.kind === 'dedicated') return { need: 'recommended', ref: 'практика: дополнительная защита силовых потребителей' };
  return { need: 'none' };
}

function cableMark(c: CircuitInput, cores: 3 | 5, section: Section): string {
  const size = `${cores}×${section}`;
  if (c.install === 'D1') return `ВВГнг(А)-LS ${size} в трубе ПНД/ПВД в земле (или бронированный ВБШв ${size})`;
  if (c.environment === 'outdoor') return `ВВГнг(А)-LS ${size} в УФ-стойкой гофре`;
  return `ВВГнг(А)-LS ${size}`;
}

export function designCircuit(c: CircuitInput, opts: CircuitOptions): CircuitResult {
  const notes: Note[] = [];
  const profile = opts.profile ?? DEFAULT_PROFILE;
  const phases = c.phases ?? 1;
  const t = totals(c, phases);
  const inGround = c.install === 'D1';
  const ambient = c.ambientC ?? (inGround ? 20 : 30);
  const kT = temperatureFactor(ambient, inGround);
  const kG = groupingFactor(c.bundled ?? 1);
  const loaded = phases === 3 ? 3 : 2;

  // 1. Номинал автомата и минимальное сечение по назначению линии.
  let ratingA: number;
  let minSection: Section;
  switch (c.kind) {
    case 'lighting':
      ratingA = Math.max(10, nextRating(t.currentA));
      minSection = 1.5;
      if (ratingA > 10) notes.push({ level: 'warn', text: 'Освещение больше 10 А — лучше разделить на две группы' });
      break;
    case 'sockets':
      ratingA = 16;
      minSection = 2.5;
      // Розетки включаются не все сразу — проверяем по току с учётом коэффициентов спроса.
      if (t.designCurrentA > 16) {
        notes.push({
          level: 'error',
          text: `Расчётный ток ${t.designCurrentA.toFixed(1)} А больше 16 А розеток — разделите группу или выделите мощных потребителей`,
        });
      }
      break;
    case 'dedicated':
      if (c.viaSocket) {
        ratingA = 16;
        minSection = 2.5;
        if (t.currentA > 16) {
          notes.push({ level: 'error', text: `Ток ${t.currentA.toFixed(1)} А больше 16 А розетки — нужен вывод кабеля или силовая розетка` });
        }
      } else {
        ratingA = Math.max(10, nextRating(t.currentA));
        minSection = 1.5;
      }
      if (c.practiceLine) {
        const std = profile.lines[c.practiceLine];
        if (std) {
          if (ratingA > std.ratingA) {
            notes.push({
              level: 'warn',
              text: `Мощность больше стандартной линии ${std.sectionMm2} мм² / ${std.ratingA} А — линия усилена до ${ratingA} А${std.maxPowerW ? `; рекомендуется прибор до ${std.maxPowerW / 1000} кВт` : ''}`,
              ref: std.ref,
            });
          }
          ratingA = Math.max(ratingA, std.ratingA);
          minSection = Math.max(minSection, std.sectionMm2) as Section;
        }
      }
      break;
  }
  if (inGround && minSection < 2.5) minSection = 2.5;

  let curve: BreakerCurve = c.curve ?? profile.curve[c.kind];
  if (!c.curve && t.inrush && curve === 'B' && c.kind === 'dedicated') curve = 'C';

  const ib = c.kind === 'sockets' ? ratingA : t.currentA; // розеточную линию считаем полностью загруженной
  const vLimit = c.kind === 'lighting' ? VDROP_LIMIT_PCT.lighting : VDROP_LIMIT_PCT.other;
  const willHaveRcd = rcdNeed(c, opts.earthing).need !== 'none';

  // 2. Подбор сечения: нагрев → потеря напряжения → петля фаза-ноль.
  let chosen: { s: Section; iz: number; du: number; zs: number; zmax: number } | undefined;
  const rejected: string[] = [];
  for (const s of SECTIONS) {
    if (s < minSection) continue;
    const iz = baseAmpacity(s, c.install, loaded) * kT * kG;
    if (ratingA > iz) { // ГОСТ Р 50571.4.43, п. 433.1: Ib ≤ In ≤ Iz
      rejected.push(`${s} мм²: допустимый ток ${iz.toFixed(1)} А < ${ratingA} А`);
      continue;
    }
    const practiceMax = profile.maxBreakerForSection[s];
    if (practiceMax !== undefined && ratingA > practiceMax) {
      rejected.push(`${s} мм²: по профилю «${profile.name}» не больше ${practiceMax} А`);
      continue;
    }
    const du = voltageDropPct(phases, c.lengthM, s, ib, t.cosPhi);
    if (du > vLimit) {
      rejected.push(`${s} мм²: потеря напряжения ${du.toFixed(1)}% > ${vLimit}% на ${c.lengthM} м`);
      continue;
    }
    const zs = loopImpedance(opts.ZeOhm, c.lengthM, s);
    let zmax = U0 / (INSTANT_TRIP_MULTIPLE[curve] * ratingA);
    if (zs > zmax && !c.curve && !t.inrush && curve === 'C') {
      const zmaxB = U0 / (INSTANT_TRIP_MULTIPLE.B * ratingA);
      if (zs <= zmaxB) {
        curve = 'B';
        zmax = zmaxB;
        notes.push({ level: 'info', text: 'Длинная линия: характеристика B, чтобы автомат успел отключить КЗ' });
      }
    }
    if (zs > zmax && !willHaveRcd) { // без УЗО защита от косвенного прикосновения — только автоматом
      rejected.push(`${s} мм²: петля фаза-ноль ${zs.toFixed(2)} Ом > ${zmax.toFixed(2)} Ом`);
      continue;
    }
    chosen = { s, iz, du, zs, zmax };
    break;
  }
  if (!chosen) {
    throw new Error(`Линия «${c.name}»: не удалось подобрать сечение до ${SECTIONS[SECTIONS.length - 1]} мм²`);
  }

  if (rejected.length > 0) {
    notes.push({ level: 'info', text: `Сечение увеличено до ${chosen.s} мм²: ${rejected.join('; ')}` });
  }
  const loopOk = chosen.zs <= chosen.zmax;
  if (!loopOk) {
    notes.push({
      level: 'warn',
      text: `Петля фаза-ноль ${chosen.zs.toFixed(2)} Ом > ${chosen.zmax.toFixed(2)} Ом: автомат может не отключить КЗ за 0,4 с, защиту обеспечивает УЗО. Измерьте петлю после монтажа.`,
      ref: 'ГОСТ Р 50571.4.41, п. 411.4.4',
    });
  }
  if (kG < 1) notes.push({ level: 'info', text: `Учтена групповая прокладка (${c.bundled} цепей): k = ${kG}` });
  if (kT !== 1) notes.push({ level: 'info', text: `Учтена температура ${ambient} °C: k = ${kT}` });

  const rcd = rcdNeed(c, opts.earthing);
  if (rcd.need !== 'none') {
    notes.push({
      level: 'info',
      text: rcd.need === 'required' ? 'УЗО 30 мА обязательно' : 'УЗО 30 мА рекомендуется',
      ref: rcd.ref,
    });
  }
  // Свой дифавтомат: отдельный потребитель с водой, мокрые зоны, улица, трёхфазные и мощные линии.
  const wetOrOutdoor = c.environment === 'wet' || c.environment === 'outdoor';
  const own = rcd.need !== 'none' && (c.ownRcd === true || phases === 3 || ratingA > 25 || wetOrOutdoor);
  const cores = phases === 3 ? 5 : 3;

  // Утечка линии ≈ 0,4 мА/А + 0,01 мА/м; должна быть ≤ 1/3 уставки УЗО (Энерголикбез, PvKUQIzOaH0).
  const leakageMa = round(0.4 * t.currentA + 0.01 * c.lengthM, 1);
  let sensitivityMa: 10 | 30 = 30;
  const wetMode = opts.wetRcdMa ?? 'auto';
  if (wetOrOutdoor && c.environment === 'wet' && rcd.need !== 'none' && wetMode === 10) {
    sensitivityMa = 10;
    if (leakageMa > 10 / 3) notes.push({ level: 'warn', text: `УЗО 10 мА задано вручную при оценке утечки ${leakageMa} мА — возможны ложные срабатывания`, ref: 'Энерголикбез PvKUQIzOaH0' });
  } else if (wetOrOutdoor && c.environment === 'wet' && rcd.need !== 'none' && wetMode === 'auto') {
    if (leakageMa <= 10 / 3) {
      sensitivityMa = 10;
      notes.push({ level: 'info', text: 'Влажная зона: УЗО 10 мА', ref: 'Энерголикбез T5tjV8uqB6k' });
    } else {
      notes.push({
        level: 'info',
        text: `Влажная зона: оценка утечки ${leakageMa} мА больше 1/3 от 10 мА — УЗО 30 мА, чтобы не было ложных срабатываний`,
        ref: 'Энерголикбез PvKUQIzOaH0',
      });
    }
  }
  const poles: 1 | 2 | 3 = phases === 3 ? 3 : c.environment === 'wet' ? 2 : 1;
  if (poles === 2) notes.push({ level: 'info', text: 'Влажная зона: отключение фазы и нуля (1P+N)', ref: 'ГОСТ Р 50571.7.701; Энерголикбез PvKUQIzOaH0' });

  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    phases,
    installedPowerW: t.installedW,
    designPowerW: t.designW,
    currentA: round(t.currentA, 1),
    designCurrentA: round(t.designCurrentA, 1),
    breaker: { ratingA, curve, poles },
    cable: {
      sectionMm2: chosen.s,
      cores,
      mark: cableMark(c, cores, chosen.s),
      ampacityA: round(chosen.iz, 1),
      lengthM: c.lengthM,
    },
    voltageDropPct: round(chosen.du, 2),
    loop: { impedanceOhm: round(chosen.zs, 3), maxOhm: round(chosen.zmax, 3), ok: loopOk },
    rcd: { need: rcd.need, sensitivityMa, type: c.rcdType ?? 'A', own, leakageMa },
    afdd: c.afdd ?? false,
    notes,
  };
}

function round(x: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(x * k) / k;
}
