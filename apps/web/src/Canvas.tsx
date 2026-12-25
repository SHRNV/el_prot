// Холст планировки. Координаты — мм плана, ось Y вниз (как в движке).

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ceilingLightPlan, furnitureCenter, furnitureCorners, spotLightPlan, normalizePolygon, offsetPolygon, planSymbol, projectToWall, roomOpenings, roomWalls, wallByRef, wallPoint,
  pointInPolygon, removeRoomVertex, wallOfPoint, type Door, type ElectricPoint, type FurnitureType, type LightKind, type Plan, type Pt, type Room, type Routing,
} from '@el-prot/engine';
import { FURNITURE, defaultKitchenItems, furnitureLabel, nextId } from './project';
import type { Underlay } from './underlay';

export type Tool = 'select' | 'room' | 'poly' | 'door' | 'window' | 'furniture' | 'light' | 'calibrate' | 'underlay' | 'split';
export type Selection =
  | { kind: 'room'; id: string }
  | { kind: 'door'; id: string }
  | { kind: 'window'; id: string }
  | { kind: 'furniture'; id: string }
  | { kind: 'light'; id: string }
  | null;

interface Props {
  plan: Plan;
  tool: Tool;
  furnitureType: FurnitureType;
  /** Инструмент «Свет»: вид светильника и группа. */
  lightKind: LightKind;
  lightAccent: boolean;
  points: ElectricPoint[];
  routing?: Routing | null;
  layers: { light: boolean; power: boolean; labels: boolean; routes: boolean };
  selection: Selection;
  highlight?: string;
  onSelect: (s: Selection) => void;
  onBegin: () => void;
  onLive: (p: Plan) => void;
  onEnd: () => void;
  onCommit: (p: Plan) => void;
  onToolDone: () => void;
  underlay?: Underlay | null;
  /** Концы линий подложки для привязки. */
  snapPoints?: Pt[];
  onCalibrate?: (a: Pt, b: Pt) => void;
  /** Инструмент «Разделить»: линия разреза двумя кликами. */
  onSplitLine?: (a: Pt, b: Pt) => void;
  /** Сменился — вписать план в окно (после распознавания, открытия файла). */
  fitKey?: number;
  /** Точки, появившиеся после последней правки (ответ анкеты) — пульсирующее кольцо. */
  flash?: Set<string>;
  /** Отброшенные при распознавании куски — пунктиром, не часть плана. */
  ghosts?: { id: string; name: string; polygon: Pt[] }[];
  onUnderlayMove?: (d: Pt, done: boolean) => void;
}

interface View { x: number; y: number; w: number }

const GRID = 50;
const WALL = 100; // толщина перегородки по умолчанию

type Drag =
  | { t: 'pan'; sx: number; sy: number; view: View }
  | { t: 'draw'; a: Pt; b: Pt }
  | { t: 'room'; id: string; start: Pt; orig: Plan }
  | { t: 'vertex'; id: string; idx: number; orig: Plan }
  | { t: 'opening'; kind: 'door' | 'window'; id: string; orig: Plan }
  | { t: 'furn'; id: string; orig: Plan }
  /** Растягивание мебели: hu — край вдоль стены (−1 левый, +1 правый), hv — от стены (−1 задний, +1 передний). */
  | { t: 'furn-size'; id: string; hu: -1 | 0 | 1; hv: -1 | 0 | 1; orig: Plan }
  | { t: 'light'; id: string; orig: Plan }
  | { t: 'underlay'; last: Pt };

const isLight = (p: ElectricPoint) => p.kind === 'ceiling-light' || p.kind === 'lamp-outlet' || /switch/.test(p.kind) || (p.kind === 'cable-outlet' && p.group === 'light');

