// Знакомство: карусель из шагов пути клиента — от картинки плана до готового проекта.
// Показывается при первом заходе и по кнопке «Как это работает»; стрелки — листать, Esc — закрыть.

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { ONLINE_DEMO } from './recognize';

const KEY = 'el-prot:onboarding:v1';

export function onboardingSeen(): boolean {
  try { return localStorage.getItem(KEY) === 'done'; } catch { return true; }
}

function markSeen(): void {
  try { localStorage.setItem(KEY, 'done'); } catch { /* хранилище недоступно — покажем ещё раз */ }
}

interface Slide { title: string; text: string; art: ReactElement }

// Картинки 240×150: линии — currentColor, акцент — var(--accent).
const A = 'var(--accent)';
const SLIDES: Slide[] = [
  {
    title: 'Загрузите план',
    text: 'Скан или фото плана БТИ, картинка от застройщика, скриншот PDF или чертёж DXF — кнопка «Подложка…». Ничего не нужно обводить вручную.',
    art: (
      <>
        <rect x="40" y="18" width="120" height="114" rx="4" className="sheet" />
        <path d="M58 40h84v70H58z M100 40v34 M58 74h42 M120 74v36" className="thin" />
        <circle cx="190" cy="96" r="22" fill={A} opacity=".15" />
        <path d="M190 108V84 M180 94l10-10 10 10" stroke={A} strokeWidth="3" fill="none" strokeLinecap="round" />
      </>
    ),
  },
  {
    title: 'Распознаём план',
    text: ONLINE_DEMO
      ? '«Распознать план» найдёт стены, помещения, двери и окна прямо в браузере. Подписи и мебель читает модель зрения — она есть только в версии, запущенной на своём компьютере.'
      : '«Распознать план»: четыре агента работают параллельно — стены и помещения, подписи площадей, мебель, двери и окна. Модель зрения работает у вас на компьютере.',
    art: (
      <>
        <path d="M30 22h110v106H30z M85 22v52 M30 74h55 M110 74v54" className="wall" />
        <rect x="33" y="25" width="49" height="46" fill={A} opacity=".18" />
        <rect x="113" y="77" width="24" height="48" fill={A} opacity=".1" />
        {['стены', 'площади', 'мебель', 'проёмы'].map((t, i) => (
          <g key={t} transform={`translate(150 ${24 + i * 28})`}>
            <rect width="80" height="20" rx="10" className="chip" />
            <circle cx="11" cy="10" r="4" fill={A} />
            <text x="20" y="14" className="chip-text">{t}</text>
          </g>
        ))}
      </>
    ),
  },
  {
    title: 'Проверьте помещения',
    text: 'Сверьте названия, типы и площади, двери и окна. Слилось — «Разделить», распалось — «Объединить», неверна площадь — впишите её, и пересчитается масштаб всего плана.',
    art: (
      <>
        {[0, 1, 2].map((i) => (
          <g key={i} transform={`translate(28 ${24 + i * 36})`}>
            <rect width="140" height="26" rx="4" className="sheet" />
            <path d="M10 13h60" className="thin" />
            <path d="M112 13l6 6 10-12" stroke={A} strokeWidth="2.5" fill="none" strokeLinecap="round" />
          </g>
        ))}
        <g transform="translate(182 46)" stroke={A} strokeWidth="2.5" fill="none" strokeLinecap="round">
          <circle cx="10" cy="10" r="7" /><circle cx="10" cy="40" r="7" /><path d="M15 15l28 20 M15 35l28-20" />
        </g>
      </>
    ),
  },
  {
    title: 'Мебель — расставим сами',
    text: 'Нарисованную на плане мебель возьмём с чертежа, недостающую основную поставим сами: кровать, гарнитур, сантехнику, стиральную машину. Двигайте, растягивайте за углы, переносите в другую комнату.',
    art: (
      <>
        <path d="M30 18h180v116H30z" className="wall" />
        <rect x="120" y="22" width="56" height="70" rx="3" className="furn" />
        <path d="M124 26h22v12h-22z M150 26h22v12h-22z" className="thin" />
        <rect x="36" y="96" width="70" height="30" rx="3" className="furn" />
        {[[120, 22], [176, 22], [120, 92], [176, 92], [148, 92], [176, 57]].map(([x, y]) => (
          <rect key={`${x}${y}`} x={x! - 4} y={y! - 4} width="8" height="8" fill="var(--panel)" stroke={A} strokeWidth="1.5" />
        ))}
      </>
    ),
  },
  {
    title: 'Ответьте на анкету',
    text: 'Кто живёт, какая техника, газовая или электрическая плита, люстра или точечный свет, подсветка. Каждый ответ сразу меняет точки на плане.',
    art: (
      <>
        {['Плита', 'Основной свет', 'Подсветка'].map((t, i) => (
          <g key={t} transform={`translate(36 ${22 + i * 38})`}>
            <rect width="168" height="28" rx="6" className="sheet" />
            <text x="12" y="18" className="chip-text">{t}</text>
            <rect x="122" y="7" width="34" height="14" rx="7" fill={i === 1 ? 'none' : A} opacity={i === 1 ? 1 : 0.85} className={i === 1 ? 'thin' : ''} />
            <circle cx={i === 1 ? 129 : 149} cy="14" r="5" fill="var(--panel)" className="thin" />
          </g>
        ))}
      </>
    ),
  },
  {
    title: 'Готовый проект',
    text: 'Розетки, выключатели и свет с высотами и привязками, трассы, группы, щит — на листах A3. Скачайте PDF для электрика или сохраните проект файлом.',
    art: (
      <>
        <rect x="58" y="30" width="110" height="100" rx="3" className="sheet" transform="rotate(-6 113 80)" />
        <rect x="70" y="22" width="110" height="100" rx="3" className="sheet" />
        <path d="M84 40h50 M84 52h80 M84 64h70" className="thin" />
        <circle cx="96" cy="92" r="8" className="thin" /><path d="M90 92h12 M96 86v12" className="thin" />
        <rect x="120" y="82" width="44" height="26" rx="2" className="thin" fill="none" />
        <path d="M128 95l6-6 6 10 6-8 6 6" stroke={A} strokeWidth="2" fill="none" />
        <g transform="translate(186 92)"><rect width="40" height="26" rx="4" fill={A} /><text x="20" y="17" textAnchor="middle" className="pdf">PDF</text></g>
      </>
    ),
  },
];

