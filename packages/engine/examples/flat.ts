// Демо: расстановка точек по планировке двушки, группы, щит и HTML-отчёт.
// Запуск: npm run flat → packages/engine/out/flat.html

import { mkdirSync, writeFileSync } from 'node:fs';
import { designProject, renderProject, renderReport } from '../src/index.js';
import { flat } from './flat-plan.js';

const { placement, routing, panel: maybePanel } = designProject(flat, { phases: 1, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4, inputBreakerA: 63 });
const panel = maybePanel!;

const out = new URL('../out/', import.meta.url);
mkdirSync(out, { recursive: true });
const file = new URL('flat.html', out);
writeFileSync(file, renderReport(flat, placement, panel));
const project = new URL('flat-project.html', out);
writeFileSync(project, renderProject(flat, placement, panel, { code: 'ЭП-2К-001', object: 'Квартира 60 м², демо', author: 'el_prot' }, routing));

console.log(`Точек: ${placement.points.length}, групп: ${panel.circuits.length}, щит: ${panel.modules.enclosure} модулей`);
for (const w of placement.warnings.filter((x) => x.level !== 'info')) console.log(`! ${w.room}: ${w.text}`);
console.log(`Отчёт: ${file.pathname}`);
console.log(`Листы проекта: ${project.pathname}`);