export function Canvas(props: Props) {
  const { plan } = props;
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [view, setView] = useState<View>(() => fitView(plan, 800, 600));
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hover, setHover] = useState<Pt | null>(null);
  const [draft, setDraft] = useState<Pt[]>([]);
  const [calib, setCalib] = useState<Pt | null>(null);
  const fitted = useRef(false);
  /** Последнее нажатие на вершину — для двойного клика (удалить вершину). */
  const lastVertex = useRef<{ id: string; idx: number; t: number } | null>(null);

  // Черновик многоугольника сбрасывается при смене инструмента.
  useEffect(() => { if (props.tool !== 'poly') setDraft([]); if (props.tool !== 'calibrate' && props.tool !== 'split') setCalib(null); }, [props.tool]);
  useEffect(() => {
    const u = props.underlay;
    const corners = u && u.kind === 'image' ? [{ x: u.x, y: u.y }, { x: u.x + u.widthMm, y: u.y + u.heightMm }] : [];
    if (props.fitKey) setView(fitView(plan, size.w, size.h, corners));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.fitKey]);

  useEffect(() => {
    const el = svgRef.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ w: Math.max(200, r.width), h: Math.max(200, r.height) });
      if (!fitted.current && r.width > 0) {
        setView(fitView(plan, r.width, r.height));
        fitted.current = true;
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
    // Подгоняем вид только при первом показе.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const k = view.w / size.w; // мм на пиксель
  const vh = view.w * (size.h / size.w);

  const toModel = (e: { clientX: number; clientY: number }): Pt => {
    const svg = svgRef.current!;
    // Матрица самого SVG: верна и когда пропорции окна и вида разошлись (план вписан с полями).
    const ctm = svg.getScreenCTM();
    if (ctm) {
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
      return { x: p.x, y: p.y };
    }
    const r = svg.getBoundingClientRect();
    return { x: view.x + ((e.clientX - r.left) / r.width) * view.w, y: view.y + ((e.clientY - r.top) / r.height) * vh };
  };

  const snapPt = (p: Pt, exclude?: string): Pt => {
    // Сначала — концы линий подложки (обводка чертежа).
    const tolU = 10 * k;
    let bestU: Pt | undefined;
    let bd = tolU;
    for (const q of props.snapPoints ?? []) {
      const d = Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
      if (d < bd) { bd = d; bestU = q; }
    }
    if (bestU) return { x: Math.round(bestU.x), y: Math.round(bestU.y) };
    const xs: number[] = [];
    const ys: number[] = [];
    for (const r of plan.rooms) {
      if (r.id === exclude) continue;
      for (const v of r.polygon) {
        xs.push(v.x, v.x - WALL, v.x + WALL);
        ys.push(v.y, v.y - WALL, v.y + WALL);
      }
    }
    const tol = 12 * k;
    const sx = xs.find((x) => Math.abs(x - p.x) < tol);
    const sy = ys.find((y) => Math.abs(y - p.y) < tol);
    return { x: sx ?? Math.round(p.x / GRID) * GRID, y: sy ?? Math.round(p.y / GRID) * GRID };
  };

  // ------------------------------------------------------------ мышь

  const onWheel = (e: React.WheelEvent) => {
    const m = toModel(e);
    const f = Math.exp(e.deltaY * 0.0015);
    const w = Math.min(Math.max(view.w * f, 1500), 80000);
    const s = w / view.w;
    setView({ x: m.x - (m.x - view.x) * s, y: m.y - (m.y - view.y) * s, w });
  };

  const onDown = (e: React.PointerEvent) => {
    // Захват — на холсте: элемент под курсором может исчезнуть (автосветильник становится ручным).
    svgRef.current?.setPointerCapture?.(e.pointerId);
    const m = toModel(e);
    if (e.button === 1 || e.button === 2 || e.altKey) {
      setDrag({ t: 'pan', sx: e.clientX, sy: e.clientY, view });
      return;
    }
    const target = (e.target as Element).closest('[data-hit]') as HTMLElement | null;
    const hit = target?.dataset.hit;
    const hitId = target?.dataset.id;

    switch (props.tool) {
      case 'calibrate': {
        const p = snapPt(m);
        if (!calib) { setCalib(p); return; }
        props.onCalibrate?.(calib, p);
        setCalib(null);
        return;
      }
      case 'split': {
        if (!calib) { setCalib(m); return; }
        props.onSplitLine?.(calib, m);
        setCalib(null);
        return;
      }
      case 'underlay':
        setDrag({ t: 'underlay', last: m });
        return;
      case 'room':
        setDrag({ t: 'draw', a: snapPt(m), b: snapPt(m) });
        return;
      case 'poly': {
        const p = orthoNext(draft, snapPt(m));
        const first = draft[0];
        if (first && draft.length >= 3 && Math.hypot(p.x - first.x, p.y - first.y) < 15 * k) {
          finishPoly(draft);
          return;
        }
        setDraft([...draft, p]);
        return;
      }
      case 'door':
      case 'window': {
        const w = nearestWall(plan, m, 600);
        if (!w) return;
        const at = wallPoint(w.wall, w.pos, -WALL / 2);
        const next = structuredClone(plan);
        if (props.tool === 'door') {
          const id = nextId('D', plan.doors.map((d) => d.id));
          next.doors.push({ id, at: round(at), widthMm: 800, swingInto: w.room.id, hinge: 'left' });
          props.onCommit(next);
          props.onSelect({ kind: 'door', id });
        } else {
          const id = nextId('W', plan.windows.map((d) => d.id));
          next.windows.push({ id, at: round(at), widthMm: 1500, sillMm: 850, topMm: 2300 });
          props.onCommit(next);
          props.onSelect({ kind: 'window', id });
        }
        props.onToolDone();
        return;
      }
      case 'furniture': {
        const w = nearestWall(plan, m, 1500);
        if (!w) return;
        const def = FURNITURE.find((f) => f.type === props.furnitureType)!;
        const id = nextId(props.furnitureType.slice(0, 3), plan.furniture.map((f) => f.id));
        const width = Math.min(def.w, w.wall.lengthMm - 100);
        const center = clamp(Math.round(w.pos / 10) * 10, width / 2, w.wall.lengthMm - width / 2);
        const next = structuredClone(plan);
        next.furniture.push({
          id, type: props.furnitureType, room: w.room.id, wall: w.wall.letter, centerMm: center, widthMm: width, depthMm: def.d,
          opts: props.furnitureType === 'kitchen' ? { countertopMm: 900, items: defaultKitchenItems(width) }
            : props.furnitureType === 'bed' ? { mattressMm: 1600 } : props.furnitureType === 'tv' ? { tvCenterMm: 1200, standTopMm: 500 } : undefined,
          heightMm: props.furnitureType === 'desk' ? 750 : undefined,
        });
        props.onCommit(next);
        props.onSelect({ kind: 'furniture', id });
        props.onToolDone();
        return;
      }
      case 'light': {
        const room = plan.rooms.find((r) => pointInPolygon(m, normalizePolygon(r.polygon)));
        if (!room) return;
        const next = structuredClone(plan);
        const id = nextId('L', (plan.lights ?? []).map((l) => l.id));
        const at = props.lightKind === 'wall' || props.lightKind === 'strip' ? onWall(room, m) : round({ x: Math.round(m.x / GRID) * GRID, y: Math.round(m.y / GRID) * GRID });
        next.lights = [...(next.lights ?? []), { id, room: room.id, at, kind: props.lightKind, ...(props.lightAccent ? { group: 'accent' } : props.lightKind === 'wall' || props.lightKind === 'strip' ? { group: 'main' } : {}) }];
        props.onCommit(next);
        props.onSelect({ kind: 'light', id });
        return;
      }
      case 'select': {
        if (hit === 'light' || hit === 'autolight') {
          let id = hitId!;
          let base = plan;
          if (hit === 'autolight') {
            // Автоматические светильники группы становятся ручными — взятый можно двигать, остальные остаются на местах.
            const src = props.points.find((p) => p.id === target!.dataset.pid);
            const roomId = target!.dataset.room!;
            const key = src?.lightGroup?.split(':')[1] ?? 'main';
            const same = props.points.filter((p) => p.autoLight && p.ceiling && p.room === roomId && p.lightGroup === src?.lightGroup);
            base = structuredClone(plan);
            const ids = (plan.lights ?? []).map((l) => l.id);
            for (const p of same) {
              const lid = nextId('L', ids);
              ids.push(lid);
              if (p.id === src?.id) id = lid;
              base.lights = [...(base.lights ?? []), { id: lid, room: roomId, at: p.id === src?.id ? round(m) : p.ceiling!, kind: p.lightKind ?? 'ceiling', ...(key !== 'main' ? { group: key } : {}) }];
            }
            props.onCommit(base);
          }
          props.onSelect({ kind: 'light', id });
          props.onBegin();
          setDrag({ t: 'light', id, orig: base });
          return;
        }
        if (hit === 'vertex' && props.selection?.kind === 'room') {
          // Второе нажатие на ту же вершину за 400 мс — удалить её (двойной клик).
          const idx = Number(target!.dataset.idx);
          const last = lastVertex.current;
          lastVertex.current = { id: props.selection.id, idx, t: performance.now() };
          if (last && last.id === props.selection.id && last.idx === idx && performance.now() - last.t < 400) {
            lastVertex.current = null;
            const res = removeRoomVertex(plan, props.selection.id, idx);
            if (res.plan) props.onCommit(res.plan);
            else alert(res.error);
            return;
          }
          props.onBegin();
          setDrag({ t: 'vertex', id: props.selection.id, idx: Number(target!.dataset.idx), orig: plan });
          return;
        }
        if (hit === 'door' || hit === 'window') {
          props.onSelect({ kind: hit, id: hitId! });
          props.onBegin();
          setDrag({ t: 'opening', kind: hit, id: hitId!, orig: plan });
          return;
        }
        if (hit === 'furn-handle') {
          props.onBegin();
          setDrag({ t: 'furn-size', id: hitId!, hu: Number(target!.dataset.hu) as -1 | 0 | 1, hv: Number(target!.dataset.hv) as -1 | 0 | 1, orig: plan });
          return;
        }
        if (hit === 'furniture') {
          props.onSelect({ kind: 'furniture', id: hitId! });
          props.onBegin();
          setDrag({ t: 'furn', id: hitId!, orig: plan });
          return;
        }
        if (hit === 'room') {
          props.onSelect({ kind: 'room', id: hitId! });
          props.onBegin();
          setDrag({ t: 'room', id: hitId!, start: m, orig: plan });
          return;
        }
        props.onSelect(null);
        setDrag({ t: 'pan', sx: e.clientX, sy: e.clientY, view });
      }
    }
  };

  const finishPoly = (pts: Pt[]) => {
    const closed = closeOrtho(pts);
    setDraft([]);
    if (closed.length < 4) return;
    const next = structuredClone(plan);
    const id = nextId('R', plan.rooms.map((r) => r.id));
    next.rooms.push({ id, name: `Помещение ${next.rooms.length + 1}`, type: 'living', polygon: closed });
    props.onCommit(next);
    props.onSelect({ kind: 'room', id });
    props.onToolDone();
  };

  useEffect(() => {
    if (props.tool !== 'poly') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && draft.length >= 3) finishPoly(draft);
      if (e.key === 'Backspace' && draft.length > 0) { e.stopPropagation(); setDraft(draft.slice(0, -1)); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const onMove = (e: React.PointerEvent) => {
    const m = toModel(e);
    setHover(m);
    if (!drag) return;
    switch (drag.t) {
      case 'pan': {
        const dx = ((e.clientX - drag.sx) / size.w) * drag.view.w;
        const dy = ((e.clientY - drag.sy) / size.w) * drag.view.w;
        setView({ ...drag.view, x: drag.view.x - dx, y: drag.view.y - dy });
        return;
      }
      case 'draw':
        setDrag({ ...drag, b: snapPt(m) });
        return;
      case 'underlay':
        props.onUnderlayMove?.({ x: m.x - drag.last.x, y: m.y - drag.last.y }, false);
        setDrag({ t: 'underlay', last: m });
        return;
      case 'room': {
        const d = { x: Math.round((m.x - drag.start.x) / GRID) * GRID, y: Math.round((m.y - drag.start.y) / GRID) * GRID };
        props.onLive(moveRoom(drag.orig, drag.id, d));
        return;
      }
      case 'vertex': {
        const p = snapPt(m, drag.id);
        props.onLive(moveVertex(drag.orig, drag.id, drag.idx, p));
        return;
      }
      case 'opening': {
        const next = structuredClone(drag.orig);
        const list = drag.kind === 'door' ? next.doors : next.windows;
        const o = list.find((x) => x.id === drag.id)!;
        const w = nearestWall(drag.orig, m, 800);
        if (w) o.at = round(wallPoint(w.wall, Math.round(w.pos / 10) * 10, -WALL / 2));
        props.onLive(next);
        return;
      }
      case 'light': {
        const next = structuredClone(drag.orig);
        const l = (next.lights ?? []).find((x) => x.id === drag.id);
        const room = l && next.rooms.find((r) => r.id === l.room);
        if (l && room) l.at = l.kind === 'wall' || l.kind === 'strip' ? onWall(room, m) : round({ x: Math.round(m.x / GRID) * GRID, y: Math.round(m.y / GRID) * GRID });
        props.onLive(next);
        return;
      }
      case 'furn-size': {
        const next = structuredClone(drag.orig);
        const f = next.furniture.find((x) => x.id === drag.id);
        const room = f && next.rooms.find((r) => r.id === f.room);
        if (!f || !room) return;
        let w;
        try { w = wallByRef(room, f.wall); } catch { return; }
        const { posMm, offsetMm } = projectToWall(w, m);
        const MIN = 100;
        const r10 = (v: number) => Math.round(v / 10) * 10;
        let left = f.centerMm - f.widthMm / 2;
        let right = f.centerMm + f.widthMm / 2;
        let back = f.offsetMm ?? 0;
        let front = back + f.depthMm;
        if (drag.hu < 0) left = clamp(r10(posMm), 0, right - MIN);
        if (drag.hu > 0) right = clamp(r10(posMm), left + MIN, w.lengthMm);
        if (drag.hv > 0) front = Math.max(back + MIN, r10(offsetMm));
        if (drag.hv < 0) back = clamp(r10(offsetMm), 0, front - MIN);
        f.centerMm = (left + right) / 2;
        f.widthMm = right - left;
        f.depthMm = front - back;
        if (back > 0) f.offsetMm = back; else delete f.offsetMm;
        resized(f);
        props.onLive(next);
        return;
      }
      case 'furn': {
        const next = structuredClone(drag.orig);
        const f = next.furniture.find((x) => x.id === drag.id)!;
        // Над другим помещением — переезжает туда (к его ближайшей стене); вне помещений — остаётся в своём.
        const over = next.rooms.find((r) => pointInPolygon(m, normalizePolygon(r.polygon)));
        if (over && over.id !== f.room) f.room = over.id;
        const room = next.rooms.find((r) => r.id === f.room)!;
        const w = nearestWallOfRoom(room, m);
        if (w) {
          f.wall = w.wall.letter;
          f.centerMm = clamp(Math.round(w.pos / 10) * 10, f.widthMm / 2, w.wall.lengthMm - f.widthMm / 2);
        }
        props.onLive(next);
        return;
      }
    }
  };

  const onUp = () => {
    if (!drag) return;
    if (drag.t === 'draw') {
      const x0 = Math.min(drag.a.x, drag.b.x);
      const x1 = Math.max(drag.a.x, drag.b.x);
      const y0 = Math.min(drag.a.y, drag.b.y);
      const y1 = Math.max(drag.a.y, drag.b.y);
      if (x1 - x0 >= 600 && y1 - y0 >= 600) {
        const next = structuredClone(plan);
        const id = nextId('R', plan.rooms.map((r) => r.id));
        next.rooms.push({ id, name: `Помещение ${next.rooms.length + 1}`, type: 'living', polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] });
        props.onCommit(next);
        props.onSelect({ kind: 'room', id });
        props.onToolDone();
      }
    } else if (drag.t === 'underlay') {
      props.onUnderlayMove?.({ x: 0, y: 0 }, true);
    } else if (drag.t !== 'pan') {
      props.onEnd();
    }
    setDrag(null);
  };

  // ------------------------------------------------------------ отрисовка

  const sel = props.selection;
  const stroke = (px: number) => px * k;
  const font = (px: number) => px * k;
  const symScale = 3.4 * k;

  const visible = useMemo(
    () => props.points.filter((p) => (isLight(p) ? props.layers.light : props.layers.power) && p.kind !== 'blank'),
    [props.points, props.layers.light, props.layers.power],
  );

  return (
    <svg
      ref={svgRef}
      className={`canvas tool-${props.tool}${props.underlay?.visible ? ' has-underlay' : ''}`}
      viewBox={`${view.x} ${view.y} ${view.w} ${vh}`}
      onWheel={onWheel}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerLeave={() => setHover(null)}
      onContextMenu={(e) => e.preventDefault()}
    >
      <Grid view={view} vh={vh} k={k} />
      {props.underlay?.visible && props.underlay.kind === 'image' && (
        <image href={props.underlay.src} x={props.underlay.x} y={props.underlay.y} width={props.underlay.widthMm} height={props.underlay.heightMm}
          opacity={props.underlay.opacity} preserveAspectRatio="none" className="underlay"
          transform={props.underlay.rotationDeg ? `rotate(${-props.underlay.rotationDeg} ${props.underlay.x + props.underlay.widthMm / 2} ${props.underlay.y + props.underlay.heightMm / 2})` : undefined} />
      )}
      {props.underlay?.visible && props.underlay.kind === 'dxf' && (
        <path d={props.underlay.segments.map(([a, b, c, d]) => `M${a.toFixed(0)},${b.toFixed(0)}L${c.toFixed(0)},${d.toFixed(0)}`).join('')}
          className="underlay-dxf" strokeWidth={stroke(1)} opacity={props.underlay.opacity} />
      )}
      {/* Стены: заливка контура, помещения поверх */}
      {plan.rooms.map((r) => (
        <polygon key={`w${r.id}`} points={pts(offsetPolygon(r.polygon, WALL))} className="wall-fill" />
      ))}
      {plan.rooms.map((r) => {
        const poly = normalizePolygon(r.polygon);
        const selected = sel?.kind === 'room' && sel.id === r.id;
        return (
          <g key={r.id}>
            <polygon data-hit="room" data-id={r.id} points={pts(poly)} className={`room${selected ? ' sel' : ''}`} strokeWidth={stroke(1)} />
            {roomWalls(r).map((w) => {
              const p = wallPoint(w, 0, 0);
              return <text key={w.letter} x={p.x + (w.dir.x + w.inward.x) * font(9)} y={p.y + (w.dir.y + w.inward.y) * font(9) + font(4)} fontSize={font(10)} className="corner" textAnchor="middle">{w.letter}</text>;
            })}
          </g>
        );
      })}
      {/* Мебель */}
      {plan.furniture.map((f) => {
        const room = plan.rooms.find((r) => r.id === f.room);
        if (!room) return null;
        let w;
        try { w = wallByRef(room, f.wall); } catch { return null; }
        const q = furnitureCorners(w, f);
        const m = furnitureCenter(w, f);
        const selected = sel?.kind === 'furniture' && sel.id === f.id;
        return (
          <g key={f.id}>
            <polygon data-hit="furniture" data-id={f.id} points={pts(q)} className={`furn${selected ? ' sel' : ''}`} strokeWidth={stroke(1)} />
            <text x={m.x} y={m.y + font(4)} fontSize={font(10)} className="furn-name" textAnchor="middle">{furnitureLabel(f.type)}</text>
          </g>
        );
      })}
      {/* Названия помещений — поверх мебели, выше светильника в центре */}
      {plan.rooms.map((r) => {
        const poly = normalizePolygon(r.polygon);
        const c = centroidOf(poly);
        return (
          <g key={`n${r.id}`} className="room-title" strokeWidth={font(3)}>
            <text x={c.x} y={c.y - font(31)} fontSize={font(13)} className="room-name" textAnchor="middle">{r.name}</text>
            <text x={c.x} y={c.y - font(17)} fontSize={font(11)} className="room-area" textAnchor="middle">{area(poly).toFixed(1).replace('.', ',')} м²</text>
          </g>
        );
      })}
      {/* Проёмы */}
      {plan.rooms.flatMap((room) => {
        const ops = roomOpenings(plan, room);
        // Дверь рисуем со стороны помещения, куда она открывается; не лежит на его стене (ошибка
        // распознавания) — со стороны того, на стене которого стоит, иначе её не увидеть и не исправить.
        const drawHere = (d: Door) => {
          if (d.swingInto === room.id) return true;
          const into = plan.rooms.find((r) => r.id === d.swingInto);
          return !(into && wallOfPoint(into, d.at)) && plan.rooms.find((r) => wallOfPoint(r, d.at))?.id === room.id;
        };
        return roomWalls(room).flatMap((w) => (ops.get(w.index) ?? []).map((o) => {
          const a = wallPoint(w, o.fromMm, 0);
          const b = wallPoint(w, o.toMm, 0);
          const a2 = wallPoint(w, o.fromMm, -WALL);
          const b2 = wallPoint(w, o.toMm, -WALL);
          const selected = sel?.kind === o.kind && sel.id === o.id;
          const cut = <polygon key={`${room.id}${o.id}c`} points={pts([a, b, b2, a2])} className="cut" />;
          if (o.kind === 'window') {
            return [cut, <line key={`${room.id}${o.id}`} data-hit="window" data-id={o.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`win${selected ? ' sel' : ''}`} strokeWidth={stroke(selected ? 6 : 4)} />];
          }
          const d = o.door!;
          if (!drawHere(d)) return [cut];
          const hingeAt = d.hinge === 'left' ? o.fromMm : o.toMm;
          const freeAt = d.hinge === 'left' ? o.toMm : o.fromMm;
          const h = wallPoint(w, hingeAt, 0);
          const tip = wallPoint(w, hingeAt, d.widthMm);
          const fr = wallPoint(w, freeAt, 0);
          return [cut, (
            <g key={`${room.id}${o.id}`} data-hit="door" data-id={o.id} className={`door${selected ? ' sel' : ''}${d.portal ? ' portal' : ''}`}>
              <path d={`M${h.x},${h.y} L${tip.x},${tip.y} A${d.widthMm},${d.widthMm} 0 0 ${d.hinge === 'left' ? 0 : 1} ${fr.x},${fr.y}`} strokeWidth={stroke(selected ? 2.5 : 1.2)} />
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={stroke(10)} className="door-hit" />
              <text x={(a.x + b.x) / 2 - w.inward.x * font(14)} y={(a.y + b.y) / 2 - w.inward.y * font(14) + font(4)} fontSize={font(10)} textAnchor="middle" className="door-id">{d.id}</text>
            </g>
          )];
        }));
      })}
      {/* Трассы по потолку */}
      {props.layers.routes && props.routing && (
        <g className="routes">
          {props.routing.runs.map((r) => (
            <polyline key={r.id} points={pts(r.path)} className={r.circuit === 'LV' ? 'lv' : r.conduit} strokeWidth={stroke(r.circuit === 'LV' ? 1 : r.conduit === 'black' ? 1.8 : 1.3)}>
              <title>{`${r.circuit === 'LV' ? 'Слаботочка' : r.circuit}: ${r.lengthM} м`}</title>
            </polyline>
          ))}
          {props.routing.runs.filter((r) => r.kind !== 'trunk').map((r) => {
            const e = r.path[r.path.length - 1]!;
            return <circle key={`d${r.id}`} cx={e.x} cy={e.y} r={font(2.5)} className={`drop ${r.circuit === 'LV' ? 'lv' : r.conduit}`} />;
          })}
          {props.routing.boxes.map((b) => (
            <g key={b.id}>
              <circle cx={b.at.x} cy={b.at.y} r={font(6)} className="box" strokeWidth={stroke(1.4)}><title>{`Коробка ${b.circuit}`}</title></circle>
              <text x={b.at.x + font(8)} y={b.at.y - font(5)} fontSize={font(9)} className="box-label">{b.circuit}</text>
            </g>
          ))}
        </g>
      )}
      {props.ghosts?.map((g) => (
        <g key={g.id} className="ghost">
          <polygon points={pts(g.polygon)} strokeWidth={stroke(1.2)} strokeDasharray={`${stroke(6)} ${stroke(4)}`} />
          <text x={g.polygon.reduce((s, p) => s + p.x, 0) / g.polygon.length} y={g.polygon.reduce((s, p) => s + p.y, 0) / g.polygon.length} fontSize={font(10)} textAnchor="middle">{g.name}</text>
        </g>
      ))}
      {/* Точки */}
      <g className="pts" style={{ ['--sw' as string]: `${stroke(1.4)}` }}>
        {visible.map((p) => {
          const hl = props.highlight === p.id;
          const lightSel = sel?.kind === 'light' && p.lightId === sel.id;
          if (p.ceiling) {
            // Ручные светильники и автоматический основной — можно взять и перетащить.
            const draggable = p.lightId || p.autoLight;
            return (
              <g key={p.id} className={`${hl ? 'hl' : ''}${lightSel ? ' sel-light' : ''}${draggable ? ' drag-light' : ''}`}
                {...(draggable ? { 'data-hit': p.lightId ? 'light' : 'autolight', 'data-id': p.lightId ?? '', 'data-pid': p.id, 'data-room': p.room } : {})}>
                <g transform={`translate(${p.ceiling.x},${p.ceiling.y}) scale(${symScale})`} dangerouslySetInnerHTML={{ __html: (p.lightKind === 'spot' ? spotLightPlan(0, 0, 1.2) : ceilingLightPlan(0, 0, 2)) + `<title>${p.id} · ${p.purpose}</title>` }} />
                {draggable && <circle cx={p.ceiling.x} cy={p.ceiling.y} r={font(9)} className="light-hit" />}
              </g>
            );
          }
          const room = plan.rooms.find((r) => r.id === p.room);
          if (!room || p.wall === undefined) return null;
          const w = roomWalls(room)[p.wall];
          if (!w) return null;
          const o = wallPoint(w, p.posMm!, p.reveal ? -WALL * 1.2 : 0);
          const dir = p.reveal ? { x: -w.dir.x, y: -w.dir.y } : w.dir;
          const inw = p.reveal ? { x: -w.inward.x, y: -w.inward.y } : w.inward;
          const s = symScale;
          return (
            <g key={p.id} className={`${hl ? 'hl' : ''}${lightSel ? ' sel-light' : ''}${p.lightId ? ' drag-light' : ''}`} {...(p.lightId ? { 'data-hit': 'light', 'data-id': p.lightId } : {})}>
              <g transform={`matrix(${dir.x * s},${dir.y * s},${inw.x * s},${inw.y * s},${o.x},${o.y})`}
                dangerouslySetInnerHTML={{ __html: planSymbol(p.kind) + `<title>${p.id} · ${p.purpose} · h ${p.heightMm ?? ''}</title>` }} />
              {p.lightId && <circle cx={o.x} cy={o.y} r={font(9)} className="light-hit" />}
            </g>
          );
        })}
        {props.layers.labels && visible.filter((p) => p.wall !== undefined).map((p) => {
          const room = plan.rooms.find((r) => r.id === p.room)!;
          const w = roomWalls(room)[p.wall!];
          if (!w) return null;
          const o = wallPoint(w, p.posMm!, p.reveal ? -WALL * 2.6 : font(30));
          return <text key={`l${p.id}`} x={o.x} y={o.y} fontSize={font(8.5)} className="pt-label" textAnchor="middle">{p.id.split('.')[1]}</text>;
        })}
      </g>
      {/* Новые точки после правки — кольцо на пару секунд */}
      {props.flash && props.flash.size > 0 && (
        <g className="flash-rings">
          {visible.filter((p) => props.flash!.has(p.id)).map((p) => {
            let at = p.ceiling;
            if (!at) {
              const room = plan.rooms.find((r) => r.id === p.room);
              const w = room && p.wall !== undefined ? roomWalls(room)[p.wall] : undefined;
              if (!w || p.posMm === undefined) return null;
              at = wallPoint(w, p.posMm, p.reveal ? -WALL * 1.2 : font(6));
            }
            return <circle key={p.id} cx={at.x} cy={at.y} r={font(14)} className="flash-ring" strokeWidth={stroke(2.5)} />;
          })}
        </g>
      )}
      {/* Вершины выбранного помещения */}
      {sel?.kind === 'room' && plan.rooms.find((r) => r.id === sel.id)?.polygon.map((v, i) => (
        <rect key={i} data-hit="vertex" data-idx={i} x={v.x - font(5)} y={v.y - font(5)} width={font(10)} height={font(10)} className="vertex" strokeWidth={stroke(1)}>
          <title>Тянуть — сдвинуть угол; двойной клик — удалить вершину</title>
        </rect>
      ))}
      {drag?.t === 'draw' && (
        <rect x={Math.min(drag.a.x, drag.b.x)} y={Math.min(drag.a.y, drag.b.y)} width={Math.abs(drag.b.x - drag.a.x)} height={Math.abs(drag.b.y - drag.a.y)} className="draft" strokeWidth={stroke(1.5)} />
      )}
      {drag?.t === 'draw' && (
        <text x={Math.max(drag.a.x, drag.b.x)} y={Math.max(drag.a.y, drag.b.y) + font(16)} fontSize={font(12)} className="dim-text" textAnchor="end">
          {Math.abs(drag.b.x - drag.a.x)} × {Math.abs(drag.b.y - drag.a.y)} мм
        </text>
      )}
      {draft.length > 0 && (() => {
        const cur = hover ? orthoNext(draft, snapPt(hover)) : draft[draft.length - 1]!;
        return (
          <g className="poly-draft">
            <polyline points={pts([...draft, cur])} strokeWidth={stroke(1.5)} />
            {draft.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={font(i === 0 ? 6 : 3.5)} className={i === 0 ? 'first' : ''} strokeWidth={stroke(1.2)} />)}
            <text x={cur.x + font(8)} y={cur.y - font(8)} fontSize={font(11)} className="dim-text">
              {Math.round(Math.hypot(cur.x - draft[draft.length - 1]!.x, cur.y - draft[draft.length - 1]!.y))} мм
            </text>
          </g>
        );
      })()}
      {/* Ручки размера выбранной мебели: углы и середины рёбер */}
      {(() => {
        if (sel?.kind !== 'furniture' || props.tool !== 'select') return null;
        const f = plan.furniture.find((x) => x.id === sel.id);
        const room = f && plan.rooms.find((r) => r.id === f.room);
        if (!f || !room) return null;
        let w;
        try { w = wallByRef(room, f.wall); } catch { return null; }
        const pos = (u: number) => f.centerMm + (u * f.widthMm) / 2;
        const off = (v: number) => (f.offsetMm ?? 0) + ((v + 1) * f.depthMm) / 2;
        const r = font(5);
        const sizing = drag?.t === 'furn-size' && drag.id === f.id;
        const c = furnitureCenter(w, f);
        return (
          <g className="furn-handles">
            {([-1, 0, 1] as const).flatMap((hu) => ([-1, 0, 1] as const).map((hv) => {
              if (!hu && !hv) return null;
              const p = wallPoint(w, pos(hu), off(hv));
              // Курсор: вдоль стены / поперёк / по диагонали — по направлению стены на экране.
              const horiz = Math.abs(w.dir.x) > 0.5;
              const ax = hu && hv ? 'move' : (hu ? (horiz ? 'ew' : 'ns') : (horiz ? 'ns' : 'ew'));
              return (
                <rect key={`${hu}${hv}`} data-hit="furn-handle" data-id={f.id} data-hu={hu} data-hv={hv}
                  x={p.x - r} y={p.y - r} width={2 * r} height={2 * r} className={`handle ${ax}`} strokeWidth={stroke(1)} />
              );
            }))}
            {sizing && <text x={c.x} y={c.y + font(18)} fontSize={font(11)} textAnchor="middle" className="dim-text">{Math.round(f.widthMm)} × {Math.round(f.depthMm)}{f.offsetMm ? ` · от стены ${Math.round(f.offsetMm)}` : ''}</text>}
          </g>
        );
      })()}
      {calib && hover && (
        <g className="calib">
          <line x1={calib.x} y1={calib.y} x2={snapPt(hover).x} y2={snapPt(hover).y} strokeWidth={stroke(2)} />
          <circle cx={calib.x} cy={calib.y} r={font(5)} />
          <text x={snapPt(hover).x + font(8)} y={snapPt(hover).y - font(8)} fontSize={font(11)} className="dim-text">
            {props.tool === 'split' ? 'граница помещений' : `${Math.round(Math.hypot(snapPt(hover).x - calib.x, snapPt(hover).y - calib.y))} мм сейчас`}
          </text>
        </g>
      )}
      {hover && props.tool !== 'select' && (
        <circle cx={hover.x} cy={hover.y} r={font(3)} className="cursor-dot" />
      )}
    </svg>
  );
}

