// Отчёт проекта в HTML: план с точками, развёртки стен с координатами В/Д (в см), таблицы точек и щита.
// Без зависимостей: строки SVG собираются вручную.

import { furnitureCenter, furnitureCorners, normalizePolygon, roomOpenings, roomWalls, wallByRef, wallPoint, type Wall } from '../plan/geometry.js';
import type { Plan, Room, WallFurniture } from '../plan/model.js';
import type { ElectricPoint, Placement } from '../placement/engine.js';
import type { PanelResult } from '../panel/build.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cm = (mm: number) => Math.round(mm / 10);

type Cat = 'socket' | 'switch' | 'light' | 'low' | 'power' | 'control';

const KIND: Record<string, { cat: Cat; glyph: string; name: string }> = {
  socket: { cat: 'socket', glyph: 'Р', name: 'Розетка' },
  'usb-socket': { cat: 'socket', glyph: 'U', name: 'Розетка с USB' },
  'socket-ip44': { cat: 'socket', glyph: 'В', name: 'Розетка IP44' },
  'power-outlet': { cat: 'power', glyph: 'С', name: 'Силовой вывод' },
  switch: { cat: 'switch', glyph: 'В1', name: 'Выключатель' },
  'pass-switch': { cat: 'switch', glyph: 'П', name: 'Проходной' },
  'cross-switch': { cat: 'switch', glyph: 'Х', name: 'Перекрёстный' },
  'lamp-outlet': { cat: 'light', glyph: 'Св', name: 'Вывод под светильник' },
  'cable-outlet': { cat: 'light', glyph: 'К', name: 'Вывод кабеля' },
  'ceiling-light': { cat: 'light', glyph: '⊗', name: 'Светильник на потолке' },
  tv: { cat: 'low', glyph: 'ТВ', name: 'ТВ-кабель' },
  utp: { cat: 'low', glyph: 'LAN', name: 'Витая пара' },
  blank: { cat: 'low', glyph: '', name: 'Заглушка' },
  thermostat: { cat: 'control', glyph: 'Т°', name: 'Терморегулятор' },
  intercom: { cat: 'control', glyph: 'Д', name: 'Видеодомофон' },
};

function kindOf(p: ElectricPoint) {
  if (p.kind === 'cable-outlet' && p.group !== 'light') return { ...KIND['cable-outlet']!, cat: 'power' as Cat };
  return KIND[p.kind] ?? { cat: 'socket' as Cat, glyph: '?', name: p.kind };
}

function glyph(p: ElectricPoint, x: number, y: number, r: number): string {
  const k = kindOf(p);
  const title = `${p.id} · ${k.name} · ${p.purpose}${p.heightMm !== undefined ? ` · В ${cm(p.heightMm)}` : ''}${p.dMm !== undefined ? ` · Д ${cm(p.dMm)} от ${p.dRef}` : ''}`;
  const shape = k.cat === 'switch' || k.cat === 'control' || k.cat === 'low'
    ? `<rect x="${x - r}" y="${y - r}" width="${2 * r}" height="${2 * r}" rx="${r * 0.25}"/>`
    : `<circle cx="${x}" cy="${y}" r="${r}"/>`;
  const fs = k.glyph.length > 2 ? r * 0.8 : r * 1.05;
  return `<g class="pt ${k.cat}${p.assumption ? ' assume' : ''}"><title>${esc(title)}</title>${shape}<text x="${x}" y="${y + fs * 0.36}" font-size="${fs}">${esc(k.glyph)}</text></g>`;
}

// ---------------------------------------------------------------- план

