// Демо: двухэтажный дом 150 м², ввод 3ф 15 кВт по воздуху, газовый котёл, скважина, септик.
// Запуск: npm run demo

import { appliance as ap, buildPanel, forgottenChecklist, toLoad, type HouseInput } from '../src/index.js';

const house: HouseInput = {
  supply: { phases: 3, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: true, ZeOhm: 0.6, woodenBuilding: false },
  circuits: [
    { id: 'L-1', name: 'Свет 1 этаж', kind: 'lighting', install: 'C', lengthM: 25,
      loads: [{ name: 'Светильники', powerW: 600 }] },
    { id: 'L-2', name: 'Свет 2 этаж', kind: 'lighting', install: 'C', lengthM: 30,
      loads: [{ name: 'Светильники', powerW: 500 }] },
    { id: 'L-3', name: 'Уличное освещение', kind: 'lighting', install: 'D1', lengthM: 45, environment: 'outdoor',
      loads: [toLoad(ap('outdoor-light'))] },
    { id: 'K-1', name: 'Кухня: розетки столешницы', kind: 'sockets', install: 'C', lengthM: 15,
      loads: [toLoad(ap('kettle')), toLoad(ap('coffee')), toLoad(ap('microwave')), toLoad(ap('countertop'))] },
    { id: 'K-2', name: 'Кухня: холодильник, вытяжка, мойка', kind: 'sockets', install: 'C', lengthM: 14,
      loads: [toLoad(ap('fridge')), toLoad(ap('hood')), toLoad(ap('disposer')), toLoad(ap('ro-filter')), toLoad(ap('kitchen-led'))] },
    { id: 'K-3', name: 'Варочная панель', kind: 'dedicated', practiceLine: 'hob', install: 'C', lengthM: 14, ownRcd: true, rcdType: 'A',
      loads: [toLoad(ap('hob-induction'))] },
    { id: 'K-4', practiceLine: 'oven', name: 'Духовой шкаф', kind: 'dedicated', install: 'C', lengthM: 14, loads: [toLoad(ap('oven'))] },
    { id: 'K-5', viaSocket: true, name: 'Посудомойка', kind: 'dedicated', install: 'C', lengthM: 15, ownRcd: true,
      loads: [toLoad(ap('dishwasher'))] },
    { id: 'B-1', name: 'Санузел 1 эт.: розетки', kind: 'sockets', install: 'C', lengthM: 12, environment: 'wet',
      loads: [toLoad(ap('hairdryer')), toLoad(ap('smart-toilet'))] },
    { id: 'B-2', viaSocket: true, name: 'Стиральная машина', kind: 'dedicated', install: 'C', lengthM: 12, environment: 'wet',
      loads: [toLoad(ap('washer'))] },
    { id: 'B-3', name: 'Тёплый пол санузлов', kind: 'dedicated', install: 'C', lengthM: 20, environment: 'wet',
      loads: [toLoad(ap('underfloor-bath'), 2)] },
    { id: 'R-1', name: 'Гостиная: розетки', kind: 'sockets', install: 'C', lengthM: 18,
      loads: [toLoad(ap('tv')), toLoad(ap('tv-stand')), toLoad(ap('sofa')), toLoad(ap('humidifier')), toLoad(ap('robot-vacuum'))] },
    { id: 'R-2', name: 'Прихожая и холл: розетки', kind: 'sockets', install: 'C', lengthM: 8,
      loads: [toLoad(ap('shoe-dryer')), toLoad(ap('stick-vacuum')), toLoad(ap('scooter')), toLoad(ap('lowvoltage-panel'))] },
    { id: 'R-3', name: 'Спальни 2 эт.: розетки', kind: 'sockets', install: 'C', lengthM: 28,
      loads: [toLoad(ap('bedside'), 4), toLoad(ap('vanity')), toLoad(ap('humidifier'), 2), toLoad(ap('tv'))] },
    { id: 'R-4', name: 'Кабинет и детская: розетки', kind: 'sockets', install: 'C', lengthM: 30,
      loads: [toLoad(ap('desk-pc'), 2), toLoad(ap('baby-monitor'))] },
    { id: 'AC-1', name: 'Кондиционеры 1 эт.', kind: 'dedicated', practiceLine: 'ac', install: 'C', lengthM: 22, loads: [toLoad(ap('ac'))] },
    { id: 'AC-2', name: 'Кондиционеры 2 эт.', kind: 'dedicated', practiceLine: 'ac', install: 'C', lengthM: 30, loads: [toLoad(ap('ac'), 2)] },
    { id: 'H-1', viaSocket: true, name: 'Газовый котёл', kind: 'dedicated', install: 'C', lengthM: 10, loads: [toLoad(ap('gas-boiler'))] },
    { id: 'H-2', viaSocket: true, name: 'Бойлер косвенного нагрева + насосы', kind: 'dedicated', install: 'C', lengthM: 10,
      loads: [toLoad(ap('circulation-pumps'))] },
    { id: 'H-3', name: 'Насос скважины', kind: 'dedicated', install: 'D1', lengthM: 35, environment: 'wet',
      loads: [toLoad(ap('well-pump'))] },
    { id: 'O-1', name: 'Септик', kind: 'dedicated', install: 'D1', lengthM: 25, environment: 'outdoor',
      loads: [toLoad(ap('septic'))] },
    { id: 'O-2', name: 'Уличные розетки', kind: 'sockets', install: 'D1', lengthM: 40, environment: 'outdoor',
      loads: [toLoad(ap('outdoor-socket'))] },
    { id: 'O-3', name: 'Гараж: розетки', kind: 'sockets', install: 'D1', lengthM: 60, environment: 'outdoor',
      loads: [toLoad(ap('garage-sockets'))] },
    { id: 'O-4', name: 'Ворота', kind: 'dedicated', install: 'D1', lengthM: 50, environment: 'outdoor',
      loads: [toLoad(ap('gate'))] },
  ],
};