function Grid({ view, vh, k }: { view: View; vh: number; k: number }) {
  const step = view.w / 1 > 30000 ? 1000 : 500;
  const lines: JSX.Element[] = [];
  const x0 = Math.floor(view.x / step) * step;
  const y0 = Math.floor(view.y / step) * step;
  for (let x = x0; x < view.x + view.w; x += step) lines.push(<line key={`x${x}`} x1={x} y1={view.y} x2={x} y2={view.y + vh} className={x % 1000 === 0 ? 'grid major' : 'grid'} strokeWidth={k} />);
  for (let y = y0; y < view.y + vh; y += step) lines.push(<line key={`y${y}`} x1={view.x} y1={y} x2={view.x + view.w} y2={y} className={y % 1000 === 0 ? 'grid major' : 'grid'} strokeWidth={k} />);
  return <g>{lines}</g>;
}

// ------------------------------------------------------------ геометрия редактора

function fitView(plan: Plan, w: number, h: number, extra: Pt[] = []): View {
  // Помещений нет — вписываем подложку (шаги «План», «Масштаб»).
  const all = plan.rooms.length ? plan.rooms.flatMap((r) => r.polygon) : extra;
  if (all.length === 0) return { x: -1000, y: -1000, w: 14000 };
  const minX = Math.min(...all.map((p) => p.x)) - 1200;
  const minY = Math.min(...all.map((p) => p.y)) - 1200;
  const maxX = Math.max(...all.map((p) => p.x)) + 1200;
  const maxY = Math.max(...all.map((p) => p.y)) + 1200;
  const vw = Math.max(maxX - minX, ((maxY - minY) * w) / h);
  const vh = (vw * h) / w;
  return { x: minX - (vw - (maxX - minX)) / 2, y: minY - (vh - (maxY - minY)) / 2, w: vw };
}

