// Палитра светильников для инструмента «Свет»: вид и группа (основной свет или подсветка).

import type { LightKind } from '@el-prot/engine';
import type { ReactElement } from 'react';

export const LIGHT_KINDS: { kind: LightKind; label: string; hint: string }[] = [
  { kind: 'ceiling', label: 'Люстра', hint: 'Потолочный светильник — кликните в помещении' },
  { kind: 'spot', label: 'Точечный', hint: 'Точечный светильник; кликайте по очереди, чтобы поставить ряд' },
  { kind: 'pendant', label: 'Подвес', hint: 'Подвес над столом, островом, барной стойкой' },
  { kind: 'wall', label: 'Бра', hint: 'Настенный светильник — кликните у стены' },
  { kind: 'strip', label: 'Лента', hint: 'Светодиодная лента: вывод под блок питания у стены (карниз, ниша, подсветка)' },
];

const ICONS: Record<LightKind, ReactElement> = {
  ceiling: <><circle cx="16" cy="16" r="9" /><line x1="9.6" y1="9.6" x2="22.4" y2="22.4" /><line x1="22.4" y1="9.6" x2="9.6" y2="22.4" /></>,
  spot: <><circle cx="16" cy="16" r="5" /><circle cx="16" cy="16" r="1.6" className="solid" /></>,
  pendant: <><line x1="16" y1="3" x2="16" y2="12" /><path d="M9 20a7 7 0 0 1 14 0z" /><line x1="13" y1="24" x2="19" y2="24" className="thin" /></>,
  wall: <><line x1="4" y1="6" x2="4" y2="26" className="wall" /><path d="M5 12h6l6 4-6 4H5z" /></>,
  strip: <><line x1="3" y1="5" x2="29" y2="5" className="wall" /><line x1="4" y1="10" x2="28" y2="10" strokeDasharray="2 2" /><rect x="12" y="17" width="8" height="6" rx="1" /></>,
};

interface Props {
  kind: LightKind;
  accent: boolean;
  onKind: (k: LightKind) => void;
  onAccent: (v: boolean) => void;
}

export function LightPalette({ kind, accent, onKind, onAccent }: Props) {
  return (
    <div className="furn-palette" aria-label="Свет">
      <div className="furn-grid">
        {LIGHT_KINDS.map((l) => (
          <button key={l.kind} type="button" className={kind === l.kind ? 'on' : ''} title={l.hint} onClick={() => onKind(l.kind)}>
            <svg viewBox="0 0 32 32" aria-hidden="true">{ICONS[l.kind]}</svg>
            <span>{l.label}</span>
          </button>
        ))}
      </div>
      <div className="seg light-group" role="radiogroup" aria-label="Группа">
        <button type="button" className={!accent ? 'on' : ''} onClick={() => onAccent(false)} title="Основной свет помещения: клавиша у входа, проходные у кровати и дивана">Основной</button>
        <button type="button" className={accent ? 'on' : ''} onClick={() => onAccent(true)} title="Подсветка: своя клавиша">Подсветка</button>
      </div>
      <p className="hint">Выбор — перетащить светильник, Del — удалить. Ручной основной свет заменяет автоматический (люстру или сетку точечных) в этом помещении. Вид основного света и подсветку по умолчанию задаёт анкета.</p>
    </div>
  );
}
