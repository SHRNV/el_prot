// Свойства выбранного объекта и объекта в целом.

import type { ReactNode } from 'react';
import {
  areaM2, cleanPolygon, doorRooms, perimeterMm, roomWalls, simplifyRoom,
  type Door, type KitchenItem, type LightKind, type Plan, type PlanLight, type Room, type RoomType, type WallFurniture, type Window,
} from '@el-prot/engine';
import type { Selection } from './Canvas';
import { KITCHEN_KINDS, ROOM_TYPES, furnitureLabel, type Project, type UiMode } from './project';
import { LIGHT_KINDS } from './LightPalette';

interface Props {
  project: Project;
  mode: UiMode;
  selection: Selection;
  onCommit: (p: Project) => void;
  onSelect: (s: Selection) => void;
}

export function Inspector({ project, mode, selection, onCommit, onSelect }: Props) {
  const pro = mode === 'pro';
  const plan = project.plan;
  const setPlan = (fn: (p: Plan) => void) => {
    const next = structuredClone(project);
    fn(next.plan);
    onCommit(next);
  };

  if (!selection) return <ProjectProps project={project} pro={pro} onCommit={onCommit} />;

  if (selection.kind === 'room') {
    const r = plan.rooms.find((x) => x.id === selection.id);
    if (!r) return null;
    const upd = (fn: (x: Room) => void) => setPlan((p) => fn(p.rooms.find((x) => x.id === r.id)!));
    return (
      <Section title="Помещение" onDelete={() => { setPlan((p) => {
        p.rooms = p.rooms.filter((x) => x.id !== r.id);
        p.furniture = p.furniture.filter((f) => f.room !== r.id);
      }); onSelect(null); }}>
        <Field label="Название"><input value={r.name} onChange={(e) => upd((x) => { x.name = e.target.value; })} /></Field>
        <Field label="Тип">
          <select value={r.type} onChange={(e) => upd((x) => { x.type = e.target.value as RoomType; })}>
            {ROOM_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </Field>
        <Check label="Кондиционер" checked={!!r.ac} onChange={(v) => upd((x) => { x.ac = v; })} />
        <Check label="Тёплый пол с терморегулятором" checked={!!r.floorHeating} onChange={(v) => upd((x) => { x.floorHeating = v; })} />
        {pro && <Field label="Высота потолка, мм"><Num value={r.ceilingMm ?? plan.ceilingMm} onChange={(v) => upd((x) => { x.ceilingMm = v === plan.ceilingMm ? undefined : v; })} /></Field>}
        <p className="hint">{areaM2(r.polygon).toFixed(1)} м², периметр {(perimeterMm(r.polygon) / 1000).toFixed(1)} м. Стены: {roomWalls(r).map((w) => `${w.letter}${w.endLetter} ${Math.round(w.lengthMm)}`).join(', ')}.</p>
        <p className="hint">Перетащите помещение или его вершины; двойной клик по вершине — удалить её. Углы обозначены буквами по часовой стрелке от левого верхнего.</p>
        {(() => {
          const extra = r.polygon.length - cleanPolygon(r.polygon).length;
          return (
            <button type="button" disabled={!extra} title="Убрать повторы и точки на прямой между соседними углами (лишние клики при обводке)"
              onClick={() => onCommit({ ...project, plan: simplifyRoom(project.plan, r.id).plan })}>
              {extra ? `Убрать лишние вершины (${extra})` : 'Лишних вершин нет'}
            </button>
          );
        })()}
      </Section>
    );
  }

  if (selection.kind === 'door') {
    const d = plan.doors.find((x) => x.id === selection.id);
    if (!d) return null;
    const rooms = doorRooms(plan, d);
    const upd = (fn: (x: Door) => void) => setPlan((p) => fn(p.doors.find((x) => x.id === d.id)!));
    return (
      <Section title={`Дверь ${d.id}`} onDelete={() => { setPlan((p) => { p.doors = p.doors.filter((x) => x.id !== d.id); }); onSelect(null); }}>
        <Field label="Ширина проёма, мм"><Num value={d.widthMm} step={50} onChange={(v) => upd((x) => { x.widthMm = v; })} /></Field>
        <Field label="Открывается в">
          <select value={d.swingInto} onChange={(e) => upd((x) => { x.swingInto = e.target.value; })}>
            {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            {rooms.length < 2 && <option value="outside">наружу</option>}
          </select>
        </Field>
        <Field label="Петли (смотрим изнутри)">
          <div className="seg">
            <button className={d.hinge === 'left' ? 'on' : ''} onClick={() => upd((x) => { x.hinge = 'left'; })}>слева</button>
            <button className={d.hinge === 'right' ? 'on' : ''} onClick={() => upd((x) => { x.hinge = 'right'; })}>справа</button>
          </div>
        </Field>
        <Check label="Портал (двери пока нет)" checked={!!d.portal} onChange={(v) => upd((x) => { x.portal = v; })} />
        <Check label="Входная дверь" checked={!!d.entrance} onChange={(v) => upd((x) => { x.entrance = v; })} />
        <p className="hint">Выключатели ставятся со стороны ручки, в 150 мм от проёма. У портала задайте будущую дверь — выключатель не попадёт в зону полотна.</p>
        {rooms.length === 0 && <p className="warn">Дверь не стоит на стене помещения — перетащите её на стену.</p>}
      </Section>
    );
  }

  if (selection.kind === 'light') {
    const l = (plan.lights ?? []).find((x) => x.id === selection.id);
    if (!l) return null;
    const upd = (fn: (x: PlanLight) => void) => setPlan((p) => fn((p.lights ?? []).find((x) => x.id === l.id)!));
    const room = plan.rooms.find((r) => r.id === l.room);
    const onWall = l.kind === 'wall' || l.kind === 'strip';
    const group = l.group ?? (onWall ? 'accent' : 'main');
    return (
      <Section title={`Светильник ${l.id}${room ? ` · ${room.name}` : ''}`} onDelete={() => { setPlan((p) => { p.lights = (p.lights ?? []).filter((x) => x.id !== l.id); }); onSelect(null); }}>
        <Field label="Вид">
          <select value={l.kind} onChange={(e) => upd((x) => { x.kind = e.target.value as LightKind; })}>
            {LIGHT_KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
          </select>
        </Field>
        <Field label="Группа (клавиша)">
          <select value={['main', 'spots', 'accent'].includes(group) ? group : 'custom'} onChange={(e) => upd((x) => { x.group = e.target.value === 'custom' ? `own-${x.id}` : e.target.value; })}>
            <option value="main">Основной свет</option>
            <option value="spots">Точечный свет (вторая клавиша)</option>
            <option value="accent">Подсветка</option>
            <option value="custom">Своя клавиша</option>
          </select>
        </Field>
        {onWall && <Field label="Высота вывода, мм"><Num value={l.heightMm ?? (l.kind === 'wall' ? 1700 : (plan.ceilingMm ?? 2700) - 100)} step={50} onChange={(v) => upd((x) => { x.heightMm = v; })} /></Field>}
        <p className="hint">{onWall ? 'Вывод у стены; лента — под блок питания у карниза или в нише.' : 'Перетащите светильник на плане. Ручной основной свет заменяет автоматический в этом помещении.'}</p>
      </Section>
    );
  }
  if (selection.kind === 'window') {
    const w = plan.windows.find((x) => x.id === selection.id);
    if (!w) return null;
    const upd = (fn: (x: Window) => void) => setPlan((p) => fn(p.windows.find((x) => x.id === w.id)!));
    return (
      <Section title={`Окно ${w.id}`} onDelete={() => { setPlan((p) => { p.windows = p.windows.filter((x) => x.id !== w.id); }); onSelect(null); }}>
        <Field label="Ширина, мм"><Num value={w.widthMm} step={50} onChange={(v) => upd((x) => { x.widthMm = v; })} /></Field>
        <Field label="Подоконник от пола, мм"><Num value={w.sillMm} step={50} onChange={(v) => upd((x) => { x.sillMm = v; })} /></Field>
        <Field label="Верх проёма, мм"><Num value={w.topMm} step={50} onChange={(v) => upd((x) => { x.topMm = v; })} /></Field>
        <p className="hint">В жилых комнатах и на кухне в откос ставится розетка; у рабочего стола — ещё и выключатель.</p>
      </Section>
    );
  }

  const f = plan.furniture.find((x) => x.id === selection.id);
  if (!f) return null;
  const room = plan.rooms.find((r) => r.id === f.room);
  const upd = (fn: (x: WallFurniture) => void) => setPlan((p) => fn(p.furniture.find((x) => x.id === f.id)!));
  const opts = f.opts ?? {};
  return (
    <Section title={furnitureLabel(f.type)} onDelete={() => { setPlan((p) => { p.furniture = p.furniture.filter((x) => x.id !== f.id); }); onSelect(null); }}>
      <Field label="Стена">
        <select value={String(f.wall)} onChange={(e) => upd((x) => { x.wall = e.target.value; })}>
          {room && roomWalls(room).map((w) => <option key={w.letter} value={w.letter}>{w.letter}–{w.endLetter} ({Math.round(w.lengthMm)} мм)</option>)}
        </select>
      </Field>
      {pro && <Field label="Центр от левого угла стены, мм"><Num value={f.centerMm} step={10} onChange={(v) => upd((x) => { x.centerMm = v; })} /></Field>}
      <Field label="Ширина, мм"><Num value={f.widthMm} step={50} onChange={(v) => upd((x) => { x.widthMm = v; })} /></Field>
      {pro && <Field label="Глубина, мм"><Num value={f.depthMm} step={50} onChange={(v) => upd((x) => { x.depthMm = v; })} /></Field>}
      {f.type === 'desk' && <Field label="Высота столешницы, мм"><Num value={f.heightMm ?? 750} step={10} onChange={(v) => upd((x) => { x.heightMm = v; })} /></Field>}
      {f.type === 'bed' && (
        <>
          <Field label="Матрас, мм">
            <select value={opts.mattressMm ?? 1600} onChange={(e) => upd((x) => { x.opts = { ...x.opts, mattressMm: Number(e.target.value) }; x.widthMm = Number(e.target.value) + 100; })}>
              {[900, 1200, 1400, 1600, 1800, 2000].map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </Field>
          <Check label="Высокое изголовье (выключатели над тумбами)" checked={!!opts.highHeadboard} onChange={(v) => upd((x) => { x.opts = { ...x.opts, highHeadboard: v }; })} />
          <p className="hint">Ось кровати по практике монтажа: от стены с окном 1650 / 1750 мм, от стены со шкафом 2450 / 2550 мм (матрас 160 / 180).</p>
        </>
      )}
      {f.type === 'tv' && (
        <>
          <Field label="Центр ТВ от пола, мм"><Num value={opts.tvCenterMm ?? 1200} step={50} onChange={(v) => upd((x) => { x.opts = { ...x.opts, tvCenterMm: v }; })} /></Field>
          <Field label="Верх тумбы, мм"><Num value={opts.standTopMm ?? 500} step={10} onChange={(v) => upd((x) => { x.opts = { ...x.opts, standTopMm: v }; })} /></Field>
        </>
      )}
      {f.type === 'kitchen' && (
        <KitchenEditor
          countertop={opts.countertopMm ?? 900}
          items={opts.items ?? []}
          width={f.widthMm}
          onChange={(countertopMm, items) => upd((x) => { x.opts = { ...x.opts, countertopMm, items }; })}
        />
      )}
    </Section>
  );
}

function KitchenEditor({ countertop, items, width, onChange }: { countertop: number; items: KitchenItem[]; width: number; onChange: (c: number, items: KitchenItem[]) => void }) {
  // Модули идут подряд слева направо; духовка под варочной — на той же позиции.
  const relayout = (list: KitchenItem[]) => {
    let x = 0;
    return list.map((it, i) => {
      const prev = list[i - 1];
      if (it.kind === 'oven' && prev?.kind === 'hob') return { ...it, fromMm: prev.fromMm ?? 0 };
      const r = { ...it, fromMm: x };
      x += it.widthMm;
      return r;
    });
  };
  const used = items.filter((it, i) => !(it.kind === 'oven' && items[i - 1]?.kind === 'hob')).reduce((s, it) => s + it.widthMm, 0);
  return (
    <div className="kitchen">
      <Field label="Высота столешницы, мм"><Num value={countertop} step={10} onChange={(v) => onChange(v, items)} /></Field>
      <div className="kit-head">Модули слева направо <span className={used > width ? 'warn' : 'hint'}>{used} / {width} мм</span></div>
      {items.map((it, i) => (
        <div className="kit-row" key={i}>
          <select value={it.kind} onChange={(e) => { const n = [...items]; n[i] = { ...it, kind: e.target.value as KitchenItem['kind'] }; onChange(countertop, relayout(n)); }}>
            {KITCHEN_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </select>
          <Num value={it.widthMm} step={50} onChange={(v) => { const n = [...items]; n[i] = { ...it, widthMm: v }; onChange(countertop, relayout(n)); }} />
          <button title="Выше" disabled={i === 0} onClick={() => { const n = [...items]; [n[i - 1], n[i]] = [n[i]!, n[i - 1]!]; onChange(countertop, relayout(n)); }}>↑</button>
          <button title="Удалить" onClick={() => onChange(countertop, relayout(items.filter((_, j) => j !== i)))}>×</button>
        </div>
      ))}
      <button className="add" onClick={() => onChange(countertop, relayout([...items, { kind: 'cabinet', fromMm: 0, widthMm: 600 }]))}>+ модуль</button>
    </div>
  );
}

function ProjectProps({ project, pro, onCommit }: { project: Project; pro: boolean; onCommit: (p: Project) => void }) {
  const upd = (fn: (p: Project) => void) => {
    const next = structuredClone(project);
    fn(next);
    onCommit(next);
  };
  const s = project.supply;
  return (
    <Section title="Объект">
      <Field label="Название"><input value={project.plan.name} onChange={(e) => upd((p) => { p.plan.name = e.target.value; p.meta.object = e.target.value; })} /></Field>
      {pro && <Field label="Шифр проекта"><input value={project.meta.code ?? ''} onChange={(e) => upd((p) => { p.meta.code = e.target.value; })} /></Field>}
      {pro && <Field label="Разработал"><input value={project.meta.author ?? ''} onChange={(e) => upd((p) => { p.meta.author = e.target.value; })} /></Field>}
      <Field label="Высота потолков, мм"><Num value={project.plan.ceilingMm} step={10} onChange={(v) => upd((p) => { p.plan.ceilingMm = v; })} /></Field>
      <Field label="Рост жильца, см (домофон, терморегуляторы)"><Num value={project.plan.residentHeightCm ?? 175} onChange={(v) => upd((p) => { p.plan.residentHeightCm = v; })} /></Field>
      <h4>Ввод</h4>
      <Field label="Фазы">
        <div className="seg">
          {[1, 3].map((n) => <button key={n} className={s.phases === n ? 'on' : ''} onClick={() => upd((p) => { p.supply.phases = n as 1 | 3; })}>{n}ф</button>)}
        </div>
      </Field>
      <Field label="Разрешённая мощность, кВт"><Num value={s.allowedPowerKW} onChange={(v) => upd((p) => { p.supply.allowedPowerKW = v; })} /></Field>
      {pro && <>
      <Field label="Вводной автомат по ТУ, А (пусто — подобрать)">
        <input value={s.inputBreakerA ?? ''} inputMode="numeric" onChange={(e) => upd((p) => { const v = Number(e.target.value); p.supply.inputBreakerA = e.target.value && v > 0 ? v : undefined; })} />
      </Field>
      <Field label="Заземление">
        <select value={s.earthing} onChange={(e) => upd((p) => { p.supply.earthing = e.target.value as typeof s.earthing; })}>
          <option value="TN-C-S">TN-C-S</option><option value="TN-S">TN-S</option><option value="TT">TT</option>
        </select>
      </Field>
      <Check label="Воздушный ввод (СИП)" checked={s.overheadInput} onChange={(v) => upd((p) => { p.supply.overheadInput = v; })} />
      <Field label="Петля внешней сети Ze, Ом (замер)"><Num value={s.ZeOhm ?? 0.6} step={0.05} onChange={(v) => upd((p) => { p.supply.ZeOhm = v; })} /></Field>
      <h4>Расчёт (Pro)</h4>
      <Field label="Профиль правил">
        <select value={project.settings.profile} onChange={(e) => upd((p) => { p.settings.profile = e.target.value as typeof p.settings.profile; })}>
          <option value="practice">Практика монтажа (поверх норм)</option>
          <option value="norms">Только нормы (ГОСТ, ПУЭ)</option>
        </select>
      </Field>
      <Field label="Прокладка кабеля">
        <select value={project.settings.install} onChange={(e) => upd((p) => { p.settings.install = e.target.value as typeof p.settings.install; })}>
          <option value="C">Штроба в кладке / бетоне (C)</option>
          <option value="B1">В трубе по стене (B1)</option>
          <option value="A1">Каркас с утеплителем (A1)</option>
        </select>
      </Field>
      <Field label="Коэффициент одновременности"><Num value={project.settings.simultaneity} step={0.05} onChange={(v) => upd((p) => { p.settings.simultaneity = Math.min(1, Math.max(0.2, v)); })} /></Field>
      <Field label="УЗО влажных зон">
        <div className="seg">
          {(['auto', 10, 30] as const).map((v) => <button key={v} className={project.settings.wetRcdMa === v ? 'on' : ''} onClick={() => upd((p) => { p.settings.wetRcdMa = v; })}>{v === 'auto' ? 'авто' : `${v} мА`}</button>)}
        </div>
      </Field>
      <Field label="Тёплый пол, Вт/м²"><Num value={project.settings.floorHeatingWm2} step={10} onChange={(v) => upd((p) => { p.settings.floorHeatingWm2 = v; })} /></Field>
      <p className="hint">«Авто» — 10 мА, если оценка утечки линии ≤ 1/3 уставки (Энерголикбез), иначе 30 мА.</p>
      </>}
      <p className="hint">Выберите инструмент слева и рисуйте: помещения — протягиванием, двери, окна и мебель — кликом у стены.</p>
    </Section>
  );
}

function Section({ title, children, onDelete }: { title: string; children: ReactNode; onDelete?: () => void }) {
  return (
    <div className="section">
      <div className="section-head"><h3>{title}</h3>{onDelete && <button className="danger" onClick={onDelete}>Удалить</button>}</div>
      {children}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <label className="check"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
}

function Num({ value, onChange, step = 1 }: { value: number; onChange: (v: number) => void; step?: number }) {
  return <input type="number" value={value} step={step} onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange(v); }} />;
}