const pts = (ps: Pt[]) => ps.map((p) => `${p.x},${p.y}`).join(' ');
const round = (p: Pt): Pt => ({ x: Math.round(p.x), y: Math.round(p.y) });
/** После изменения размера: матрас кровати по ширине, модули гарнитура — в пределах новой ширины. */
function resized(f: Plan['furniture'][number]): void {
  if (f.type === 'bed' && f.opts) f.opts = { ...f.opts, mattressMm: Math.max(800, Math.round((f.widthMm - 100) / 100) * 100) };
  if (f.type === 'kitchen' && f.opts?.items) {
    f.opts = { ...f.opts, items: f.opts.items.filter((i) => i.fromMm < f.widthMm).map((i) => ({ ...i, widthMm: Math.min(i.widthMm, f.widthMm - i.fromMm) })).filter((i) => i.widthMm >= 150) };
  }
}

const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, a), Math.max(a, b));

function centroidOf(poly: Pt[]): Pt {
  return { x: poly.reduce((s, p) => s + p.x, 0) / poly.length, y: poly.reduce((s, p) => s + p.y, 0) / poly.length };
}

function area(poly: Pt[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    s += p.x * q.y - q.x * p.y;
  }
  return Math.abs(s) / 2e6;
}

/** Ближайшая стена: по всем помещениям, точка внутри помещения или рядом со стеной. */
/** Точка у ближайшей стены помещения (для бра и ленты): на 100 мм внутрь от стены. */
function onWall(room: Room, m: Pt): Pt {
  const hit = wallOfPoint(room, m, 100000);
  if (!hit) return round(m);
  return round(wallPoint(hit.wall, Math.round(hit.posMm / 10) * 10, 100));
}

