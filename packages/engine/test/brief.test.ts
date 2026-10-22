import { describe, expect, it } from 'vitest';
import { demoFlat, designProject, placePoints, resolveBrief, renderProject, type BriefInput, type Plan, type SupplyInput } from '../src/index.js';

const supply: SupplyInput = { phases: 1, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4, inputBreakerA: 63 };
const withBrief = (brief: BriefInput, patch: (p: Plan) => void = () => {}): Plan => {
  const p = structuredClone(demoFlat);
  p.brief = brief;
  patch(p);
  return p;
};
const pts = (p: Plan) => placePoints(p).points;

describe('анкета: значения по умолчанию и следствия', () => {
  it('без анкеты — как раньше (практика по умолчанию)', () => {
    expect(pts(demoFlat).length).toBe(pts(withBrief({})).length);
  });
  it('дети → УЗДП, пожилые → дежурный свет', () => {
    const b = resolveBrief({ household: { kids: 1, elderly: true } });
    expect(b.comfort.afdd).toBe(true);
    expect(b.lighting.nightLight).toBe(true);
    expect(resolveBrief({ household: { kids: 1 }, comfort: { afdd: false } }).comfort.afdd).toBe(false);
  });
});

describe('анкета меняет расстановку', () => {
  it('лампы на тумбах вместо бра — нет выводов и выключателей подсветки у кровати', () => {
    const b = pts(withBrief({ lighting: { bedside: 'table' } })).filter((p) => p.room === 'B');
    expect(b.some((p) => p.kind === 'lamp-outlet')).toBe(false);
    expect(b.some((p) => p.lightGroup?.startsWith('B:bed'))).toBe(false);
    expect(b.filter((p) => /socket/.test(p.kind) && p.heightMm === 700)).toHaveLength(4);
  });

  it('без USB — обычные розетки у кровати', () => {
    expect(pts(withBrief({ comfort: { usbSockets: false } })).some((p) => p.kind === 'usb-socket')).toBe(false);
  });

  it('робот-пылесос и самокат добавляют розетки в прихожей', () => {
    const base = pts(withBrief({}));
    const more = pts(withBrief({ appliances: { robotVacuum: true, scooter: true } }));
    expect(more.find((p) => p.appliance === 'robot-vacuum')?.heightMm).toBe(150);
    expect(more.some((p) => p.appliance === 'scooter')).toBe(true);
    expect(more.length).toBe(base.length + 2);
  });

  it('сушильная машина — розетка над стиральной и своя линия', () => {
    const r = designProject(withBrief({ appliances: { dryer: true } }), supply);
    expect(r.placement.points.find((p) => p.appliance === 'dryer')?.heightMm).toBe(1300);
    expect(r.circuits.some((c) => c.id === 'WC-DRYER')).toBe(true);
  });

  it('дежурный свет: выводы в прихожей и санузле и одна клавиша у входа', () => {
    const p = pts(withBrief({ lighting: { nightLight: true } }));
    const duty = p.filter((x) => x.lightGroup === 'H:duty');
    expect(duty.filter((x) => x.kind === 'cable-outlet').map((x) => x.room).sort()).toEqual(['H', 'WC']);
    expect(duty.filter((x) => /switch/.test(x.kind))).toHaveLength(1);
  });

  it('мастер-выключатель — клавиша у входа и реле в щите', () => {
    const r = designProject(withBrief({ comfort: { masterSwitch: true } }), supply);
    expect(r.placement.points.some((p) => p.lightGroup === 'H:master')).toBe(true);
    expect(r.panel!.supply.devices.some((d) => d.name.includes('мастер-выключателя'))).toBe(true);
  });

  it('без розеток в откосах и ёлки', () => {
    const p = pts(withBrief({ comfort: { windowReveals: false, christmasTree: false } }));
    expect(p.some((x) => x.reveal)).toBe(false);
    expect(p.some((x) => x.appliance === 'christmas-tree')).toBe(false);
  });

  it('бризер, увлажнитель и электрокарниз у окна', () => {
    const p = pts(withBrief({}, (pl) => Object.assign(pl.rooms.find((r) => r.id === 'B')!, { breather: true, humidifier: true, curtains: true })));
    expect(p.filter((x) => x.room === 'B' && ['breather', 'humidifier', 'curtains'].includes(x.appliance ?? '')).length).toBe(3);
  });

  it('надолго: резерв под ТВ в детской без ТВ', () => {
    const plan = withBrief({ household: { horizon: 'long' } }, (pl) => {
      pl.rooms.find((r) => r.id === 'B')!.type = 'kids';
      pl.furniture = pl.furniture.filter((f) => f.id !== 'tvB');
    });
    expect(pts(plan).some((x) => x.purpose.startsWith('Резерв под ТВ'))).toBe(true);
    plan.brief = { household: { horizon: 'short' } };
    expect(pts(plan).some((x) => x.purpose.startsWith('Резерв под ТВ'))).toBe(false);
  });

  it('УЗДП — на розеточных группах спален и детских', () => {
    const r = designProject(withBrief({ household: { kids: 2 } }), supply);
    expect(r.panel!.circuits.filter((c) => c.afdd).map((c) => c.id)).toEqual(['B-S']);
  });
});

