import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  KIND_NAMES, TYPE_NAMES, areaM2, mergeRoomsInPlan, normalizePolygon, pointInPolygon, splitRoomByLine, designProject, furnishPlan, hasDrawnFurniture, plausibleFurniture, renderProject, wallByRef, wallPoint, writeDxf,
  type FurnitureType, type RoomType, type LightKind, type Plan, type Pt,
} from '@el-prot/engine';
import { Canvas, type Selection, type Tool } from './Canvas';
import { useHistory } from './history';
import { Inspector } from './Inspector';
import { Questionnaire } from './Questionnaire';
import { exportPdf } from './pdf';
import {
  importDxf, importImage, loadUnderlay, moveUnderlay, saveUnderlay, scaleUnderlay, underlaySnapPoints, type Underlay,
} from './underlay';
import { recognizeUnderlay } from './recognize';
import { RecognitionReview, type ReviewState } from './RecognitionReview';
import { FurniturePalette } from './FurniturePalette';
import { LightPalette } from './LightPalette';
import {
  FURNITURE, demoProject, emptyProject, loadMode, nextId, loadProject, parseProject, saveMode, saveProject, scalePlan, type Project, type UiMode,
} from './project';

type Tab = 'quiz' | 'props' | 'points' | 'panel';
type Mode = 'plan' | 'sheets';

const TOOLS: { id: Tool; label: string; key: string; hint: string }[] = [
  { id: 'select', label: 'Выбор', key: 'V', hint: 'Выбрать и перетащить; пустое место — сдвиг вида' },
  { id: 'room', label: 'Помещение', key: 'R', hint: 'Протяните прямоугольник; привязка к сетке 50 мм и к стенам соседей' },
  { id: 'poly', label: 'Сложное', key: 'P', hint: 'Г-, П-образное помещение: кликайте углы по порядку (стены под прямым углом); клик по первой точке или Enter — замкнуть, Backspace — убрать точку' },
  { id: 'door', label: 'Дверь', key: 'D', hint: 'Кликните у стены внутри помещения, в которое открывается дверь' },
  { id: 'window', label: 'Окно', key: 'W', hint: 'Кликните у наружной стены' },
  { id: 'furniture', label: 'Мебель', key: 'F', hint: 'Выберите предмет и кликните у стены, к которой он стоит' },
  { id: 'light', label: 'Свет', key: 'L', hint: 'Выберите светильник и кликните в помещении; бра и ленту — у стены' },
];