function nearestWall(plan: Plan, m: Pt, maxDist: number) {
  let best: { room: Room; wall: ReturnType<typeof roomWalls>[number]; pos: number; d: number } | undefined;
  for (const room of plan.rooms) {
    for (const wall of roomWalls(room)) {
      const { posMm, offsetMm } = projectToWall(wall, m);
      if (posMm < 0 || posMm > wall.lengthMm) continue;
      if (offsetMm < -WALL || offsetMm > maxDist) continue;
      const d = Math.abs(offsetMm);
      if (!best || d < best.d) best = { room, wall, pos: posMm, d };
    }
  }
  return best;
}

function nearestWallOfRoom(room: Room, m: Pt) {
  let best: { wall: ReturnType<typeof roomWalls>[number]; pos: number; d: number } | undefined;
  for (const wall of roomWalls(room)) {
    const { posMm, offsetMm } = projectToWall(wall, m);
    const d = Math.abs(offsetMm) + Math.max(0, -posMm, posMm - wall.lengthMm);
    if (!best || d < best.d) best = { wall, pos: posMm, d };
  }
  return best;
}

function moveRoom(orig: Plan, id: string, d: Pt): Plan {
  const next = structuredClone(orig);
  const room = next.rooms.find((r) => r.id === id)!;
  const before = orig.rooms.find((r) => r.id === id)!;
  // Проёмы этой комнаты (только её, не общие) едут вместе с ней.
  const own = (at: Pt) => {
    const onThis = roomWalls(before).some((w) => {
      const { posMm, offsetMm } = projectToWall(w, at);
      return posMm >= 0 && posMm <= w.lengthMm && Math.abs(offsetMm) < 400;
    });
    const onOther = orig.rooms.some((r) => r.id !== id && roomWalls(r).some((w) => {
      const { posMm, offsetMm } = projectToWall(w, at);
      return posMm >= 0 && posMm <= w.lengthMm && Math.abs(offsetMm) < 400;
    }));
    return onThis && !onOther;
  };
  room.polygon = room.polygon.map((p) => ({ x: p.x + d.x, y: p.y + d.y }));
  for (const o of [...next.doors, ...next.windows]) if (own(o.at)) o.at = { x: o.at.x + d.x, y: o.at.y + d.y };
  return next;
}