function planSvg(plan: Plan, placement: Placement): string {
  const all = plan.rooms.flatMap((r) => r.polygon);
  const minX = Math.min(...all.map((p) => p.x)) - 600;
  const minY = Math.min(...all.map((p) => p.y)) - 600;
  const maxX = Math.max(...all.map((p) => p.x)) + 600;
  const maxY = Math.max(...all.map((p) => p.y)) + 600;
  const parts: string[] = [];
  for (const room of plan.rooms) {
    const poly = normalizePolygon(room.polygon);
    parts.push(`<polygon class="room" points="${poly.map((p) => `${p.x},${p.y}`).join(' ')}"/>`);
    const cx = poly.reduce((s, p) => s + p.x, 0) / poly.length;
    const cy = poly.reduce((s, p) => s + p.y, 0) / poly.length;
    parts.push(`<text class="room-name" x="${cx}" y="${cy - 250}">${esc(room.name)}</text>`);
    for (const w of roomWalls(room)) {
      const p = wallPoint(w, 0, 180);
      parts.push(`<text class="corner" x="${p.x + w.dir.x * 180}" y="${p.y + w.dir.y * 180 + 60}">${w.letter}</text>`);
    }
    for (const f of plan.furniture.filter((x) => x.room === room.id)) parts.push(furniturePlan(room, f));
    const openings = roomOpenings(plan, room);
    for (const w of roomWalls(room)) {
      for (const o of openings.get(w.index) ?? []) {
        const a = wallPoint(w, o.fromMm, -50);
        const b = wallPoint(w, o.toMm, -50);
        if (o.kind === 'window') {
          parts.push(`<line class="window" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`);
        } else if (o.door!.swingInto === room.id) {
          const d = o.door!;
          const hingeAt = d.hinge === 'left' ? o.fromMm : o.toMm;
          const freeAt = d.hinge === 'left' ? o.toMm : o.fromMm;
          const h = wallPoint(w, hingeAt, 0);
          const tip = wallPoint(w, hingeAt, d.widthMm);
          const fr = wallPoint(w, freeAt, 0);
          const sweep = d.hinge === 'left' ? 0 : 1;
          parts.push(`<line class="gap" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`);
          parts.push(`<path class="door${d.portal ? ' portal' : ''}" d="M${h.x},${h.y} L${tip.x},${tip.y} A${d.widthMm},${d.widthMm} 0 0 ${sweep} ${fr.x},${fr.y}"/>`);
          parts.push(`<text class="door-id" x="${(a.x + b.x) / 2}" y="${(a.y + b.y) / 2 + 60}">${d.id}</text>`);
        } else {
          parts.push(`<line class="gap" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`);
        }
      }
    }
  }
  for (const p of placement.points) {
    const room = plan.rooms.find((r) => r.id === p.room)!;
    let xy;
    if (p.ceiling) xy = p.ceiling;
    else {
      const w = roomWalls(room)[p.wall!]!;
      xy = wallPoint(w, p.posMm!, p.reveal ? -90 : 110);
    }
    parts.push(glyph(p, xy.x, xy.y, 75));
  }
  return `<svg class="plan" viewBox="${minX} ${minY} ${maxX - minX} ${maxY - minY}" xmlns="http://www.w3.org/2000/svg">${parts.join('')}</svg>`;
}

function furniturePlan(room: Room, f: WallFurniture): string {
  const w = wallByRef(room, f.wall);
  const m = furnitureCenter(w, f);
  return `<polygon class="furn" points="${furnitureCorners(w, f).map((p) => `${p.x},${p.y}`).join(' ')}"/><text class="furn-name" x="${m.x}" y="${m.y + 50}">${esc(FURN[f.type] ?? f.type)}</text>`;
}

const FURN: Record<string, string> = {
  bed: 'кровать', wardrobe: 'шкаф', tv: 'ТВ', sofa: 'диван', desk: 'стол', vanity: 'туал. столик', 'dining-table': 'стол',
  kitchen: 'кухня', bath: 'ванна', shower: 'душ', 'sink-mirror': 'раковина', washer: 'стир.', toilet: 'унитаз',
  'towel-rail': 'п/с', 'water-heater': 'бойлер', panel: 'щиты',
};

