// Проверка распознанного плана: помещения, названия, типы и размеры. Пока пользователь не подтвердил,
// мебель не придумываем: если она нарисована на плане — берём её, иначе расставим после подтверждения.

import {
  OPENING_NAMES, areaM2, normalizePolygon, openingKind, openingRooms, roomConnectivity, roomNeighborsOf, setOpeningKind,
  type OpeningKind, type Plan, type Room, type RoomType,
} from '@el-prot/engine';
import { useState } from 'react';
import { ROOM_TYPES, furnitureLabel } from './project';

export interface ReviewState {
  /** На плане нарисована мебель (не только сантехника). */
  drawn: boolean;
  scale: string;
  notes: string[];
  /** Отброшенные куски без подписи — можно присоединить к соседу. */
  fragments: Room[];
}

interface Props {
  plan: Plan;
  review: ReviewState;
  selectedRoom?: string;
  onSelectRoom: (id: string | undefined) => void;
  onRename: (id: string, name: string) => void;
  onType: (id: string, type: RoomType) => void;
  /** Площадь помещения, м² — пересчитать масштаб всего плана. */
  onArea: (id: string, m2: number) => void;
  /** Помещение, которое сейчас режем (ждём линию на плане). */
  splitting: string | null;
  onSplit: (id: string) => void;
  /** Объединить: первое остаётся (название, тип), второе присоединяется. */
  onMerge: (keep: string, drop: string) => void;
  onAttach: (fragmentId: string, roomId: string) => void;
  /** Проём, выделенный на плане. */
  selectedOpening?: string;
  onSelectOpening: (kind: 'door' | 'window', id: string) => void;
  /** Правка плана (проёмы). */
  onPlan: (p: Plan) => void;
  /** Добавить проём кликом на плане — инструмент «Дверь» или «Окно». */
  onAddOpening: (kind: 'door' | 'window') => void;
  onConfirm: () => void;
  /** Закрыть без подтверждения (в мастере нет — там «Назад» и шаги). */
  onCancel?: () => void;
  /** Текст кнопки подтверждения (в мастере — «Далее: анкета»). */
  confirmLabel?: string;
}

const fmt = (v: number, d = 1) => v.toFixed(d).replace('.', ',');