/**
 * Перемещение вершины с сохранением прямых углов: соседняя вершина по горизонтальному ребру
 * получает новый Y, по вертикальному — новый X. Работает и для Г-, П-образных помещений.
 */
function moveVertex(orig: Plan, id: string, idx: number, p: Pt): Plan {
  const next = structuredClone(orig);
  const room = next.rooms.find((r) => r.id === id)!;
  const poly = room.polygon;
  const n = poly.length;
  const v0 = orig.rooms.find((r) => r.id === id)!.polygon[idx]!;
  for (const j of [(idx - 1 + n) % n, (idx + 1) % n]) {
    const q = poly[j]!;
    if (Math.abs(q.y - v0.y) < 1) poly[j] = { ...q, y: p.y };
    else if (Math.abs(q.x - v0.x) < 1) poly[j] = { ...q, x: p.x };
  }
  poly[idx] = p;
  return next;
}

/** Следующая вершина многоугольника — строго по горизонтали или вертикали от предыдущей. */
function orthoNext(draft: Pt[], p: Pt): Pt {
  const last = draft[draft.length - 1];
  if (!last) return p;
  return Math.abs(p.x - last.x) >= Math.abs(p.y - last.y) ? { x: p.x, y: last.y } : { x: last.x, y: p.y };
}

/** Замыкание контура: если последняя вершина не на одной линии с первой — добавляем угол. */
function closeOrtho(pts: Pt[]): Pt[] {
  const res = pts.filter((p, i) => i === 0 || p.x !== pts[i - 1]!.x || p.y !== pts[i - 1]!.y);
  const first = res[0];
  const last = res[res.length - 1];
  if (!first || !last) return res;
  if (first.x !== last.x && first.y !== last.y) {
    const prev = res[res.length - 2];
    // Угол ставим так, чтобы продолжить последнее направление.
    const horizontal = prev ? prev.y === last.y : true;
    res.push(horizontal ? { x: last.x, y: first.y } : { x: first.x, y: last.y });
  }
  return res;
}