/** Высота мебели на развёртке (силуэт). */
function furnitureElevation(f: WallFurniture, ceiling: number): { bottom: number; top: number }[] {
  switch (f.type) {
    case 'kitchen': {
      const top = f.opts?.countertopMm ?? 900;
      return [{ bottom: 0, top }, { bottom: top + 600, top: Math.min(ceiling, top + 1400) }];
    }
    case 'wardrobe': return [{ bottom: 0, top: ceiling }];
    case 'bed': return [{ bottom: 0, top: 500 }, { bottom: 500, top: f.opts?.highHeadboard ? 1300 : 1000 }];
    case 'tv': return [{ bottom: 0, top: f.opts?.standTopMm ?? 500 }, { bottom: (f.opts?.tvCenterMm ?? 1200) - 350, top: (f.opts?.tvCenterMm ?? 1200) + 350 }];
    case 'sofa': return [{ bottom: 0, top: 850 }];
    case 'desk': return [{ bottom: (f.heightMm ?? 750) - 30, top: f.heightMm ?? 750 }];
    case 'dining-table': return [{ bottom: 720, top: 750 }];
    case 'bath': return [{ bottom: 0, top: 600 }];
    case 'sink-mirror': return [{ bottom: 650, top: 850 }, { bottom: 1000, top: 1800 }];
    case 'washer': return [{ bottom: 0, top: 850 }];
    case 'towel-rail': return [{ bottom: 500, top: 1300 }];
    case 'panel': return [{ bottom: 1400, top: 2000 }];
    default: return [{ bottom: 0, top: f.heightMm ?? 800 }];
  }
}

// ---------------------------------------------------------------- развёртки