describe('настройки Pro', () => {
  it('профиль «только нормы» — розетки на автоматах C', () => {
    const r = designProject(demoFlat, supply, { profile: 'norms' });
    expect(r.panel!.circuits.find((c) => c.id === 'L-S')!.breaker.curve).toBe('C');
  });
  it('УЗО санузла принудительно 30 мА', () => {
    const r = designProject(demoFlat, supply, { wetRcdMa: 30 });
    expect(r.panel!.circuits.filter((c) => c.id.startsWith('WC-')).every((c) => c.rcd.sensitivityMa === 30)).toBe(true);
  });
  it('каркасный дом (A1) — сечения не меньше, чем в кладке', () => {
    const a = designProject(demoFlat, supply, { install: 'C' }).panel!.circuits;
    const b = designProject(demoFlat, supply, { install: 'A1' }).panel!.circuits;
    for (const c of b) expect(c.cable.sectionMm2).toBeGreaterThanOrEqual(a.find((x) => x.id === c.id)!.cable.sectionMm2);
  });
});

describe('листы', () => {
  it('исходные данные анкеты на листе «Общие данные»', () => {
    const plan = withBrief({ household: { kids: 1 } });
    const r = designProject(plan, supply);
    const html = renderProject(plan, r.placement, r.panel!);
    expect(html).toContain('Исходные данные (анкета заказчика)');
    expect(html).toContain('Детей: 1');
    expect(html).toContain('со шторками');
  });
});

describe('анкета: основной свет и подсветка', () => {
  const ceil = (p: Plan, room: string) => pts(p).filter((x) => x.room === room && x.kind === 'ceiling-light' && x.autoLight);
  it('точечные — сеткой вместо люстры, 0,5 м от стен; выключатели те же', () => {
    const plan = withBrief({ lighting: { main: 'spots' } });
    const b = ceil(plan, 'B');
    expect(b.length).toBeGreaterThanOrEqual(4);
    expect(b.every((x) => x.lightKind === 'spot' && x.lightGroup === 'B:main')).toBe(true);
    const switches = (pl: Plan) => pts(pl).filter((x) => x.room === 'B' && /switch/.test(x.kind)).length;
    expect(switches(plan)).toBe(switches(demoFlat));
  });
  it('люстра + точечные — в жилой комнате две группы и отдельная клавиша, в прихожей только точечные', () => {
    const plan = withBrief({ lighting: { main: 'both' } });
    const b = ceil(plan, 'B');
    expect(b.filter((x) => x.lightKind === 'ceiling')).toHaveLength(1);
    expect(b.filter((x) => x.lightGroup === 'B:spots').length).toBeGreaterThan(1);
    expect(pts(plan).some((x) => x.lightGroup === 'B:spots' && /switch/.test(x.kind))).toBe(true);
    const hall = demoFlat.rooms.find((r) => r.type === 'hall')!;
    expect(ceil(plan, hall.id).every((x) => x.lightKind === 'spot')).toBe(true);
  });
  it('лента в карнизе — вывод под потолком и своя клавиша; только где выбрано', () => {
    const living = pts(withBrief({ lighting: { accent: 'living' } }));
    const all = pts(withBrief({ lighting: { accent: 'all' } }));
    const cornice = (list: typeof living) => list.filter((x) => x.lightGroup?.endsWith(':cornice') && x.kind === 'cable-outlet');
    const L = demoFlat.rooms.find((r) => r.type === 'living')!.id;
    expect(cornice(living).map((x) => x.room)).toEqual([L]);
    expect(cornice(all).length).toBeGreaterThan(1);
    expect(cornice(living)[0]!.heightMm).toBe((demoFlat.ceilingMm) - 100);
    expect(living.some((x) => x.lightGroup === `${L}:cornice` && /switch/.test(x.kind))).toBe(true);
    expect(pts(demoFlat).some((x) => x.lightGroup?.endsWith(':cornice'))).toBe(false);
  });
  it('ручной точечный в помещении убирает автоматическую сетку', () => {
    const plan = withBrief({ lighting: { main: 'spots' } }, (p) => { p.lights = [{ id: 'L1', room: 'B', at: { x: 9000, y: 1600 }, kind: 'spot' }]; });
    expect(ceil(plan, 'B')).toHaveLength(0);
    expect(pts(plan).filter((x) => x.room === 'B' && x.lightId === 'L1')).toHaveLength(1);
  });
});

describe('анкета: плита', () => {
  it('газовая — без линий варочной панели и духовки, розетка под электроподжиг', () => {
    const gas = designProject(withBrief({ appliances: { stove: 'gas' } }), supply);
    const el = designProject(withBrief({}), supply);
    const groups = (r: typeof gas) => r.placement.points.map((p) => p.group);
    expect(groups(el)).toContain('hob');
    expect(groups(gas)).not.toContain('hob');
    expect(groups(gas)).not.toContain('oven');
    expect(gas.placement.points.some((p) => p.appliance === 'gas-stove')).toBe(true);
    expect(gas.panel!.circuits.length).toBeLessThan(el.panel!.circuits.length);
  });
});
