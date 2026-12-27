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
import { ONLINE_DEMO, recognizeUnderlay } from './recognize';
import { RecognitionReview, type ReviewState } from './RecognitionReview';
import { Onboarding, onboardingSeen } from './Onboarding';
import { STEPS, STEP_TOOLS, StartWindow, StepPanel, Stepper, goStep, loadWizard, prevStep, saveWizard, type Step, type WizardState } from './Wizard';
import { FurniturePalette } from './FurniturePalette';
import { LightPalette } from './LightPalette';
import {
  FURNITURE, isDemoLink, leaveDemoLink, demoProject, emptyProject, furnitureLabel, loadMode, nextId, loadProject, parseProject, saveMode, saveProject, scalePlan, type Project, type UiMode,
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
  const h = useHistory<Project>(isDemoLink() ? demoProject : loadProject);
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
  const [underlay, setUnderlayState] = useState<Underlay | null>(() => (isDemoLink() ? null : loadUnderlay()));
  const underlayRef = useRef<HTMLInputElement>(null);
  const setUnderlay = useCallback((u: Underlay | null, persist = true) => {
    setUnderlayState(u);
    if (persist && !isDemoLink() && !saveUnderlay(u)) alert('Подложка слишком большая для хранилища браузера: после перезагрузки страницы её придётся загрузить снова.');
  }, []);
  const snapPoints = useMemo(() => underlaySnapPoints(underlay), [underlay]);
  const [recog, setRecog] = useState<{ status: string; abort: AbortController } | null>(null);
  /** Проверка распознанного плана: пока открыта, мебель не придумываем. */
  const [review, setReview] = useState<ReviewState | null>(null);
  /** Помещение, которое режем инструментом «Разделить». */
  const [splitTarget, setSplitTarget] = useState<string | null>(null);
  /** Знакомство-карусель: при первом заходе и по кнопке «Как это работает». */
  const [onboarding, setOnboarding] = useState(() => !isDemoLink() && !onboardingSeen());
  /** Мастер (путь клиента по шагам); null — свободный редактор. */
  const [wizard, setWizardState] = useState<WizardState | null>(() => (isDemoLink() ? { step: 'result', max: 'result' } : loadWizard()));
  const setWizard = (w: WizardState | null) => { setWizardState(w); if (!isDemoLink()) saveWizard(w); };
  const go = (step: Step) => { setWizard(goStep(wizard, step)); setTool('select'); setSelection(null); setMode('plan'); };
  /** Стартовое окно — при открытии приложения (раз за сеанс вкладки). */
  const [start, setStart] = useState(() => { if (isDemoLink()) return false; try { return !sessionStorage.getItem('el-prot:started'); } catch { return false; } });
  const closeStart = () => { setStart(false); try { sessionStorage.setItem('el-prot:started', '1'); } catch { /* недоступно */ } };
  /** Новый проект по плану — с первого шага мастера. */
  const startNew = () => {
    leaveDemoLink();
    h.commit(emptyProject());
    setUnderlay(null);
    setReview(null);
    setSelection(null);
    setWizard({ step: 'upload', max: 'upload' });
    setMode('plan');
  };
  /** Демо — сразу готовый проект. */
  const startDemo = () => {
    h.commit(demoProject());
    setUnderlay(null);
    setReview(null);
    setSelection(null);
    setWizard({ step: 'result', max: 'result' });
    setFitKey((k) => k + 1);
  };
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

  /** Мастер, шаг «Помещения» → «Мебель»: мебель с чертежа — только правдоподобная; расстановка — на шаге «Мебель». */
  const confirmRooms = () => {
    const next = structuredClone(project);
    next.plan.furniture = plausibleFurniture(next.plan.rooms, next.plan.furniture.filter((f) => f.type !== 'panel'));
    h.commit(next);
    setReview(null);
    go('furnish');
  };
  /** Мастер, шаг «Мебель»: дополнить мебель с чертежа основной (all — заново во всех помещениях). */
  const furnishAll = (all: boolean) => {
    const next = structuredClone(project);
    const kept = all ? [] : plausibleFurniture(next.plan.rooms, next.plan.furniture.filter((f) => f.type !== 'panel'));
    next.plan.furniture = furnishPlan({ ...next.plan, furniture: kept }, { keepExisting: true });
    h.commit(next);
  };

  // Шаг «Мебель»: основная мебель расставляется сама при входе на шаг (если ещё не расставляли).
  useEffect(() => {
    if (wizard?.step !== 'furnish' || !project.plan.rooms.length) return;
    if (project.plan.furniture.some((f) => f.id.startsWith('auto-') && f.type !== 'panel')) return;
    furnishAll(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wizard?.step]);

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
      if (wizard) go('rooms');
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
        if (wizard?.step === 'upload') go('scale');
      } else {
        const all = project.plan.rooms.flatMap((r) => r.polygon);
        const w = all.length ? Math.max(...all.map((p) => p.x)) - Math.min(...all.map((p) => p.x)) + 2000 : 12000;
        setUnderlay(await importImage(file.name, file, w));
        if (wizard) { go('scale'); setFitKey((k) => k + 1); }
        else alert('Картинка загружена. Нажмите «Распознать план» — помещения, двери и окна найдутся автоматически (' + (ONLINE_DEMO ? 'подписи и мебель онлайн-демо не читает' : 'подписи читает локальная модель в LM Studio') + '). Или обведите план вручную, задав масштаб по 2 точкам.');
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
    if (isDemoLink()) return;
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
      const opened = parseProject(await file.text());
      leaveDemoLink();
      h.commit(opened);
      setSelection(null);
      setReview(null);
      setFitKey((k) => k + 1);
      if (wizard) setWizard({ step: 'result', max: 'result' });
    } catch (e) {
      alert(`Не удалось открыть файл: ${e instanceof Error ? e.message : e}`);
    }
  };

  const meta = () => ({ ...project.meta, object: project.meta.object || project.plan.name });
  const saveJson = () => download(`${project.plan.name || 'проект'}.json`, JSON.stringify(project, null, 2), 'application/json');
  const saveHtml = () => {
    if (!derived.placement || !derived.panel) return;
    download(`${project.plan.name || 'проект'} — листы.html`, renderProject(derived.plan, derived.placement, derived.panel, meta(), derived.routing ?? undefined), 'text/html');
  };
  const savePdf = async () => {
    if (!derived.placement || !derived.panel) return;
    const html = renderProject(derived.plan, derived.placement, derived.panel, meta(), derived.routing ?? undefined);
    setPdfProgress('0');
    try {
      await exportPdf(html, `${project.plan.name || 'проект'} — электрика.pdf`, (d, t) => setPdfProgress(`${d}/${t}`));
    } catch (e) {
      alert(`Не удалось сделать PDF: ${e instanceof Error ? e.message : e}`);
    } finally {
      setPdfProgress(null);
    }
  };

  const reviewPanel = (inWizard: boolean) => (
    <RecognitionReview
      plan={project.plan}
      review={review ?? NO_REVIEW}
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
      onConfirm={inWizard ? confirmRooms : confirmReview}
      onCancel={inWizard ? undefined : () => setReview(null)}
      confirmLabel={inWizard ? 'Далее: мебель' : undefined}
    />
  );

  /** Панель шага мастера: пояснение, действия, «Назад» / «Далее». */
  const stepPanel = (step: Step) => {
    const back = step === 'upload' ? undefined : () => go(prevStep(step));
    const rooms = project.plan.rooms;
    switch (step) {
      case 'upload':
        return (
          <StepPanel step={step} title="Загрузите план"
            hint="Картинка плана (PNG, JPG), скан или фото плана БТИ, скриншот PDF от застройщика или чертёж DXF. Можно перетащить файл сюда."
            next={{ label: 'Далее: масштаб', onClick: () => go('scale'), disabled: underlay ? undefined : 'Сначала загрузите план' }}>
            <div className="dropzone" onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) void onUnderlayFile(f); }}>
              {underlay ? <p>Загружен: <b>{underlay.name}</b></p> : <p>Перетащите файл плана сюда</p>}
              <button type="button" className={underlay ? '' : 'primary'} onClick={() => underlayRef.current?.click()}>{underlay ? 'Заменить файл' : 'Выбрать файл'}</button>
            </div>
            <p className="muted small">Плана нет? <button type="button" className="link" onClick={() => go('rooms')}>Нарисовать помещения вручную</button></p>
          </StepPanel>
        );
      case 'scale': {
        const img = underlay?.kind === 'image' ? underlay : null;
        return (
          <StepPanel step={step} title="Масштаб" onBack={back}
            hint={underlay?.kind === 'dxf' ? 'Чертёж DXF — размеры уже в миллиметрах.' : ONLINE_DEMO ? 'Проведите линию по известному размеру: подписанной стене или ширине окна. Без этого масштаб определится приблизительно, по ширине дверей.' : 'Если на плане подписаны площади помещений, масштаб определится сам при распознавании. Иначе — проведите линию по известному размеру: подписанной стене или ширине окна.'}
            next={{ label: 'Далее: распознавание', onClick: () => go('recognize') }}>
            {img && (
              <>
                <p className={img.calibrated ? '' : 'muted'}>{img.calibrated ? `Масштаб задан: ширина картинки ${(img.widthMm / 1000).toFixed(2).replace('.', ',')} м.` : ONLINE_DEMO ? 'Масштаб пока не задан — определим приблизительно, по дверям.' : 'Масштаб пока не задан — определим по подписанным площадям.'}</p>
                <div className="step-actions">
                  <button type="button" className={tool === 'calibrate' ? 'on' : ''} onClick={() => setTool('calibrate')}>Указать по известному размеру</button>
                </div>
                {tool === 'calibrate' && <p className="hint">{TOOL_HINTS.calibrate}</p>}
              </>
            )}
          </StepPanel>
        );
      }
      case 'recognize':
        return (
          <StepPanel step={step} title="Распознавание" onBack={back}
            hint={underlay?.kind === 'image'
              ? ONLINE_DEMO
                ? 'Найдём стены, помещения, двери и окна — прямо в браузере, картинка никуда не отправляется. Подписи и мебель онлайн-демо не читает: для этого нужна модель зрения на компьютере. Чтобы размеры были точными, вернитесь на шаг «Масштаб» и укажите известный размер.'
                : 'Найдём стены, помещения, двери и окна, прочитаем подписи площадей и найдём нарисованную мебель. Модель зрения работает у вас на компьютере (LM Studio); без неё распознаются только стены.'
              : 'Помещения из чертежа DXF уже на плане (если были в чертеже). Дальше — проверить и поправить.'}
            next={{ label: 'Далее: помещения', onClick: () => go('rooms'), disabled: rooms.length ? undefined : 'Распознайте план или нарисуйте помещения вручную' }}>
            {underlay?.kind === 'image' && (recog
              ? <div className="recog"><span className="spinner" />{recog.status}<button onClick={() => recog.abort.abort()}>Стоп</button></div>
              : <div className="step-actions"><button type="button" className="primary" onClick={() => void onRecognize()}>{rooms.length ? 'Распознать заново' : 'Распознать план'}</button></div>)}
            {rooms.length > 0 && !recog && <p>Найдено помещений: {rooms.length}, дверей: {project.plan.doors.length}, окон: {project.plan.windows.length}.</p>}
            <p className="muted small">Не получается? <button type="button" className="link" onClick={() => go('rooms')}>Обвести помещения вручную</button></p>
          </StepPanel>
        );
      case 'rooms':
        return (
          <StepPanel step={step} title="Помещения, двери и окна" onBack={back}
            hint={rooms.length ? undefined : 'Помещений нет — нарисуйте их инструментами слева: «Помещение» (прямоугольник) или «Сложное» (углы кликами), затем двери и окна.'}>
            {reviewPanel(true)}
          </StepPanel>
        );
      case 'brief':
        return (
          <StepPanel step={step} title="Анкета" onBack={back}
            hint="Кто живёт, какая техника, свет, климат. Каждый ответ сразу меняет точки на плане — новые подсвечиваются."
            next={{ label: 'Далее: проект', onClick: () => go('result') }}>
            <div className="live-delta" aria-live="polite">
              <span>Сейчас: <b>{shown}</b> {plural(shown, 'точка', 'точки', 'точек')}, <b>{groupsN}</b> {plural(groupsN, 'группа', 'группы', 'групп')}, щит {derived.panel?.modules.enclosure ?? 0} мод.</span>
              {live && (live.points !== 0 || live.groups !== 0) && (
                <span className="chg">
                  {[live.points && `${live.points > 0 ? '+' : '−'}${Math.abs(live.points)} ${plural(Math.abs(live.points), 'точка', 'точки', 'точек')}`,
                    live.groups && `${live.groups > 0 ? '+' : '−'}${Math.abs(live.groups)} ${plural(Math.abs(live.groups), 'группа', 'группы', 'групп')}`].filter(Boolean).join(', ')}
                </span>
              )}
            </div>
            <Questionnaire project={project} mode={ui} onCommit={h.commit} />
          </StepPanel>
        );
      case 'furnish': {
        const main = project.plan.furniture.filter((f) => f.type !== 'panel');
        return (
          <StepPanel step={step} title="Расстановка мебели" onBack={back}
            hint="Мебель расставлена: нарисованную на плане сохранили, недостающую основную поставили сами — кровать, шкаф, ТВ, гарнитур, сантехнику, стиральную машину. От мебели зависят розетки у кровати, ТВ-зона, кухня, санузел."
            next={{ label: 'Далее: правка мебели', onClick: () => go('furniture') }}>
            <div className="step-actions">
              <button type="button" onClick={() => furnishAll(false)} title="Добавить основную мебель туда, где её не хватает (стоящая остаётся)">Дополнить недостающее</button>
              {main.length > 0 && <button type="button" onClick={() => { if (confirm('Убрать всю мебель и расставить заново?')) furnishAll(true); }}>Расставить заново</button>}
            </div>
            <FurnitureList plan={project.plan} selected={selection?.kind === 'furniture' ? selection.id : undefined}
              onSelect={(id) => setSelection({ kind: 'furniture', id })} />
          </StepPanel>
        );
      }
      case 'furniture':
        return (
          <StepPanel step={step} title="Правка мебели" onBack={back}
            hint="Тяните предмет — передвинуть, в том числе в другую комнату; за угол или ребро — изменить размер; Del — удалить. Добавить — инструмент «Мебель» слева: выберите предмет и кликните у стены."
            next={{ label: 'Далее: анкета', onClick: () => go('brief') }}>
            <FurnitureList plan={project.plan} selected={selection?.kind === 'furniture' ? selection.id : undefined}
              onSelect={(id) => setSelection({ kind: 'furniture', id })}
              onDelete={(id) => { const next = structuredClone(project); next.plan.furniture = next.plan.furniture.filter((f) => f.id !== id); h.commit(next); }} />
          </StepPanel>
        );
      case 'result': {
        return (
          <StepPanel step={step} title="Проект готов" onBack={back}
            hint="Точки на плане: розетки, выключатели, свет. Наведите на точку — подсказка; щит, группы и кабель — на листах проекта.">
            {derived.panel ? (
              <ul className="plain result-stats">
                <li><b>{shown}</b> {plural(shown, 'точка', 'точки', 'точек')} в {rooms.length} {plural(rooms.length, 'помещении', 'помещениях', 'помещениях')}</li>
                <li><b>{groupsN}</b> {plural(groupsN, 'группа', 'группы', 'групп')}, щит на <b>{derived.panel.modules.enclosure}</b> модулей</li>
                <li>кабель ≈ <b>{derived.panel.cable.reduce((s, c) => s + c.meters, 0)}</b> м, распаечных коробок {derived.routing?.boxes.length ?? 0}</li>
              </ul>
            ) : <p className="warn">Проект не собран: {derived.error ?? 'нет помещений'}.</p>}
            {warnings.length > 0 && (
              <>
                <h4>Замечания ({warnings.length})</h4>
                <ul className="warns">{warnings.map((w, i) => <li key={i}><b>{roomName(project.plan, w.room)}</b> {w.text}</li>)}</ul>
              </>
            )}
            <div className="step-actions column">
              <button type="button" className="primary" disabled={!derived.panel || pdfProgress !== null} onClick={() => void savePdf()}>{pdfProgress !== null ? `PDF ${pdfProgress}…` : 'Скачать PDF'}</button>
              <button type="button" disabled={!derived.panel} onClick={() => setMode('sheets')}>Посмотреть листы проекта</button>
              <button type="button" onClick={saveJson}>Сохранить проект файлом</button>
              <button type="button" disabled={!derived.panel} onClick={saveHtml}>Листы в HTML</button>
            </div>
            <p className="muted small">Нужно больше: свет вручную, щит, точки по помещениям — <button type="button" className="link" onClick={() => setWizard(null)}>открыть редактор</button>.</p>
          </StepPanel>
        );
      }
    }
  };

  const pts = derived.placement?.points ?? [];
  const shown = pts.filter((p) => p.kind !== 'blank').length;
  const groupsN = derived.panel?.circuits.length ?? 0;
  // Изменения в реальном времени (шаг «Анкета»): после каждой правки — какие точки появились
  // (пульсируют на плане) и на сколько поменялись точки и группы.
  const lastPts = useRef<{ keys: Set<string>; n: number; groups: number } | null>(null);
  const [live, setLive] = useState<{ ids: Set<string>; points: number; groups: number } | null>(null);
  useEffect(() => {
    if (wizard?.step !== 'brief') { lastPts.current = null; setLive(null); return; }
    const list = (derived.placement?.points ?? []).filter((p) => p.kind !== 'blank');
    const key = (p: (typeof list)[number]) => `${p.room}|${p.kind}|${p.wall ?? ''}|${p.posMm ?? ''}|${p.heightMm ?? ''}|${p.ceiling ? `${Math.round(p.ceiling.x)},${Math.round(p.ceiling.y)}` : ''}`;
    const keys = new Set(list.map(key));
    const groups = derived.panel?.circuits.length ?? 0;
    const prev = lastPts.current;
    lastPts.current = { keys, n: list.length, groups };
    if (!prev) return;
    const added = list.filter((p) => !prev.keys.has(key(p))).map((p) => p.id);
    const removed = [...prev.keys].filter((k) => !keys.has(k)).length;
    if (!added.length && !removed && groups === prev.groups) return;
    setLive({ ids: new Set(added), points: list.length - prev.n, groups: groups - prev.groups });
    const t = setTimeout(() => setLive((l) => l && { ...l, ids: new Set() }), 2800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derived, wizard?.step]);
  const warnings = [
    ...(derived.placement?.warnings.filter((w) => w.level !== 'info') ?? []).map((w) => ({ room: w.room, text: w.text })),
    ...(derived.panel?.notes.filter((n) => n.level !== 'info') ?? []).map((n) => ({ room: 'Щит', text: n.text })),
    ...(derived.panel?.circuits.flatMap((c) => c.notes.filter((n) => n.level !== 'info').map((n) => ({ room: c.id, text: n.text }))) ?? []),
  ];

  return (
    <div className="app">
      {onboarding && (
        <Onboarding
          onClose={() => setOnboarding(false)}
          onUpload={() => { closeStart(); startNew(); underlayRef.current?.click(); }}
          onDemo={() => { closeStart(); startDemo(); }}
        />
      )}
      {start && !onboarding && (
        <StartWindow
          continueName={project.plan.rooms.length || wizard ? `${project.plan.name || 'Проект'}${wizard ? ` — шаг «${STEPS.find((s) => s.id === wizard.step)!.label}»` : ''}` : undefined}
          onContinue={project.plan.rooms.length || wizard ? closeStart : undefined}
          onNew={() => { closeStart(); startNew(); }}
          onOpen={() => { closeStart(); if (!wizard) setWizard({ step: 'result', max: 'result' }); fileRef.current?.click(); }}
          onDemo={() => { closeStart(); startDemo(); }}
          onClose={closeStart}
        />
      )}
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
          <button className="help" onClick={() => setOnboarding(true)} title="Как пользоваться: от картинки плана до готового проекта">Как это работает</button>
          <button onClick={h.undo} disabled={!h.canUndo} title="Отменить (⌘Z)">↶</button>
          <button onClick={h.redo} disabled={!h.canRedo} title="Повторить (⇧⌘Z)">↷</button>
          <button onClick={() => setStart(true)} title="Новый проект, открыть файл или демо">Начало</button>
          {!wizard && <>
            <button onClick={() => setWizard(goStep(null, project.plan.rooms.length ? 'result' : 'upload'))} title="Путь по шагам: план → помещения → анкета → мебель → проект">Пошагово</button>
            <button onClick={() => fileRef.current?.click()}>Открыть…</button>
            <button onClick={() => underlayRef.current?.click()} title="Чертёж DXF или картинка плана (скан БТИ, фото, скриншот PDF) — обводить поверх">Подложка…</button>
            <button onClick={saveJson}>Сохранить файл</button>
            <button disabled={!derived.panel} title="Листы одним HTML-файлом" onClick={saveHtml}>HTML</button>
            <button className="primary" disabled={!derived.panel || pdfProgress !== null} onClick={() => void savePdf()}>{pdfProgress !== null ? `PDF ${pdfProgress}…` : 'Скачать PDF'}</button>
          </>}
          {!wizard && ui === 'pro' && <button disabled={!derived.placement} title="План, точки, трассы и коробки по слоям для AutoCAD / nanoCAD" onClick={() => {
            download(`${project.plan.name || 'проект'}.dxf`, writeDxf(derived.plan, derived.placement ?? undefined, derived.routing ?? undefined), 'application/dxf');
          }}>DXF</button>}
          <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void onImport(f); e.target.value = ''; }} />
          <input ref={underlayRef} type="file" accept=".dxf,image/png,image/jpeg,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void onUnderlayFile(f); e.target.value = ''; }} />
        </div>
      </header>

      {wizard && <Stepper w={wizard} onGo={go} onExit={() => setWizard(null)} />}

      {mode === 'sheets' ? (
        <main className="sheets">
          <p className="sheets-hint">Листы A3 по СПДС. «Скачать PDF» — векторный PDF со всеми листами; «HTML» — те же листы для печати из браузера.</p>
          <iframe title="Листы проекта" srcDoc={sheetsHtml} />
        </main>
      ) : (
        <main className={`work${tool === 'furniture' || tool === 'light' ? ' wide-tools' : ''}${!wizard && ui === 'pro' && tab === 'panel' ? ' wide-side' : ''}${wizard && !STEP_TOOLS[wizard.step].length ? ' no-tools' : ''}`}>
          {(!wizard || STEP_TOOLS[wizard.step].length > 0) && (
          <nav className="tools">
            {TOOLS.filter((t) => !wizard || STEP_TOOLS[wizard.step].includes(t.id)).map((t) => (
              <button key={t.id} className={tool === t.id ? 'on' : ''} title={`${t.hint} (${t.key})`} onClick={() => setTool(t.id)}>
                <span className="ico">{ICONS[t.id]}</span>{t.label}<kbd>{t.key}</kbd>
              </button>
            ))}
            {tool === 'furniture' && (
              <FurniturePalette value={furnType} onChange={setFurnType} onAuto={wizard ? undefined : autoFurnish} />
            )}
            {tool === 'light' && <LightPalette kind={lightKind} accent={lightAccent} onKind={setLightKind} onAccent={setLightAccent} />}
            {(!wizard || wizard.step === 'result') && <div className="layers">
              <label><input type="checkbox" checked={layers.light} onChange={(e) => setLayers({ ...layers, light: e.target.checked })} /> Свет</label>
              <label><input type="checkbox" checked={layers.power} onChange={(e) => setLayers({ ...layers, power: e.target.checked })} /> Розетки</label>
              <label><input type="checkbox" checked={layers.labels} onChange={(e) => setLayers({ ...layers, labels: e.target.checked })} /> Номера</label>
              <label><input type="checkbox" checked={layers.routes} onChange={(e) => setLayers({ ...layers, routes: e.target.checked })} /> Трассы</label>
            </div>}
            {underlay && !wizard && (
              <div className="underlay-box">
                <b>Подложка</b>
                <span className="name">{underlay.name}</span>
                <label><input type="checkbox" checked={underlay.visible} onChange={(e) => setUnderlay({ ...underlay, visible: e.target.checked })} /> показывать</label>
                <input type="range" min={0.1} max={1} step={0.05} value={underlay.opacity} onChange={(e) => setUnderlay({ ...underlay, opacity: Number(e.target.value) }, false)} onMouseUp={() => saveUnderlay(underlay)} title="Прозрачность" />
                {underlay.kind === 'image' && (recog
                  ? <div className="recog"><span className="spinner" />{recog.status}<button onClick={() => recog.abort.abort()}>Стоп</button></div>
                  : <button className="primary" onClick={() => void onRecognize()} title={ONLINE_DEMO ? 'Найти стены, помещения, двери и окна' : 'Найти стены, помещения, двери и окна; подписи и размеры прочитает локальная модель Qwen3-VL в LM Studio'}>Распознать план</button>)}
                <button className={tool === 'calibrate' ? 'on' : ''} onClick={() => setTool('calibrate')}>Масштаб по 2 точкам</button>
                <button className={tool === 'underlay' ? 'on' : ''} onClick={() => setTool('underlay')}>Сдвинуть подложку</button>
                <button className="danger" onClick={() => { if (confirm('Убрать подложку?')) setUnderlay(null); }}>Убрать</button>
              </div>
            )}
            <p className="tool-hint">{TOOL_HINTS[tool] ?? TOOLS.find((t) => t.id === tool)?.hint}</p>
          </nav>
          )}

          <section className="stage">
            <Canvas
              plan={project.plan}
              tool={tool}
              furnitureType={furnType}
              lightKind={lightKind}
              lightAccent={lightAccent}
              points={review || (wizard && wizard.step !== 'result' && wizard.step !== 'brief') ? [] : pts}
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
              flash={live?.ids}
              onUnderlayMove={(d, done) => { if (!underlay) return; if (done) saveUnderlay(underlay); else setUnderlay(moveUnderlay(underlay, d), false); }}
            />
            <div className="status">
              {derived.error ? <span className="warn">Ошибка расчёта: {derived.error}</span> : project.plan.rooms.length === 0 ? (
                <span className={wizard ? 'muted' : 'warn'}>{wizard ? 'Помещения появятся после распознавания' : 'Помещений нет — нарисуйте их инструментом «Помещение» или загрузите план через «Подложка…»'}</span>
              ) : review ? (
                <span>Проверка распознанного плана: {project.plan.rooms.length} помещ., мебели {project.plan.furniture.length}. Электрика появится после подтверждения.</span>
              ) : (
                <span>{project.plan.rooms.length} помещ. · {shown} {plural(shown, 'точка', 'точки', 'точек')} · {groupsN} {plural(groupsN, 'группа', 'группы', 'групп')}{derived.panel ? ` · щит ${derived.panel.modules.enclosure} мод. · кабель ${derived.panel.cable.reduce((s, c) => s + c.meters, 0)} м · коробок ${derived.routing?.boxes.length ?? 0}` : ''}{warnings.length ? ` · ` : ''}{warnings.length > 0 && <button className="link warn" onClick={() => setTab('points')}>замечаний: {warnings.length}</button>}</span>
              )}
              <span className="muted">Колесо — масштаб, Alt/правая кнопка — сдвиг, Del — удалить, Esc — выбор</span>
            </div>
          </section>

          <aside className="side">
            {wizard ? (
              <div className="side-body">{stepPanel(wizard.step)}</div>
            ) : review ? (
              <div className="side-body">
                {reviewPanel(false)}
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

/** 1 точка, 2 точки, 5 точек. */
function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

/** Проверка помещений без распознавания (план нарисован вручную или открыт файлом). */
const NO_REVIEW: ReviewState = { drawn: false, scale: 'как на плане', notes: [], fragments: [] };

/** Мебель по помещениям: выделить на плане, удалить. */
function FurnitureList({ plan, selected, onSelect, onDelete }: {
  plan: Plan; selected?: string; onSelect: (id: string) => void; onDelete?: (id: string) => void;
}) {
  return (
    <div className="furn-list">
      {plan.rooms.map((r) => {
        const list = plan.furniture.filter((f) => f.room === r.id && f.type !== 'panel');
        return (
          <div key={r.id}>
            <h4>{r.name} <span className="muted">{list.length || '—'}</span></h4>
            <ul className="plain">
              {list.map((f) => (
                <li key={f.id} className={selected === f.id ? 'sel' : ''} onMouseEnter={() => onSelect(f.id)}>
                  {furnitureLabel(f.type)} <span className="muted">{Math.round(f.widthMm)}×{Math.round(f.depthMm)}</span>
                  {onDelete && <button type="button" className="link danger" title="Удалить" onClick={() => onDelete(f.id)}>✕</button>}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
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