function elevationSvg(plan: Plan, room: Room, w: Wall, points: ElectricPoint[]): string {
  const H = room.ceilingMm ?? plan.ceilingMm;
  const pad = 140;
  const L = w.lengthMm;
  const parts: string[] = [];
  const y = (h: number) => H - h;
  parts.push(`<rect class="wall" x="0" y="0" width="${L}" height="${H}"/>`);
  for (const f of plan.furniture.filter((x) => x.room === room.id && wallByRef(room, x.wall).index === w.index)) {
    for (const part of furnitureElevation(f, H)) {
      parts.push(`<rect class="furn" x="${f.centerMm - f.widthMm / 2}" y="${y(part.top)}" width="${f.widthMm}" height="${part.top - part.bottom}"/>`);
    }
    parts.push(`<text class="furn-name" x="${f.centerMm}" y="${y(60)}">${esc(FURN[f.type] ?? f.type)}</text>`);
  }
  for (const o of roomOpenings(plan, room).get(w.index) ?? []) {
    if (o.kind === 'window') {
      const win = o.window!;
      parts.push(`<rect class="opening window" x="${o.fromMm}" y="${y(win.topMm)}" width="${o.toMm - o.fromMm}" height="${win.topMm - win.sillMm}"/>`);
      parts.push(`<text class="door-id" x="${(o.fromMm + o.toMm) / 2}" y="${y(win.topMm) + 160}">${win.id}</text>`);
    } else {
      parts.push(`<rect class="opening" x="${o.fromMm}" y="${y(2100)}" width="${o.toMm - o.fromMm}" height="2100"/>`);
      parts.push(`<text class="door-id" x="${(o.fromMm + o.toMm) / 2}" y="${y(1900)}">${o.id}</text>`);
    }
  }
  // Подписи: В и Д в сантиметрах. Блок модулей подписывается один раз —
  // координаты по центру первого модуля, как размечает мастер.
  const placed = points.map((p) => {
    let h = p.heightMm ?? 0;
    if (p.reveal) {
      const win = plan.windows.find((x) => x.id === p.reveal!.window)!;
      h = win.sillMm + p.reveal.fromSillMm;
    }
    return { p, x: p.posMm!, h };
  }).sort((a, b) => a.h - b.h || a.x - b.x);
  const clusters: (typeof placed)[] = [];
  for (const q of placed) {
    const last = clusters[clusters.length - 1];
    const prev = last?.[last.length - 1];
    if (prev && Math.abs(prev.h - q.h) < 5 && Math.abs(q.x - prev.x) <= 80 && !!prev.p.reveal === !!q.p.reveal) last!.push(q);
    else clusters.push([q]);
  }
  const labelBoxes: { x0: number; x1: number; y: number }[] = [];
  for (const cl of clusters) {
    for (const q of cl) parts.push(glyph(q.p, q.x, y(q.h), 34));
    const first = cl.reduce((a, b) => (a.x <= b.x ? a : b));
    const ids = cl.length > 1 ? `${cl[0]!.p.id}…${cl[cl.length - 1]!.p.id.split('.').pop()}` : first.p.id;
    const label = first.p.reveal ? `${ids} · откос +${cm(first.p.reveal.fromSillMm)}` : `${ids} · В${cm(first.h)} Д${cm(first.p.dMm ?? 0)}`;
    const cx = (cl[0]!.x + cl[cl.length - 1]!.x) / 2;
    const wTxt = label.length * 40;
    let ly = y(first.h) - 70;
    while (labelBoxes.some((b) => Math.abs(b.y - ly) < 80 && b.x0 < cx + wTxt / 2 && b.x1 > cx - wTxt / 2)) ly -= 82;
    labelBoxes.push({ x0: cx - wTxt / 2, x1: cx + wTxt / 2, y: ly });
    parts.push(`<text class="pt-label" x="${cx}" y="${ly}">${esc(label)}</text>`);
  }
  parts.push(`<text class="corner" x="-60" y="${H + 110}">${w.letter}</text><text class="corner" x="${L + 60}" y="${H + 110}">${w.endLetter}</text>`);
  parts.push(`<text class="dim" x="${L / 2}" y="${H + 110}">${cm(L)} см</text>`);
  const k = 0.16; // px на мм: стена 4 м ≈ 640 px
  return `<svg class="elev" width="${Math.round((L + 2 * pad) * k)}" height="${Math.round((H + 2 * pad) * k)}" viewBox="${-pad} ${-pad} ${L + 2 * pad} ${H + 2 * pad}" xmlns="http://www.w3.org/2000/svg">${parts.join('')}</svg>`;
}

// ---------------------------------------------------------------- страница