interface Props {
  onClose: () => void;
  /** Последний слайд: сразу к делу. */
  onUpload: () => void;
  onDemo: () => void;
}

export function Onboarding({ onClose, onUpload, onDemo }: Props) {
  const [i, setI] = useState(0);
  const last = i === SLIDES.length - 1;
  const primary = useRef<HTMLButtonElement>(null);
  const close = (then?: () => void) => { markSeen(); onClose(); then?.(); };

  useEffect(() => { primary.current?.focus(); }, [i]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Пока карусель открыта, клавиши — только ей (Delete за ней не удалит выделенное на плане).
      if (e.key !== 'Tab' && e.key !== 'Enter' && e.key !== ' ') e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      if (e.key === 'ArrowRight') setI((x) => Math.min(x + 1, SLIDES.length - 1));
      if (e.key === 'ArrowLeft') setI((x) => Math.max(x - 1, 0));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="onb-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="onb" role="dialog" aria-modal="true" aria-labelledby="onb-title">
        <button type="button" className="onb-skip link" onClick={() => close()}>Пропустить</button>
        <div className="onb-viewport">
          <div className="onb-track" style={{ transform: `translateX(-${i * 100}%)` }}>
            {SLIDES.map((s, k) => (
              <section key={s.title} className="onb-slide" aria-hidden={k !== i}>
                <svg viewBox="0 0 240 150" className="onb-art" aria-hidden="true">{s.art}</svg>
                <p className="onb-step">Шаг {k + 1} из {SLIDES.length}</p>
                <h2 id={k === i ? 'onb-title' : undefined}>{s.title}</h2>
                <p className="onb-text">{s.text}</p>
              </section>
            ))}
          </div>
        </div>
        <div className="onb-dots" role="tablist" aria-label="Шаги">
          {SLIDES.map((s, k) => (
            <button key={s.title} type="button" role="tab" aria-selected={k === i} aria-label={s.title} className={k === i ? 'on' : ''} onClick={() => setI(k)} />
          ))}
        </div>
        <div className="onb-nav">
          <button type="button" onClick={() => setI(i - 1)} disabled={i === 0}>Назад</button>
          {last ? (
            <div className="onb-cta">
              <button type="button" onClick={() => close(onDemo)}>Посмотреть демо</button>
              <button type="button" ref={primary} className="primary" onClick={() => close(onUpload)}>Загрузить план</button>
            </div>
          ) : (
            <button type="button" ref={primary} className="primary" onClick={() => setI(i + 1)}>Далее</button>
          )}
        </div>
      </div>
    </div>
  );
}
