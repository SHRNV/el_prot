// Весь расчёт одной функцией: планировка + анкета + настройки → точки, группы, щит.

import type { InstallMethod } from './model.js';
import { NORMS_ONLY, PRACTICE } from './norms/practice.js';
import { resolveBrief } from './plan/brief.js';
import type { Plan } from './plan/model.js';
import { circuitsFromPlacement } from './placement/circuits.js';
import { placePoints } from './placement/engine.js';
import { routePlan } from './placement/routing.js';
import { buildPanel, type SupplyInput } from './panel/build.js';

/** Тонкие настройки расчёта (режим Pro). */
export interface CalcSettings {
  /** Профиль практики: практика монтажа или только нормы. */
  profile: 'practice' | 'norms';
  /** Способ прокладки по ГОСТ Р 50571.5.52: C — штроба в кладке, A1 — каркас с утеплителем, B1 — в трубе по стене. */
  install: InstallMethod;
  /** Коэффициент одновременности по объекту. */
  simultaneity: number;
  /** УЗО влажных зон. */
  wetRcdMa: 'auto' | 10 | 30;
  /** Удельная мощность тёплого пола, Вт/м². */
  floorHeatingWm2: number;
}

export const DEFAULT_SETTINGS: CalcSettings = {
  profile: 'practice', install: 'C', simultaneity: 0.6, wetRcdMa: 'auto', floorHeatingWm2: 150,
};

export function designProject(plan: Plan, supply: SupplyInput, settings: Partial<CalcSettings> = {}) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const brief = resolveBrief(plan.brief);
  const placement = placePoints(plan);
  const routing = routePlan(plan, placement);
  const lengthsM = Object.fromEntries(Object.entries(routing.byCircuit).map(([k, v]) => [k, v.maxPathM]));
  const circuits = circuitsFromPlacement(plan, placement, { install: s.install, afdd: brief.comfort.afdd, floorHeatingWm2: s.floorHeatingWm2, lengthsM });
  const panel = circuits.length > 0
    ? buildPanel({
      supply, circuits, simultaneity: s.simultaneity, masterSwitch: brief.comfort.masterSwitch, wetRcdMa: s.wetRcdMa,
      profile: s.profile === 'norms' ? NORMS_ONLY : PRACTICE,
    })
    : null;
  if (panel) {
    // Метраж кабеля — по трассам: сечение линии из расчёта, у перекрёстных выключателей — 5 жил.
    const meters = new Map<string, number>();
    for (const r of routing.runs) {
      if (r.circuit === 'LV') continue;
      const c = panel.circuits.find((x) => x.id === r.circuit);
      const section = c?.cable.sectionMm2 ?? 1.5;
      const cores = r.cores === 5 ? 5 : c?.cable.cores ?? 3;
      const mark = `${cores}×${section}`;
      meters.set(mark, (meters.get(mark) ?? 0) + r.lengthM);
    }
    panel.cable = [...meters.entries()].map(([mark, m]) => ({ mark, meters: Math.ceil(m * 1.05) })).sort((a, b) => parseFloat(a.mark.split('×')[1]!) - parseFloat(b.mark.split('×')[1]!) || a.mark.localeCompare(b.mark));
    panel.notes = panel.notes.filter((n) => !n.text.startsWith('Метраж кабеля оценочный'));
    panel.notes.push({ level: 'info', text: `Метраж кабеля — по трассам по потолку с опусками, +5 % на неточности; распаечных коробок: ${routing.boxes.length}` });
  }
  return { brief, settings: s, placement, routing, circuits, panel };
}