export function App() {
  const h = useHistory<Project>(loadProject);
  const project = h.present;
  const [tool, setTool] = useState<Tool>('select');
  const [furnType, setFurnType] = useState<FurnitureType>('bed');
  const [lightKind, setLightKind] = useState<LightKind>('spot');
  const [lightAccent, setLightAccent] = useState(false);
  const [selection, setSelection] = useState<Selection>(null);
  const [tab, setTab] = useState<Tab>('props');
  const [mode, setMode] = useState<Mode>('plan');
  const [ui, setUiState] = useState<UiMode>(loadMode);
  const setUi = (m: UiMode) => { setUiState(m); saveMode(m); };
  const [layers, setLayers] = useState({ light: true, power: true, labels: false, routes: false });
  const [highlight, setHighlight] = useState<string>();
  const [pdfProgress, setPdfProgress] = useState<string | null>(null);
  const [underlay, setUnderlayState] = useState<Underlay | null>(loadUnderlay);
  const underlayRef = useRef<HTMLInputElement>(null);
  const setUnderlay = useCallback((u: Underlay | null, persist = true) => {
    setUnderlayState(u);
    if (persist && !saveUnderlay(u)) alert('Подложка слишком большая для хранилища браузера: после перезагрузки страницы её придётся загрузить снова.');
  }, []);
  const snapPoints = useMemo(() => underlaySnapPoints(underlay), [underlay]);
  const [recog, setRecog] = useState<{ status: string; abort: AbortController } | null>(null);
  /** Проверка распознанного плана: пока открыта, мебель не придумываем. */
  const [review, setReview] = useState<ReviewState | null>(null);
  /** Помещение, которое режем инструментом «Разделить». */
  const [splitTarget, setSplitTarget] = useState<string | null>(null);
  /** Счётчик «вписать план в окно». */
  const [fitKey, setFitKey] = useState(0);

  const onSplitLine = (a: Pt, b: Pt) => {
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const id = splitTarget ?? project.plan.rooms.find((r) => pointInPolygon(mid, normalizePolygon(r.polygon)))?.id;
    setTool('select');
    setSplitTarget(null);
    if (!id) { alert('Линия должна пересекать помещение.'); return; }
    const res = splitRoomByLine(project.plan, id, a, b);
    if (!res.plan) { alert(res.error); return; }
    h.commit({ ...project, plan: res.plan });
    const added = res.plan.rooms.find((r) => !project.plan.rooms.some((x) => x.id === r.id));
    setSelection(added ? { kind: 'room', id: added.id } : null);
  };
  /** Отброшенный кусок — к соседнему помещению. */
  const onAttach = (fragmentId: string, roomId: string) => {
    const frag = review?.fragments.find((f) => f.id === fragmentId);
    if (!frag || !review) return;
    const res = mergeRoomsInPlan({ ...project.plan, rooms: [...project.plan.rooms, frag] }, roomId, fragmentId);
    if (!res.plan) { alert(res.error); return; }
    h.commit({ ...project, plan: res.plan });
    setReview({ ...review, fragments: review.fragments.filter((f) => f.id !== fragmentId) });
    setSelection({ kind: 'room', id: roomId });
  };
  const onMerge = (keep: string, drop: string) => {
    const res = mergeRoomsInPlan(project.plan, keep, drop);
    if (!res.plan) { alert(res.error); return; }
    h.commit({ ...project, plan: res.plan });
    setSelection({ kind: 'room', id: keep });
  };

  const editRoom = (id: string, f: (r: Project['plan']['rooms'][number]) => void) => {
    const next = structuredClone(project);
    const r = next.plan.rooms.find((x) => x.id === id);
    if (!r) return;
    f(r);
    h.commit(next);
  };
  /** Подписанная на плане площадь помещения → масштаб всего плана и подложки. */
  const fixArea = (id: string, m2: number) => {
    const r = project.plan.rooms.find((x) => x.id === id);
    const cur = r && areaM2(r.polygon);
    if (!cur) return;
    const k = Math.sqrt(m2 / cur);
    if (Math.abs(k - 1) < 0.002) return;
    h.commit({ ...project, plan: scalePlan(project.plan, k) });
    if (underlay) setUnderlay(scaleUnderlay(underlay, { x: 0, y: 0 }, k));
  };
  /**
   * Подтверждение: мебель с чертежа — только правдоподобная для подтверждённых типов помещений;
   * недостающую основную мебель (кровать, гарнитур, сантехнику, стиральную машину) ставим сами.
   */
  const confirmReview = () => {
    if (!review) return;
    const next = structuredClone(project);
    const kept = plausibleFurniture(next.plan.rooms, next.plan.furniture.filter((f) => f.type !== 'panel'));
    next.plan.furniture = furnishPlan({ ...next.plan, furniture: kept }, { keepExisting: true });
    h.commit(next);
    setReview(null);
    setSelection(null);
  };

  /** Черновая расстановка мебели (all — заново во всех помещениях). */
  const autoFurnish = (all: boolean) => {
    if (all && project.plan.furniture.some((f) => f.type !== 'panel') && !confirm('Убрать всю мебель и расставить заново?')) return;
    const next = structuredClone(project);
    next.plan.furniture = furnishPlan(next.plan, { keepExisting: !all });
    h.commit(next);
  };

  const onRecognize = async () => {
    if (!underlay || underlay.kind !== 'image' || recog) return;
    const p = project.plan;
    if (p.rooms.length && !confirm('Заменить помещения, двери, окна и мебель распознанными с картинки? Отменить можно кнопкой «Назад».')) return;
    const abort = new AbortController();
    setRecog({ status: 'Открываю картинку…', abort });
    try {
      const out = await recognizeUnderlay(underlay, (status) => setRecog({ status, abort }), abort.signal);
      const { result: r } = out;
      const next = structuredClone(project);
      next.plan.rooms = r.rooms;
      next.plan.doors = r.doors;
      next.plan.windows = r.windows;
      delete next.plan.panelAt;
      next.plan.lights = [];
      // Мебель — только с чертежа; свою расставим после того, как пользователь проверит помещения.
      next.plan.furniture = out.furniture;
      h.commit(next);
      setUnderlay(out.underlay);
      setSelection(null);
      const scale = { manual: 'по вашей калибровке', areas: 'по подписанным площадям', dimensions: 'по размерным линиям', doors: 'приблизительно, по ширине дверей', default: 'не определён' }[r.scaleSource];
      const notes = [
        `Найдено за ${out.seconds.toFixed(0)} с: помещений ${r.rooms.length}, дверей ${r.doors.length}, окон ${r.windows.length}, предметов мебели ${out.furniture.length}.`,
        `Агенты: площади ${out.agentSeconds.areas.toFixed(0)} с, мебель ${out.agentSeconds.furniture.toFixed(0)} с, вход ${out.agentSeconds.openings.toFixed(0)} с, стены и помещения ${out.agentSeconds.geometry.toFixed(1)} с — параллельно.`,
        out.skewDeg ? `Скан был повёрнут на ${out.skewDeg.toFixed(1)}° — выровнял план и подложку.` : '',
        out.vlmSkipped ? `Подписи и мебель не прочитаны — ${out.vlmSkipped}. Названия и типы помещений задайте здесь.` : '',
        // Угаданные типы проверяются в самой таблице — список старых названий только путает.
        ...r.warnings.filter((w) => !w.startsWith('Тип угадан')),
        r.guessed?.length ? 'Названий на плане нет — типы определены по мебели и планировке: проверьте.' : '',
        'После подтверждения проверьте направления открывания дверей и высоты окон.',
      ].filter(Boolean);
      setFitKey((k) => k + 1);
      setReview({ fragments: r.fragments ?? [], drawn: hasDrawnFurniture(out.furniture), scale: `${scale} (${r.mmPerPx.toFixed(1)} мм на пиксель)`, notes });
    } catch (e) {
      if (!abort.signal.aborted) alert(`Не удалось распознать план: ${e instanceof Error ? e.message : e}`);
    } finally {
      setRecog(null);
    }
  };

  const onUnderlayFile = async (file: File) => {
    try {
      if (/\.dxf$/i.test(file.name)) {
        const imp = importDxf(file.name, await file.text());
        setUnderlay(imp.underlay);
        const msg = imp.drawing.unitsGuessed ? '\n\nЕдиницы чертежа не указаны — проверьте масштаб калибровкой.' : '';
        if (imp.rooms.length > 0 && confirm(`В чертеже найдено помещений: ${imp.rooms.length}. Добавить их на план? Типы и названия потом поправите в свойствах.${msg}`)) {
          const next = structuredClone(project);
          for (const poly of imp.rooms) {
            const id = nextId('R', next.plan.rooms.map((r) => r.id));
            next.plan.rooms.push({ id, name: `Помещение ${next.plan.rooms.length + 1}`, type: 'living', polygon: poly });
          }
          h.commit(next);
        } else if (msg) alert(msg.trim());
      } else {
        const all = project.plan.rooms.flatMap((r) => r.polygon);
        const w = all.length ? Math.max(...all.map((p) => p.x)) - Math.min(...all.map((p) => p.x)) + 2000 : 12000;
        setUnderlay(await importImage(file.name, file, w));
        alert('Картинка загружена. Нажмите «Распознать план» — помещения, двери и окна найдутся автоматически (подписи читает локальная модель в LM Studio). Или обведите план вручную, задав масштаб по 2 точкам.');
      }
    } catch (e) {
      alert(`Не удалось загрузить подложку: ${e instanceof Error ? e.message : e}`);
    }
  };

  const onCalibrate = (a: Pt, b: Pt) => {
    if (!underlay) return;
    const now = Math.hypot(b.x - a.x, b.y - a.y);
    const v = prompt(`Сейчас между точками ${Math.round(now)} мм. Какое расстояние на самом деле, мм?`);
    const real = Number(v?.replace(',', '.'));
    if (!real || real <= 0 || now <= 0) return;
    setUnderlay(scaleUnderlay(underlay, a, real / now));
    setTool('select');
  };
  const fileRef = useRef<HTMLInputElement>(null);

  // Автосохранение.
  useEffect(() => {
    const t = setTimeout(() => saveProject(project), 400);
    return () => clearTimeout(t);
  }, [project]);

  const derived = useMemo(() => {
    try {
      const plan = withPanel(project.plan);
      const r = designProject(plan, project.supply, project.settings);
      return { plan, placement: r.placement, panel: r.panel, routing: r.routing, error: null as string | null };
    } catch (e) {
      return { plan: project.plan, placement: null, panel: null, routing: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [project]);

  const sheetsHtml = useMemo(() => {
    if (mode !== 'sheets' || !derived.placement || !derived.panel) return '';
    try {
      return renderProject(derived.plan, derived.placement, derived.panel, { ...project.meta, object: project.meta.object || project.plan.name }, derived.routing ?? undefined);
    } catch (e) {
      return `<p style="font:14px sans-serif;padding:20px">Не удалось построить листы: ${String(e)}</p>`;
    }
  }, [mode, derived, project.meta, project.plan.name]);

  const commitPlan = useCallback((plan: Plan) => h.commit({ ...project, plan }), [h, project]);
  const livePlan = useCallback((plan: Plan) => h.live({ ...project, plan }), [h, project]);

  const deleteSelection = useCallback(() => {
    if (!selection) return;
    const next = structuredClone(project);
    const p = next.plan;
    if (selection.kind === 'room') {
      p.rooms = p.rooms.filter((r) => r.id !== selection.id);
      p.furniture = p.furniture.filter((f) => f.room !== selection.id);
      p.lights = (p.lights ?? []).filter((l) => l.room !== selection.id);
    }
    if (selection.kind === 'door') p.doors = p.doors.filter((d) => d.id !== selection.id);
    if (selection.kind === 'window') p.windows = p.windows.filter((d) => d.id !== selection.id);
    if (selection.kind === 'furniture') p.furniture = p.furniture.filter((d) => d.id !== selection.id);
    if (selection.kind === 'light') p.lights = (p.lights ?? []).filter((d) => d.id !== selection.id);
    h.commit(next);
    setSelection(null);
  }, [selection, project, h]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, select, textarea')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) h.redo(); else h.undo();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') { deleteSelection(); return; }
      if (e.key === 'Escape') { setTool('select'); setSplitTarget(null); setSelection(null); return; }
      const t = TOOLS.find((x) => x.key.toLowerCase() === e.key.toLowerCase());
      if (t && !mod) setTool(t.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [h, deleteSelection]);

  const download = (name: string, text: string, type: string) => {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const onImport = async (file: File) => {
    try {
      h.commit(parseProject(await file.text()));
      setSelection(null);
    } catch (e) {
      alert(`Не удалось открыть файл: ${e instanceof Error ? e.message : e}`);
    }
  };

  const pts = derived.placement?.points ?? [];
  const warnings = [
    ...(derived.placement?.warnings.filter((w) => w.level !== 'info') ?? []).map((w) => ({ room: w.room, text: w.text })),
    ...(derived.panel?.notes.filter((n) => n.level !== 'info') ?? []).map((n) => ({ room: 'Щит', text: n.text })),
    ...(derived.panel?.circuits.flatMap((c) => c.notes.filter((n) => n.level !== 'info').map((n) => ({ room: c.id, text: n.text }))) ?? []),
  ];

  return (
    <div className="app">
      <header className="top">
        <div className="brand">el_prot <span>электрика по планировке</span></div>
        <div className="seg ui-mode" title="Base — главное; Pro — все вопросы анкеты и тонкие настройки расчёта">
          <button className={ui === 'base' ? 'on' : ''} onClick={() => setUi('base')}>Base</button>
          <button className={ui === 'pro' ? 'on pro' : ''} onClick={() => setUi('pro')}>Pro</button>
        </div>
        <div className="mode seg">
          <button className={mode === 'plan' ? 'on' : ''} onClick={() => setMode('plan')}>План</button>
          <button className={mode === 'sheets' ? 'on' : ''} onClick={() => setMode('sheets')} disabled={!derived.panel}>Листы проекта</button>
        </div>
        <div className="actions">
          <button onClick={h.undo} disabled={!h.canUndo} title="Отменить (⌘Z)">↶</button>
          <button onClick={h.redo} disabled={!h.canRedo} title="Повторить (⇧⌘Z)">↷</button>
          <button onClick={() => { if (confirm('Начать новый объект? Текущий останется в истории (⌘Z).')) { h.commit(emptyProject()); setSelection(null); setTab('quiz'); } }}>Новый</button>
          <button onClick={() => { h.commit(demoProject()); setSelection(null); }}>Демо</button>
          <button onClick={() => fileRef.current?.click()}>Открыть…</button>
          <button onClick={() => underlayRef.current?.click()} title="Чертёж DXF или картинка плана (скан БТИ, фото, скриншот PDF) — обводить поверх">Подложка…</button>
          <button onClick={() => download(`${project.plan.name || 'проект'}.json`, JSON.stringify(project, null, 2), 'application/json')}>Сохранить файл</button>
          <button disabled={!derived.panel} title="Листы одним HTML-файлом" onClick={() => {
            if (!derived.placement || !derived.panel) return;
            download(`${project.plan.name || 'проект'} — листы.html`, renderProject(derived.plan, derived.placement, derived.panel, { ...project.meta, object: project.meta.object || project.plan.name }, derived.routing ?? undefined), 'text/html');
          }}>HTML</button>
          <button className="primary" disabled={!derived.panel || pdfProgress !== null} onClick={async () => {
            if (!derived.placement || !derived.panel) return;
            const html = renderProject(derived.plan, derived.placement, derived.panel, { ...project.meta, object: project.meta.object || project.plan.name }, derived.routing ?? undefined);
            setPdfProgress('0');
            try {
              await exportPdf(html, `${project.plan.name || 'проект'} — электрика.pdf`, (d, t) => setPdfProgress(`${d}/${t}`));
            } catch (e) {
              alert(`Не удалось сделать PDF: ${e instanceof Error ? e.message : e}`);
            } finally {
              setPdfProgress(null);
            }
          }}>{pdfProgress !== null ? `PDF ${pdfProgress}…` : 'Скачать PDF'}</button>
          {ui === 'pro' && <button disabled={!derived.placement} title="План, точки, трассы и коробки по слоям для AutoCAD / nanoCAD" onClick={() => {
            download(`${project.plan.name || 'проект'}.dxf`, writeDxf(derived.plan, derived.placement ?? undefined, derived.routing ?? undefined), 'application/dxf');
          }}>DXF</button>}
          <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void onImport(f); e.target.value = ''; }} />
          <input ref={underlayRef} type="file" accept=".dxf,image/png,image/jpeg,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void onUnderlayFile(f); e.target.value = ''; }} />
        </div>
      </header>

      {mode === 'sheets' ? (
        <main className="sheets">
          <p className="sheets-hint">Листы A3 по СПДС. «Скачать PDF» — векторный PDF со всеми листами; «HTML» — те же листы для печати из браузера.</p>
          <iframe title="Листы проекта" srcDoc={sheetsHtml} />
        </main>
      ) : (
        <main className={`work${tool === 'furniture' || tool === 'light' ? ' wide-tools' : ''}`}>
          <nav className="tools">
            {TOOLS.map((t) => (
              <button key={t.id} className={tool === t.id ? 'on' : ''} title={`${t.hint} (${t.key})`} onClick={() => setTool(t.id)}>
                <span className="ico">{ICONS[t.id]}</span>{t.label}<kbd>{t.key}</kbd>
              </button>
            ))}
            {tool === 'furniture' && (
              <FurniturePalette value={furnType} onChange={setFurnType} onAuto={autoFurnish} />
            )}
            {tool === 'light' && <LightPalette kind={lightKind} accent={lightAccent} onKind={setLightKind} onAccent={setLightAccent} />}
            <div className="layers">
              <label><input type="checkbox" checked={layers.light} onChange={(e) => setLayers({ ...layers, light: e.target.checked })} /> Свет</label>
              <label><input type="checkbox" checked={layers.power} onChange={(e) => setLayers({ ...layers, power: e.target.checked })} /> Розетки</label>
              <label><input type="checkbox" checked={layers.labels} onChange={(e) => setLayers({ ...layers, labels: e.target.checked })} /> Номера</label>
              <label><input type="checkbox" checked={layers.routes} onChange={(e) => setLayers({ ...layers, routes: e.target.checked })} /> Трассы</label>
            </div>
            {underlay && (
              <div className="underlay-box">
                <b>Подложка</b>
                <span className="name">{underlay.name}</span>
                <label><input type="checkbox" checked={underlay.visible} onChange={(e) => setUnderlay({ ...underlay, visible: e.target.checked })} /> показывать</label>
                <input type="range" min={0.1} max={1} step={0.05} value={underlay.opacity} onChange={(e) => setUnderlay({ ...underlay, opacity: Number(e.target.value) }, false)} onMouseUp={() => saveUnderlay(underlay)} title="Прозрачность" />
                {underlay.kind === 'image' && (recog
                  ? <div className="recog"><span className="spinner" />{recog.status}<button onClick={() => recog.abort.abort()}>Стоп</button></div>
                  : <button className="primary" onClick={() => void onRecognize()} title="Найти стены, помещения, двери и окна; подписи и размеры прочитает локальная модель Qwen3-VL в LM Studio">Распознать план</button>)}
                <button className={tool === 'calibrate' ? 'on' : ''} onClick={() => setTool('calibrate')}>Масштаб по 2 точкам</button>
                <button className={tool === 'underlay' ? 'on' : ''} onClick={() => setTool('underlay')}>Сдвинуть подложку</button>
                <button className="danger" onClick={() => { if (confirm('Убрать подложку?')) setUnderlay(null); }}>Убрать</button>
              </div>
            )}
            <p className="tool-hint">{TOOL_HINTS[tool] ?? TOOLS.find((t) => t.id === tool)?.hint}</p>
          </nav>

          <section className="stage">
            <Canvas
              plan={project.plan}
              tool={tool}
              furnitureType={furnType}
              lightKind={lightKind}
              lightAccent={lightAccent}
              points={review ? [] : pts}
              routing={derived.routing}
              layers={layers}
              selection={selection}
              highlight={highlight}
              onSelect={(s) => { setSelection(s); if (s) setTab('props'); }}
              onBegin={h.begin}
              onLive={livePlan}
              onEnd={h.end}
              onCommit={commitPlan}
              onToolDone={() => setTool('select')}
              underlay={underlay}
              snapPoints={snapPoints}
              onCalibrate={onCalibrate}
              onSplitLine={onSplitLine}
              fitKey={fitKey}
              ghosts={review?.fragments}
              onUnderlayMove={(d, done) => { if (!underlay) return; if (done) saveUnderlay(underlay); else setUnderlay(moveUnderlay(underlay, d), false); }}
            />
            <div className="status">
              {derived.error ? <span className="warn">Ошибка расчёта: {derived.error}</span> : project.plan.rooms.length === 0 ? (
                <span className="warn">Помещений нет — нарисуйте их инструментом «Помещение» или загрузите план через «Подложка…»</span>
              ) : review ? (
                <span>Проверка распознанного плана: {project.plan.rooms.length} помещ., мебели {project.plan.furniture.length}. Электрика появится после подтверждения.</span>
              ) : (
                <span>{project.plan.rooms.length} помещ. · {pts.filter((p) => p.kind !== 'blank').length} точек · {derived.panel?.circuits.length ?? 0} групп{derived.panel ? ` · щит ${derived.panel.modules.enclosure} мод. · кабель ${derived.panel.cable.reduce((s, c) => s + c.meters, 0)} м · коробок ${derived.routing?.boxes.length ?? 0}` : ''}{warnings.length ? ` · ` : ''}{warnings.length > 0 && <button className="link warn" onClick={() => setTab('points')}>замечаний: {warnings.length}</button>}</span>
              )}
              <span className="muted">Колесо — масштаб, Alt/правая кнопка — сдвиг, Del — удалить, Esc — выбор</span>
            </div>
          </section>

          <aside className="side">
            {review ? (
              <div className="side-body">
                <RecognitionReview
                  plan={project.plan}
                  review={review}
                  selectedRoom={selection?.kind === 'room' ? selection.id : undefined}
                  onSelectRoom={(id) => setSelection(id ? { kind: 'room', id } : null)}
                  onRename={(id, name) => editRoom(id, (r) => { r.name = name; })}
                  onType={(id, type: RoomType) => editRoom(id, (r) => {
                    // Название, данное по типу («Санузел 2»), меняется вместе с типом; прочитанное с плана — нет.
                    const auto = TYPE_NAMES[r.type];
                    if (auto && r.name.startsWith(auto)) r.name = (TYPE_NAMES[type] ?? r.name) + r.name.slice(auto.length);
                    r.type = type;
                  })}
                  onArea={fixArea}
                  splitting={tool === 'split' ? splitTarget : null}
                  onSplit={(id) => { setSplitTarget(id); setSelection({ kind: 'room', id }); setTool('split'); }}
                  onMerge={onMerge}
                  onAttach={onAttach}
                  selectedOpening={selection?.kind === 'door' || selection?.kind === 'window' ? selection.id : undefined}
                  onSelectOpening={(kind, id) => setSelection({ kind, id })}
                  onPlan={(p) => h.commit({ ...project, plan: p })}
                  onAddOpening={(kind) => setTool(kind)}
                  onConfirm={confirmReview}
                  onCancel={() => setReview(null)}
                />
              </div>
            ) : (<>
            <div className="tabs seg">
              <button className={tab === 'quiz' ? 'on' : ''} onClick={() => setTab('quiz')}>Анкета</button>
              <button className={tab === 'props' ? 'on' : ''} onClick={() => setTab('props')}>Свойства</button>
              <button className={tab === 'points' ? 'on' : ''} onClick={() => setTab('points')}>Точки</button>
              <button className={tab === 'panel' ? 'on' : ''} onClick={() => setTab('panel')}>Щит</button>
            </div>
            <div className="side-body">
              {tab === 'quiz' && <Questionnaire project={project} mode={ui} onCommit={h.commit} />}
              {tab === 'props' && <Inspector project={project} mode={ui} selection={selection} onCommit={h.commit} onSelect={setSelection} />}
              {tab === 'points' && (
                <div className="section">
                  {warnings.length > 0 && (
                    <>
                      <h3>Замечания</h3>
                      <ul className="warns">{warnings.map((w, i) => <li key={i}><b>{roomName(project.plan, w.room)}</b> {w.text}</li>)}</ul>
                    </>
                  )}
                  {project.plan.rooms.map((r) => {
                    const rp = pts.filter((p) => p.room === r.id && p.kind !== 'blank');
                    if (!rp.length) return null;
                    return (
                      <details key={r.id} open={selection?.kind === 'room' && selection.id === r.id}>
                        <summary>{r.name} <span className="muted">{rp.length}</span></summary>
                        <table className="pts-table">
                          <thead><tr><th>№</th><th>Точка</th><th>Стена</th><th>В</th><th>Д</th></tr></thead>
                          <tbody>
                            {rp.map((p) => (
                              <tr key={p.id} className={highlight === p.id ? 'hl' : ''} onMouseEnter={() => setHighlight(p.id)} onMouseLeave={() => setHighlight(undefined)} title={`${p.purpose}${p.source ? ` — ${p.source}` : ''}`}>
                                <td>{p.id.split('.')[1]}</td>
                                <td>{KIND_NAMES[p.kind].split(' ')[0]} <span className="muted">{p.purpose}</span></td>
                                <td>{p.ceiling ? 'потолок' : p.reveal ? `откос` : p.wallLetter}</td>
                                <td>{p.ceiling ? '—' : p.reveal ? `+${p.reveal.fromSillMm}` : p.heightMm}</td>
                                <td>{p.dMm !== undefined && !p.reveal ? `${p.dMm} ${short(p.dRef)}` : '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </details>
                    );
                  })}
                  {pts.length === 0 && <p className="hint">Нарисуйте помещения, двери и мебель — точки расставятся автоматически по практике монтажа.</p>}
                </div>
              )}
              {tab === 'panel' && derived.panel && (
                <div className="section">
                  <h3>Щит квартирный</h3>
                  <p className="hint">Ввод {derived.panel.supply.phases}ф, C{derived.panel.supply.inputBreaker.ratingA}. Расчётная мощность {derived.panel.designKW} из {derived.panel.allowedKW} кВт. Корпус {derived.panel.modules.enclosure} модулей.</p>
                  <table className="pts-table">
                    <thead><tr><th>Группа</th><th>Автомат</th><th>Кабель</th><th>Защита</th>{ui === 'pro' && <><th>L, м</th><th>ΔU, %</th><th>Петля</th></>}</tr></thead>
                    <tbody>
                      {derived.panel.circuits.map((c) => (
                        <tr key={c.id} title={`${c.name}; L=${c.cable.lengthM} м; ΔU=${c.voltageDropPct}%`}>
                          <td>{c.name}</td>
                          <td>{c.breaker.curve}{c.breaker.ratingA} {c.breaker.poles === 2 ? '1P+N' : `${c.breaker.poles}P`}</td>
                          <td>{c.cable.cores}×{c.cable.sectionMm2}</td>
                          <td>{c.rcdGroupId ? `${c.rcdGroupId} · ${c.rcd.sensitivityMa}` : '—'}{c.afdd ? ' · УЗДП' : ''}</td>
                          {ui === 'pro' && <><td>{c.cable.lengthM}</td><td>{c.voltageDropPct}</td><td className={c.loop.ok ? '' : 'warn'}>{c.loop.impedanceOhm}/{c.loop.maxOhm}</td></>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <h4>Аппараты ввода</h4>
                  <ul className="plain">{derived.panel.supply.devices.map((d) => <li key={d.name}>{d.name}</li>)}</ul>
                </div>
              )}
            </div>
            </>)}
          </aside>
        </main>
      )}
    </div>
  );
}

/** Щит из мебели «Щит» → точка щита для трасс. */
function withPanel(plan: Plan): Plan {
  const f = plan.furniture.find((x) => x.type === 'panel');
  if (!f) return plan;
  const room = plan.rooms.find((r) => r.id === f.room);
  if (!room) return plan;
  try {
    const w = wallByRef(room, f.wall);
    return { ...plan, panelAt: { room: room.id, at: wallPoint(w, f.centerMm, 0) } };
  } catch {
    return plan;
  }
}

const roomName = (plan: Plan, id: string) => plan.rooms.find((r) => r.id === id)?.name ?? id;
const short = (ref?: string) => (ref ?? '').replace('угла ', '').replace('откоса окна ', '').replace('откоса ', '');

const ICONS: Record<Tool, string> = { select: '⌖', room: '▭', poly: '⌐', door: '◜', window: '▥', furniture: '▦', light: '✺', calibrate: '↔', underlay: '✥', split: '✂' };

const TOOL_HINTS: Partial<Record<Tool, string>> = {
  calibrate: 'Кликните по двум точкам подложки, расстояние между которыми знаете (например, концы стены), и введите его в мм.',
  underlay: 'Перетащите подложку, чтобы совместить её с планом.',
  split: 'Кликните две точки поперёк помещения: по этой линии пройдёт граница, между частями — проход без двери. Esc — отмена.',
};

