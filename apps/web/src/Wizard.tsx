// Путь клиента по шагам: начало (новый / открыть / демо) → план → масштаб → распознавание →
// помещения → расстановка мебели → правка мебели → анкета → готовый проект. На шаге анкеты
// электроточки уже на плане: ответ сразу перестраивает их. Мастер — слой над
// редактором: на каждом шаге справа только то, что нужно сейчас, слева — только нужные инструменты,
// электроточки появляются на последнем шаге. «В редактор» — все инструменты сразу.

import type { ReactNode } from 'react';
import type { Tool } from './Canvas';

export type Step = 'upload' | 'scale' | 'recognize' | 'rooms' | 'brief' | 'furnish' | 'furniture' | 'result';

export const STEPS: { id: Step; label: string }[] = [
  { id: 'upload', label: 'План' },
  { id: 'scale', label: 'Масштаб' },
  { id: 'recognize', label: 'Распознавание' },
  { id: 'rooms', label: 'Помещения' },
  { id: 'furnish', label: 'Мебель' },
  { id: 'furniture', label: 'Правка мебели' },
  { id: 'brief', label: 'Анкета' },
  { id: 'result', label: 'Проект' },
];

/** Инструменты на шаге (пусто — панели инструментов нет, план шире). */
export const STEP_TOOLS: Record<Step, Tool[]> = {
  upload: [],
  scale: ['select'],
  recognize: [],
  rooms: ['select', 'room', 'poly', 'door', 'window'],
  brief: [],
  furnish: [],
  furniture: ['select', 'furniture'],
  result: ['select', 'light'],
};

export interface WizardState { step: Step; /** Дальний пройденный шаг — до него можно вернуться кликом. */ max: Step }

const KEY = 'el-prot:wizard:v1';
const order = (s: Step) => STEPS.findIndex((x) => x.id === s);

export function loadWizard(): WizardState | null {
  try {
    const raw = localStorage.getItem(KEY);
    const w = raw ? (JSON.parse(raw) as WizardState) : null;
    return w && order(w.step) >= 0 ? w : null;
  } catch { return null; }
}

export function saveWizard(w: WizardState | null): void {
  try { if (w) localStorage.setItem(KEY, JSON.stringify(w)); else localStorage.removeItem(KEY); } catch { /* недоступно */ }
}

/** Перейти на шаг: дальний пройденный — не меньше текущего. */
export function goStep(w: WizardState | null, step: Step): WizardState {
  const max = w && order(w.max) > order(step) ? w.max : step;
  return { step, max };
}

export const nextStep = (s: Step): Step => STEPS[Math.min(order(s) + 1, STEPS.length - 1)]!.id;
export const prevStep = (s: Step): Step => STEPS[Math.max(order(s) - 1, 0)]!.id;

/** Полоса шагов: пройденные — с галочкой и кликабельны, впереди — недоступны. */
export function Stepper({ w, onGo, onExit }: { w: WizardState; onGo: (s: Step) => void; onExit: () => void }) {
  const cur = order(w.step);
  const max = order(w.max);
  return (
    <nav className="stepper" aria-label="Шаги">
      <ol>
        {STEPS.map((s, i) => (
          <li key={s.id} className={i === cur ? 'on' : i < cur || i <= max ? 'done' : ''}>
            <button type="button" disabled={i > max} aria-current={i === cur ? 'step' : undefined} onClick={() => onGo(s.id)}>
              <span className="num">{i < cur ? '✓' : i + 1}</span>
              <span className="lbl">{s.label}</span>
            </button>
          </li>
        ))}
      </ol>
      <button type="button" className="link stepper-exit" onClick={onExit} title="Все инструменты редактора сразу, без шагов">В редактор</button>
    </nav>
  );
}

/** Каркас панели шага: заголовок, пояснение, содержимое, «Назад» / «Далее». */
export function StepPanel({ step, title, hint, children, onBack, next }: {
  step: Step; title: string; hint?: ReactNode; children?: ReactNode;
  onBack?: () => void;
  /** Кнопка «Далее»: текст, действие, недоступна — почему. */
  next?: { label: string; onClick: () => void; disabled?: string };
}) {
  const i = order(step);
  return (
    <div className="section step-panel">
      <p className="step-of">Шаг {i + 1} из {STEPS.length}</p>
      <h3>{title}</h3>
      {hint && <div className="hint step-hint">{hint}</div>}
      {children}
      <div className="step-nav">
        {onBack ? <button type="button" onClick={onBack}>Назад</button> : <span />}
        {next && (
          <button type="button" className="primary" disabled={!!next.disabled} title={next.disabled} onClick={next.onClick}>{next.label}</button>
        )}
      </div>
      {next?.disabled && <p className="muted small step-why">{next.disabled}</p>}
    </div>
  );
}

/** Стартовое окно: продолжить / новый по плану / открыть файл / демо. */
export function StartWindow({ continueName, onContinue, onNew, onOpen, onDemo, onClose }: {
  continueName?: string;
  onContinue?: () => void;
  onNew: () => void;
  onOpen: () => void;
  onDemo: () => void;
  onClose: () => void;
}) {
  return (
    <div className="onb-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="onb start" role="dialog" aria-modal="true" aria-labelledby="start-title">
        <h2 id="start-title">Электрика по планировке</h2>
        <p className="onb-text">Загрузите план квартиры или дома — получите проект электрики: розетки, выключатели, свет, щит и листы для электрика.</p>
        <div className="start-actions">
          {onContinue && (
            <button type="button" className="start-card" onClick={onContinue}>
              <b>Продолжить</b><span>{continueName}</span>
            </button>
          )}
          <button type="button" className={`start-card${onContinue ? '' : ' primary'}`} onClick={onNew} autoFocus={!onContinue}>
            <b>Новый проект</b><span>по картинке плана, скану БТИ или чертежу DXF</span>
          </button>
          <button type="button" className="start-card" onClick={onOpen}>
            <b>Открыть</b><span>сохранённый файл проекта (.json)</span>
          </button>
          <button type="button" className="start-card" onClick={onDemo}>
            <b>Демо</b><span>готовая двушка — посмотреть, что получится</span>
          </button>
        </div>
      </div>
    </div>
  );
}