export function RecognitionReview({ plan, review, selectedRoom, onSelectRoom, onRename, onType, onArea, splitting, onSplit, onMerge, onAttach, selectedOpening, onSelectOpening, onPlan, onAddOpening, onConfirm, onCancel, confirmLabel }: Props) {
  const [editArea, setEditArea] = useState<{ id: string; text: string } | null>(null);
  const commitArea = () => {
    if (!editArea) return;
    const v = Number(editArea.text.replace(',', '.'));
    if (v > 0.5 && v < 1000) onArea(editArea.id, v);
    setEditArea(null);
  };
  const conn = roomConnectivity(plan);
  const lonely = new Set(conn.unreachable.map((r) => r.id));
  const furnOf = (id: string) => {
    const counts = new Map<string, number>();
    for (const f of plan.furniture) if (f.room === id && f.type !== 'panel') counts.set(furnitureLabel(f.type), (counts.get(furnitureLabel(f.type)) ?? 0) + 1);
    return [...counts].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)).join(', ');
  };
  return (
    <div className="section review">
      <h3>Проверьте помещения</h3>
      <p className="hint">
        Сверьте с планом названия, типы и площади — от типа зависят розетки, свет и защита.
        {review.drawn
          ? ' Мебель с чертежа сохраним (кроме того, что не подходит помещению, — ванны в спальне), недостающую основную добавим сами.'
          : ' Мебель на чертеже не найдена — после подтверждения расставим основную по типам помещений.'}
        {' '}Потом её можно двигать, добавлять и удалять.
        {' '}Площадь неверна — исправьте её у любого помещения: пересчитается масштаб всего плана.
        {' '}Два помещения слились (кухня с прихожей) — «Разделить» и линия на плане; помещение распалось
        на куски — «Объединить с…».
      </p>
      <table className="review-table rooms">
        <thead><tr><th>Название</th><th>Тип</th><th>м²</th></tr></thead>
        <tbody>
          {plan.rooms.map((r) => {
            const poly = normalizePolygon(r.polygon);
            const xs = poly.map((p) => p.x);
            const ys = poly.map((p) => p.y);
            const size = `${fmt((Math.max(...xs) - Math.min(...xs)) / 1000, 2)} × ${fmt((Math.max(...ys) - Math.min(...ys)) / 1000, 2)} м`;
            const furn = furnOf(r.id);
            const area = areaM2(r.polygon);
            return (
              <tr key={r.id} className={selectedRoom === r.id ? 'sel' : ''} onMouseEnter={() => onSelectRoom(r.id)} onFocus={() => onSelectRoom(r.id)}>
                <td>
                  <input value={r.name} onChange={(e) => onRename(r.id, e.target.value)} aria-label="Название" />
                  <div className="muted small">{size}{furn ? ` · ${furn}` : ''}</div>
                  {lonely.has(r.id) && <div className="warn small">Нет двери: от входа сюда не попасть</div>}
                  <div className="room-edit">
                    <button type="button" className={splitting === r.id ? 'on' : ''} onClick={() => onSplit(r.id)} title="Провести на плане линию разреза: двумя кликами поперёк помещения">
                      {splitting === r.id ? 'Кликните 2 точки на плане…' : 'Разделить'}
                    </button>
                    <select value="" onChange={(e) => { if (e.target.value) onMerge(r.id, e.target.value); }} aria-label="Объединить с">
                      <option value="">Объединить с…</option>
                      {roomNeighborsOf(plan, r.id).map((n) => <option key={n.id} value={n.id}>{n.name} ({fmt(areaM2(n.polygon))} м²)</option>)}
                    </select>
                  </div>
                </td>
                <td>
                  <select value={r.type} onChange={(e) => onType(r.id, e.target.value as RoomType)} aria-label="Тип">
                    {ROOM_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                </td>
                <td>
                  <input
                    className="area" inputMode="decimal" aria-label="Площадь, м²"
                    value={editArea?.id === r.id ? editArea.text : fmt(area)}
                    onChange={(e) => setEditArea({ id: r.id, text: e.target.value })}
                    onBlur={commitArea}
                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setEditArea(null); }}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {review.fragments.length > 0 && (
        <>
          <h4>Отброшенные куски</h4>
          <p className="hint">Области без подписи (на плане — пунктиром): часть санузла за ванной, ниша. Если это часть помещения — присоедините.</p>
          <ul className="plain fragments">
            {review.fragments.map((f) => (
              <li key={f.id}>
                {f.name} · {fmt(areaM2(f.polygon))} м²{' '}
                <select value="" onChange={(e) => { if (e.target.value) onAttach(f.id, e.target.value); }} aria-label="Присоединить к">
                  <option value="">Присоединить к…</option>
                  {roomNeighborsOf({ ...plan, rooms: [...plan.rooms, f] }, f.id).map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                </select>
              </li>
            ))}
          </ul>
        </>
      )}
      {conn.noEntrance && <p className="warn small">Входная дверь не задана — укажите её в списке «Двери и окна» (вид «Входная дверь») или добавьте.</p>}
      {conn.unreachable.length > 0 && (
        <p className="warn small">
          Не связаны с входом: {conn.unreachable.map((r) => r.name).join(', ')}. Добавьте дверь или проход («+ Дверь» и клик по стене)
          или перетащите дверь на стену помещения — иначе выключатель у входа поставить некуда.
        </p>
      )}
      <Openings plan={plan} selected={selectedOpening} onSelect={onSelectOpening} onPlan={onPlan} onAdd={onAddOpening} />
      <p className="muted small">Масштаб {review.scale}. Контуры, двери и окна правятся на плане; лишнее помещение — выделите и Del.</p>
      {review.notes.length > 0 && <ul className="warns">{review.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
      <div className="review-actions">
        <button className="primary" onClick={onConfirm}>{confirmLabel ?? (review.drawn ? 'Всё верно — дополнить мебель' : 'Всё верно — расставить мебель')}</button>
        {onCancel && <button onClick={onCancel} title="Закрыть проверку без расстановки мебели">Позже</button>}
      </div>
    </div>
  );
}

/** Двери и окна: вид, ширина, куда открывается, петли; удалить; добавить на плане. */
function Openings({ plan, selected, onSelect, onPlan, onAdd }: {
  plan: Plan; selected?: string;
  onSelect: (kind: 'door' | 'window', id: string) => void;
  onPlan: (p: Plan) => void;
  onAdd: (kind: 'door' | 'window') => void;
}) {
  const list = [...plan.doors.map((d) => d.id), ...plan.windows.map((w) => w.id)];
  const upd = (fn: (p: Plan) => void) => { const next = structuredClone(plan); fn(next); onPlan(next); };
  return (
    <>
      <h4>Двери и окна</h4>
      <p className="hint">Сверьте с планом: от дверей зависят выключатели (со стороны ручки), от окон — розетки в откосах. Наведите на строку — проём подсветится.</p>
      <table className="review-table openings">
        <thead><tr><th>Проём</th><th>Вид</th><th>мм</th><th /></tr></thead>
        <tbody>
          {list.map((id) => {
            const kind = openingKind(plan, id)!;
            const isWin = kind === 'window';
            const d = plan.doors.find((x) => x.id === id);
            const w = plan.windows.find((x) => x.id === id);
            const at = (d ?? w)!.at;
            const rooms = openingRooms(plan, at);
            const where = rooms.length ? rooms.map((r) => r.name).join(' ↔ ') + (rooms.length < 2 && !isWin ? ' ↔ наружу' : '') : 'не на стене';
            // Между двумя помещениями — дверь или проход; на наружной стене — вход, балкон, окно.
            const kinds: OpeningKind[] = rooms.length >= 2 ? ['door', 'opening'] : ['entrance', 'balcony', 'window', 'opening'];
            if (!kinds.includes(kind)) kinds.unshift(kind);
            return (
              <tr key={id} className={selected === id ? 'sel' : ''} onMouseEnter={() => onSelect(isWin ? 'window' : 'door', id)}>
                <td>
                  <b>{id}</b> <span className="muted small">{where}</span>
                  {d && !d.portal && (
                    <div className="room-edit">
                      <select value={d.swingInto} aria-label="Открывается в" onChange={(e) => upd((p) => { p.doors.find((x) => x.id === id)!.swingInto = e.target.value; })}>
                        {rooms.map((r) => <option key={r.id} value={r.id}>в {r.name.toLowerCase()}</option>)}
                        {rooms.length < 2 && <option value="outside">наружу</option>}
                      </select>
                      <button type="button" title="Петли — смотрим из помещения, куда открывается" onClick={() => upd((p) => { const x = p.doors.find((y) => y.id === id)!; x.hinge = x.hinge === 'left' ? 'right' : 'left'; })}>
                        петли {d.hinge === 'left' ? 'слева' : 'справа'}
                      </button>
                    </div>
                  )}
                </td>
                <td>
                  <select value={kind} aria-label="Вид" onChange={(e) => onPlan(setOpeningKind(plan, id, e.target.value as OpeningKind))}>
                    {kinds.map((k) => <option key={k} value={k}>{OPENING_NAMES[k]}</option>)}
                  </select>
                </td>
                <td>
                  <input className="area" inputMode="numeric" aria-label="Ширина, мм" defaultValue={(d ?? w)!.widthMm} key={`${id}-${(d ?? w)!.widthMm}`}
                    onBlur={(e) => { const v = Math.round(Number(e.target.value)); if (v >= 300 && v <= 6000) upd((p) => { const x = p.doors.find((y) => y.id === id) ?? p.windows.find((y) => y.id === id); if (x) x.widthMm = v; }); }}
                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
                </td>
                <td>
                  <button type="button" className="link danger" title="Удалить проём" onClick={() => upd((p) => { p.doors = p.doors.filter((x) => x.id !== id); p.windows = p.windows.filter((x) => x.id !== id); })}>✕</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="room-edit">
        <button type="button" onClick={() => onAdd('door')} title="Кликните по стене на плане">+ Дверь</button>
        <button type="button" onClick={() => onAdd('window')} title="Кликните по наружной стене на плане">+ Окно</button>
      </div>
    </>
  );
}