export function renderReport(plan: Plan, placement: Placement, panel: PanelResult): string {
  const rooms = plan.rooms.map((room) => {
    const pts = placement.points.filter((p) => p.room === room.id);
    const walls = roomWalls(room).map((w) => {
      const wp = pts.filter((p) => p.wall === w.index);
      if (wp.length === 0) return '';
      return `<figure><figcaption>Стена ${w.letter}${w.endLetter}</figcaption>${elevationSvg(plan, room, w, wp)}</figure>`;
    }).join('');
    const rows = pts.map((p) => {
      const k = kindOf(p);
      const where = p.ceiling ? 'потолок' : p.reveal ? `откос ${p.reveal.window}` : `стена ${p.wallLetter}`;
      const h = p.ceiling ? '—' : p.reveal ? `+${cm(p.reveal.fromSillMm)} от подоконника` : cm(p.heightMm ?? 0);
      const d = p.dMm !== undefined && !p.reveal ? `${cm(p.dMm)} от ${p.dRef}` : '—';
      return `<tr${p.assumption ? ' class="assume"' : ''}><td>${p.id}</td><td>${esc(k.name)}</td><td>${where}</td><td>${h}</td><td>${esc(d)}</td><td>${esc(p.purpose)}</td><td class="src">${esc(p.source ?? '')}</td></tr>`;
    }).join('');
    return `<section class="room"><h2>${esc(room.name)} <span>${pts.length} точек</span></h2>${walls}
<table><thead><tr><th>№</th><th>Точка</th><th>Где</th><th>В, см</th><th>Д, см</th><th>Назначение</th><th>Источник</th></tr></thead><tbody>${rows}</tbody></table></section>`;
  }).join('');

  const circuits = panel.circuits.map((c) => `<tr><td>${c.id}</td><td>${esc(c.name)}</td><td>${c.phase}</td><td>${c.breaker.curve}${c.breaker.ratingA} ${c.breaker.poles}P</td><td>${c.cable.cores}×${c.cable.sectionMm2}</td><td>${c.cable.lengthM}</td><td>${c.voltageDropPct}</td><td>${c.rcdGroupId ?? '—'}${c.rcdGroupId ? ` · ${c.rcd.sensitivityMa} мА` : ''}</td></tr>`).join('');
  const rcds = panel.rcdGroups.map((g) => `<li><b>${g.id}</b> ${g.device === 'rcd' ? 'УЗО' : 'Дифавтомат'} ${g.ratingA} А ${g.sensitivityMa} мА тип ${g.type}: ${g.circuitIds.join(', ')}</li>`).join('');
  const warns = [
    ...placement.warnings.map((w) => `<li class="${w.level ?? 'warn'}">${esc(w.room)}: ${esc(w.text)}</li>`),
    ...panel.notes.filter((n) => n.level !== 'info').map((n) => `<li class="warn">Щит: ${esc(n.text)}</li>`),
    ...panel.circuits.flatMap((c) => c.notes.filter((n) => n.level !== 'info').map((n) => `<li class="warn">${c.id}: ${esc(n.text)}</li>`)),
  ].join('');
  const legend = (['socket', 'switch', 'light', 'power', 'low', 'control'] as Cat[]).map((c) => {
    const names = Object.entries(KIND).filter(([, v]) => v.cat === c && v.glyph).map(([, v]) => `${v.glyph} — ${v.name}`).join(', ');
    return `<li><i class="sw ${c}"></i>${names}</li>`;
  }).join('');

  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(plan.name)} — электрика</title><style>${CSS}</style></head><body>