const panel = buildPanel(house);

const pad = (s: string | number, n: number) => String(s).padEnd(n);
console.log(`\nВВОД: ${panel.supply.phases}ф, ${panel.supply.earthing}, автомат C${panel.supply.inputBreaker.ratingA}`);
for (const d of panel.supply.devices) console.log(`  • ${d.name}${d.note ? ` — ${d.note}` : ''}`);

console.log(`\nМощность: установленная ${panel.installedKW} кВт, с Kспроса ${panel.demandKW} кВт, расчётная (Ko ${panel.simultaneity}) ${panel.designKW} кВт, разрешённая ${panel.allowedKW} кВт`);
console.log(`Фазы, кВт: L1 ${(panel.phaseLoadW.L1 / 1000).toFixed(1)} | L2 ${(panel.phaseLoadW.L2 / 1000).toFixed(1)} | L3 ${(panel.phaseLoadW.L3 / 1000).toFixed(1)}`);

console.log('\nГРУППЫ');
console.log(`${pad('№', 6)}${pad('Линия', 36)}${pad('Фаза', 8)}${pad('Автомат', 9)}${pad('Кабель', 10)}${pad('I, А', 7)}${pad('ΔU, %', 7)}${pad('УЗО', 6)}`);
for (const c of panel.circuits) {
  console.log(
    pad(c.id, 6) + pad(c.name, 36) + pad(c.phase, 8) + pad(`${c.breaker.curve}${c.breaker.ratingA}`, 9) +
      pad(`${c.cable.cores}×${c.cable.sectionMm2}`, 10) + pad(c.currentA, 7) + pad(c.voltageDropPct, 7) +
      pad(c.rcdGroupId ?? '—', 6),
  );
  for (const n of c.notes.filter((x) => x.level !== 'info')) console.log(`      ⚠ ${n.text}`);
}

console.log('\nУЗО И ДИФАВТОМАТЫ');
for (const g of panel.rcdGroups) {
  const what = g.device === 'rcd' ? 'УЗО' : 'Дифавтомат';
  console.log(`  ${pad(g.id, 6)}${what} ${g.ratingA} А ${g.sensitivityMa} мА тип ${g.type}, ${g.phase}: ${g.circuitIds.join(', ')}`);
}

console.log(`\nЩИТ: ${panel.modules.used} модулей, с резервом 20% — ${panel.modules.withReserve}, корпус на ${panel.modules.enclosure}`);
console.log('КАБЕЛЬ (ВВГнг(А)-LS, оценка): ' + panel.cable.map((x) => `${x.mark} — ${x.meters} м`).join('; '));

console.log('\nЗАМЕЧАНИЯ');
for (const n of panel.notes) console.log(`  [${n.level}] ${n.text}${n.ref ? ` (${n.ref})` : ''}`);

console.log('\nНЕ ЗАБУДЬТЕ (чек-лист по помещениям дома)');
const rooms = ['hall', 'living', 'bedroom', 'kids', 'office', 'kitchen', 'bathroom', 'wc', 'boiler', 'garage', 'outdoor'] as const;
for (const x of forgottenChecklist([...rooms])) {
  console.log(`  □ ${x.name}${x.heightMm ? `, ~${x.heightMm} мм` : ''}${x.mountNote ? ` — ${x.mountNote}` : ''}`);
}
