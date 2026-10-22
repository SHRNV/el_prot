// Анкета заказчика. В Base — короткий список, в Pro — все вопросы и климат по помещениям.

import { QUESTIONS, getAt, resolveBrief, setAt, type Question, type RoomType } from '@el-prot/engine';
import type { Project, UiMode } from './project';

const CLIMATE_ROOMS: RoomType[] = ['living', 'bedroom', 'kids', 'office', 'kitchen', 'bathroom', 'wc', 'hall', 'corridor', 'balcony'];

interface Props {
  project: Project;
  mode: UiMode;
  onCommit: (p: Project) => void;
}

export function Questionnaire({ project, mode, onCommit }: Props) {
  const brief = resolveBrief(project.plan.brief);
  const questions = QUESTIONS.filter((q) => mode === 'pro' || q.level === 'base');
  const sections = [...new Set(questions.map((q) => q.section))];

  const set = (q: Question, v: unknown) => {
    const next = structuredClone(project);
    next.plan.brief = setAt(next.plan.brief ?? {}, q.path, v);
    onCommit(next);
  };
  const setRoom = (id: string, key: 'ac' | 'floorHeating' | 'breather' | 'humidifier' | 'curtains', v: boolean) => {
    const next = structuredClone(project);
    const r = next.plan.rooms.find((x) => x.id === id)!;
    r[key] = v;
    onCommit(next);
  };
  const rooms = project.plan.rooms.filter((r) => CLIMATE_ROOMS.includes(r.type));
  const cols: { key: 'ac' | 'floorHeating' | 'breather' | 'humidifier' | 'curtains'; label: string; pro?: boolean }[] = [
    { key: 'ac', label: 'Конд.' }, { key: 'floorHeating', label: 'Т. пол' },
    { key: 'breather', label: 'Бризер', pro: true }, { key: 'humidifier', label: 'Увлажн.', pro: true }, { key: 'curtains', label: 'Карниз', pro: true },
  ].filter((c) => mode === 'pro' || !c.pro) as typeof cols;

  return (
    <div className="section quiz">
      <h3>Анкета</h3>
      <p className="hint">Ответы сразу меняют расстановку и щит. Без ответа — типовая рекомендация.{mode === 'base' ? ' Больше вопросов — в режиме Pro.' : ''}</p>
      {sections.map((sec) => (
        <div key={sec} className="quiz-sec">
          <h4>{sec}</h4>
          {questions.filter((q) => q.section === sec).map((q) => {
            const v = getAt(brief, q.path);
            return (
              <div key={q.path} className="q">
                {q.type === 'bool' && (
                  <label className="check"><input type="checkbox" checked={!!v} onChange={(e) => set(q, e.target.checked)} />{q.label}</label>
                )}
                {q.type === 'number' && (
                  <label className="q-row"><span>{q.label}</span>
                    <input type="number" min={0} max={10} value={Number(v)} onChange={(e) => set(q, Math.max(0, Number(e.target.value) || 0))} />
                  </label>
                )}
                {q.type === 'choice' && (
                  <div className="q-row"><span>{q.label}</span>
                    <div className="seg">
                      {q.choices!.map((c) => <button key={c.value} className={v === c.value ? 'on' : ''} onClick={() => set(q, c.value)}>{c.label}</button>)}
                    </div>
                  </div>
                )}
                <p className="effect">{q.effect}</p>
              </div>
            );
          })}
          {sec === 'Техника' && rooms.length > 0 && (
            <>
              <h4>Климат по помещениям</h4>
              <table className="pts-table climate">
                <thead><tr><th>Помещение</th>{cols.map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead>
                <tbody>
                  {rooms.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      {cols.map((c) => <td key={c.key}><input type="checkbox" checked={!!r[c.key]} onChange={(e) => setRoom(r.id, c.key, e.target.checked)} /></td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="effect">Кондиционер — своя линия 2,5 мм² и вывод под потолком; тёплый пол — линия, терморегулятор на уровне глаз{mode === 'pro' ? '; бризер, увлажнитель и карниз — выводы у окна' : ''}.</p>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
