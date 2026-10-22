// Проверка распознанного плана: помещения, названия, типы и размеры. Пока пользователь не подтвердил,
// мебель не придумываем: если она нарисована на плане — берём её, иначе расставим после подтверждения.

import { areaM2, normalizePolygon, roomNeighborsOf, type Plan, type Room, type RoomType } from '@el-prot/engine';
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
  onConfirm: () => void;
  onCancel: () => void;
}

const fmt = (v: number, d = 1) => v.toFixed(d).replace('.', ',');

export function RecognitionReview({ plan, review, selectedRoom, onSelectRoom, onRename, onType, onArea, splitting, onSplit, onMerge, onAttach, onConfirm, onCancel }: Props) {
  const [editArea, setEditArea] = useState<{ id: string; text: string } | null>(null);
  const commitArea = () => {
    if (!editArea) return;
    const v = Number(editArea.text.replace(',', '.'));
    if (v > 0.5 && v < 1000) onArea(editArea.id, v);
    setEditArea(null);
  };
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
          : ' Мебели на чертеже нет — после подтверждения расставим основную по типам помещений.'}
        {' '}Потом её можно двигать, добавлять и удалять.
        {' '}Площадь неверна — исправьте её у любого помещения: пересчитается масштаб всего плана.
        {' '}Два помещения слились (кухня с прихожей) — «Разделить» и линия на плане; помещение распалось
        на куски — «Объединить с…».
      </p>
      <table className="review-table">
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
      <p className="muted small">Масштаб {review.scale}. Контуры, двери и окна правятся на плане; лишнее помещение — выделите и Del.</p>
      {review.notes.length > 0 && <ul className="warns">{review.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
      <div className="review-actions">
        <button className="primary" onClick={onConfirm}>{review.drawn ? 'Всё верно — дополнить мебель' : 'Всё верно — расставить мебель'}</button>
        <button onClick={onCancel} title="Закрыть проверку без расстановки мебели">Позже</button>
      </div>
    </div>
  );
}