<header><h1>${esc(plan.name)}</h1><p>Черновой проект электрики · ${placement.points.length} точек · ${panel.circuits.length} групп · щит на ${panel.modules.enclosure} модулей.
Высоты «В» — от чистового пола, «Д» — от ближайшего угла или откоса. Курсив — наши допущения, проверьте.</p></header>
<section><h2>План</h2>${planSvg(plan, placement)}<ul class="legend">${legend}</ul></section>
<section><h2>Замечания</h2><ul class="warns">${warns || '<li class="info">Нет</li>'}</ul></section>
${rooms}
<section><h2>Щит</h2><p>Ввод ${panel.supply.phases}ф, ${panel.supply.earthing}, автомат C${panel.supply.inputBreaker.ratingA}. Расчётная мощность ${panel.designKW} кВт из ${panel.allowedKW} кВт.</p>
<ul>${panel.supply.devices.map((d) => `<li>${esc(d.name)}${d.note ? ` — ${esc(d.note)}` : ''}</li>`).join('')}</ul>
<table><thead><tr><th>№</th><th>Линия</th><th>Фаза</th><th>Автомат</th><th>Кабель</th><th>Длина, м</th><th>ΔU, %</th><th>Защита</th></tr></thead><tbody>${circuits}</tbody></table>
<ul>${rcds}</ul></section>
<footer>Рекомендательный проект. Перед монтажом проверьте с электриком.</footer>
</body></html>`;
}

const CSS = `
:root{--bg:#fafaf8;--fg:#1d1d1b;--muted:#6b6b66;--line:#2b2b28;--room:#fff;--furn:#ecebe6;--furn-line:#b9b7ae;
--socket:#2f6fdf;--switch:#e07a12;--light:#c99a06;--power:#d23c3c;--low:#2c9a5a;--control:#8a4fd1;--warn:#b54708;--card:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#151513;--fg:#ecebe6;--muted:#9a9890;--line:#d8d6cf;--room:#1e1e1b;--furn:#2a2a26;--furn-line:#55534c;--card:#1e1e1b;--warn:#f0a050}}
*{box-sizing:border-box}body{margin:0;padding:16px clamp(16px,4vw,48px);background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
h1{font-size:26px;margin:8px 0}h2{font-size:19px;margin:32px 0 12px}h2 span{color:var(--muted);font-weight:400;font-size:14px}
header p,footer{color:var(--muted);max-width:70ch}section{max-width:1200px}
svg{width:100%;height:auto;display:block}svg.plan{max-height:80vh;background:var(--card);border-radius:8px}
svg .room{fill:var(--room);stroke:var(--line);stroke-width:40}
.room-name{font-size:230px;font-weight:600;fill:var(--muted);text-anchor:middle}
.corner{font-size:150px;font-weight:700;fill:var(--muted);text-anchor:middle}
.furn{fill:var(--furn);stroke:var(--furn-line);stroke-width:12}.furn-name{font-size:120px;fill:var(--muted);text-anchor:middle}
.window{stroke:#5aa7e8;stroke-width:90}.gap{stroke:var(--room);stroke-width:110}
.door{fill:none;stroke:var(--line);stroke-width:14}.door.portal{stroke-dasharray:60 40}
.door-id{font-size:110px;fill:var(--muted);text-anchor:middle}
.pt circle,.pt rect{fill:var(--card);stroke-width:14}.pt text{text-anchor:middle;font-weight:700}
.pt.socket circle,.pt.socket rect{stroke:var(--socket)}.pt.socket text{fill:var(--socket)}
.pt.switch rect,.pt.switch circle{stroke:var(--switch)}.pt.switch text{fill:var(--switch)}
.pt.light circle,.pt.light rect{stroke:var(--light)}.pt.light text{fill:var(--light)}
.pt.power circle,.pt.power rect{stroke:var(--power)}.pt.power text{fill:var(--power)}
.pt.low circle,.pt.low rect{stroke:var(--low)}.pt.low text{fill:var(--low)}
.pt.control circle,.pt.control rect{stroke:var(--control)}.pt.control text{fill:var(--control)}
.pt.assume circle,.pt.assume rect{stroke-dasharray:24 14}
svg.elev{background:var(--card);border-radius:6px;width:auto;max-width:100%;height:auto}.wall{fill:none;stroke:var(--line);stroke-width:14}
.opening{fill:var(--bg);stroke:var(--furn-line);stroke-width:10}.opening.window{fill:#5aa7e822}
.pt-label{font-size:72px;fill:var(--fg);text-anchor:middle;paint-order:stroke;stroke:var(--card);stroke-width:14px}.dim{font-size:90px;fill:var(--muted);text-anchor:middle}
figure{margin:12px 0 20px;display:inline-block;vertical-align:top;margin-right:16px;max-width:100%}figcaption{font-weight:600;margin-bottom:4px}
table{border-collapse:collapse;width:100%;font-size:13px;margin:8px 0;display:block;overflow-x:auto}
th,td{text-align:left;padding:5px 8px;border-bottom:1px solid var(--furn-line);vertical-align:top}th{color:var(--muted);font-weight:600}
tr.assume td{font-style:italic}td.src{color:var(--muted);font-size:12px}
.legend{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:6px 18px;font-size:13px;color:var(--muted)}
.sw{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:middle}
.sw.socket{background:var(--socket)}.sw.switch{background:var(--switch)}.sw.light{background:var(--light)}.sw.power{background:var(--power)}.sw.low{background:var(--low)}.sw.control{background:var(--control)}
.warns li.warn{color:var(--warn)}.warns li.info{color:var(--muted)}footer{margin:40px 0 20px;font-size:13px}
`;
