// Палитра мебели: кнопки с иконками (вид сверху, как на плане), по группам помещений.

import type { FurnitureType } from '@el-prot/engine';
import type { ReactElement } from 'react';
import { FURNITURE } from './project';

const GROUPS: { title: string; items: FurnitureType[] }[] = [
  { title: 'Спальня', items: ['bed', 'wardrobe', 'vanity'] },
  { title: 'Гостиная', items: ['sofa', 'tv', 'desk'] },
  { title: 'Кухня', items: ['kitchen', 'dining-table'] },
  { title: 'Санузел', items: ['bath', 'shower', 'toilet', 'sink-mirror', 'washer', 'towel-rail', 'water-heater'] },
  { title: 'Электрика', items: ['panel'] },
];

/** Короткие подписи под иконкой; полное название — во всплывающей подсказке. */
const SHORT: Partial<Record<FurnitureType, string>> = {
  'tv': 'ТВ', 'desk': 'Стол', 'vanity': 'Туалетный столик', 'dining-table': 'Обеденный стол', 'kitchen': 'Кухня',
  'sink-mirror': 'Раковина', 'washer': 'Стиралка', 'towel-rail': 'Полотенце­сушитель', 'water-heater': 'Бойлер', 'panel': 'Щит',
};

// Иконки 32×32, линии — currentColor; стена — сверху (y = 3).
const WALL = <line x1="2" y1="3" x2="30" y2="3" className="wall" />;
const ICONS: Record<FurnitureType, ReactElement> = {
  bed: <>{WALL}<rect x="6" y="4" width="20" height="25" rx="1.5" /><rect x="8" y="6" width="7" height="4" rx="1" /><rect x="17" y="6" width="7" height="4" rx="1" /><line x1="6" y1="13" x2="26" y2="13" /></>,
  wardrobe: <>{WALL}<rect x="3" y="4" width="26" height="9" /><line x1="11.7" y1="4" x2="11.7" y2="13" /><line x1="20.3" y1="4" x2="20.3" y2="13" /><line x1="5" y1="8.5" x2="27" y2="8.5" className="thin" /></>,
  vanity: <>{WALL}<rect x="7" y="4" width="18" height="8" /><ellipse cx="16" cy="6.5" rx="4" ry="2" className="thin" /><circle cx="16" cy="19" r="3.5" /></>,
  sofa: <>{WALL}<path d="M4 4h24v13H4z" /><path d="M4 4v13h3V8h18v9h3" className="thin" /><line x1="16" y1="8" x2="16" y2="17" className="thin" /></>,
  tv: <>{WALL}<rect x="5" y="4" width="22" height="2.5" className="solid" /><rect x="7" y="7.5" width="18" height="6" /></>,
  desk: <>{WALL}<rect x="5" y="4" width="22" height="10" /><rect x="12" y="17" width="8" height="7" rx="2" /></>,
  kitchen: <>{WALL}<rect x="2" y="4" width="28" height="9" /><circle cx="7" cy="8.5" r="2" /><circle cx="12" cy="8.5" r="2" /><rect x="18" y="5.5" width="7" height="6" rx="1" /><circle cx="21.5" cy="8.5" r="0.8" className="solid" /></>,
  'dining-table': <><rect x="8" y="10" width="16" height="12" rx="1" /><rect x="10" y="5" width="4" height="3.5" /><rect x="18" y="5" width="4" height="3.5" /><rect x="10" y="23.5" width="4" height="3.5" /><rect x="18" y="23.5" width="4" height="3.5" /></>,
  bath: <>{WALL}<rect x="3" y="4" width="26" height="13" rx="2" /><rect x="5.5" y="6" width="21" height="9" rx="4" className="thin" /><circle cx="25" cy="10.5" r="0.9" className="solid" /></>,
  shower: <>{WALL}<rect x="6" y="4" width="20" height="20" /><line x1="6" y1="24" x2="26" y2="4" className="thin" /><line x1="6" y1="4" x2="26" y2="24" className="thin" /><circle cx="16" cy="14" r="1.2" className="solid" /></>,
  toilet: <>{WALL}<rect x="10" y="4" width="12" height="5" rx="1" /><ellipse cx="16" cy="17" rx="5.5" ry="7.5" /><ellipse cx="16" cy="18" rx="3" ry="4.5" className="thin" /></>,
  'sink-mirror': <>{WALL}<path d="M7 4h18v4a9 9 0 0 1-18 0z" /><ellipse cx="16" cy="9" rx="5" ry="3.5" className="thin" /><line x1="9" y1="1" x2="23" y2="1" className="mirror" /></>,
  washer: <>{WALL}<rect x="7" y="4" width="18" height="18" rx="1.5" /><circle cx="16" cy="13.5" r="5.5" /><circle cx="16" cy="13.5" r="3" className="thin" /></>,
  'towel-rail': <>{WALL}<line x1="9" y1="4" x2="9" y2="8" /><line x1="23" y1="4" x2="23" y2="8" /><line x1="9" y1="8" x2="23" y2="8" /><line x1="9" y1="11" x2="23" y2="11" className="thin" /><line x1="9" y1="14" x2="23" y2="14" className="thin" /></>,
  'water-heater': <>{WALL}<circle cx="16" cy="12" r="8" /><path d="M13 9l2 6 1-4 1 4 2-6" className="thin" /></>,
  panel: <>{WALL}<rect x="8" y="4" width="16" height="9" /><path d="M17 5.5l-3.5 4h3l-2 3" className="bolt" /></>,
};

interface Props {
  value: FurnitureType;
  onChange: (t: FurnitureType) => void;
  /** Черновая расстановка: только в пустых помещениях или заново везде. */
  onAuto?: (all: boolean) => void;
}

export function FurniturePalette({ value, onChange, onAuto }: Props) {
  const label = (t: FurnitureType) => FURNITURE.find((f) => f.type === t)?.label ?? t;
  return (
    <div className="furn-palette" role="listbox" aria-label="Мебель">
      {onAuto && (
        <div className="furn-auto">
          <button type="button" className="primary" onClick={() => onAuto(false)} title="Добавить недостающую основную мебель (стоящая остаётся): кровать по осевой формуле, ТВ напротив, гарнитур, сантехника, стиральная машина, щит у входа">Дополнить автоматически</button>
          <button type="button" onClick={() => onAuto(true)} title="Убрать всю мебель и расставить заново">Заново во всех</button>
        </div>
      )}
      {GROUPS.map((g) => (
        <section key={g.title}>
          <h4>{g.title}</h4>
          <div className="furn-grid">
            {g.items.map((t) => (
              <button key={t} type="button" role="option" aria-selected={value === t} className={value === t ? 'on' : ''} title={label(t)} onClick={() => onChange(t)}>
                <svg viewBox="0 0 32 32" aria-hidden="true">{ICONS[t]}</svg>
                <span>{SHORT[t] ?? label(t)}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
