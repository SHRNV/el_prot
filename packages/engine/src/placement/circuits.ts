// Группы щита из расставленных точек:
// в каждом помещении свет и розетки — отдельно, кондиционер — отдельно, варочная и духовка — отдельно,
// лоджия — одна линия на всё, санузел — на дифавтоматах. Длины трасс — оценка по плану.

import { appliance, toLoad } from '../catalog/appliances.js';
import type { CircuitInput, InstallMethod, LoadInput } from '../model.js';
import { areaM2, centroid, doorRooms, normalizePolygon, roomWalls, wallPoint } from '../plan/geometry.js';
import type { Plan, Pt, Room } from '../plan/model.js';
import type { ElectricPoint, Placement, PowerGroup } from './engine.js';

const WET = ['bathroom', 'wc', 'laundry'];

export interface PlanCircuitOptions {
  install?: InstallMethod;
  /** УЗДП на розеточные группы спален и детских. */
  afdd?: boolean;
  /** Удельная мощность тёплого пола, Вт/м². */
  floorHeatingWm2?: number;
  /** Длина самого дальнего пути по линиям из трассировки, м. Без неё — оценка до дальней точки. */
  lengthsM?: Record<string, number>;
}

export function panelLocation(plan: Plan): Pt {
  if (plan.panelAt) return plan.panelAt.at;
  const entrance = plan.doors.find((d) => d.entrance);
  if (entrance) return entrance.at;
  const first = plan.rooms[0];
  return first ? centroid(normalizePolygon(first.polygon)) : { x: 0, y: 0 };
}

function pointXY(plan: Plan, p: ElectricPoint): Pt {
  if (p.ceiling) return p.ceiling;
  const room = plan.rooms.find((r) => r.id === p.room)!;
  return wallPoint(roomWalls(room)[p.wall!]!, p.posMm!);
}

/** Трасса по потолку: подъём от щита, по потолку «по-манхэттенски», опуск к точке. */
function routeLengthM(plan: Plan, room: Room, panel: Pt, pts: ElectricPoint[]): number {
  const ceiling = room.ceilingMm ?? plan.ceilingMm;
  let far = 0;
  for (const p of pts) {
    const xy = pointXY(plan, p);
    const drop = p.ceiling ? 0 : ceiling - (p.heightMm ?? 0);
    far = Math.max(far, Math.abs(xy.x - panel.x) + Math.abs(xy.y - panel.y) + drop);
  }
  return Math.max(3, Math.round((far + ceiling) / 100) / 10);
}

/** Линии, которые идут от щита до прибора целым кабелем, без коробок. */
export const DIRECT_GROUPS: PowerGroup[] = ['ac', 'hob', 'oven', 'dishwasher', 'washer', 'dryer', 'water-heater', 'floor-heating'];

/** К какой линии щита относится точка. null — не силовая (слаботочка, заглушка); 'CTRL' — управление реле. */
export function circuitIdOf(plan: Plan, p: ElectricPoint): string | null {
  if (p.kind === 'blank') return null;
  if (p.lightGroup?.endsWith(':master')) return 'CTRL';
  const roomId = p.forRoom ?? (p.group === 'none' && p.lightGroup ? p.lightGroup.split(':')[0]! : p.room);
  const room = plan.rooms.find((r) => r.id === roomId);
  if (!room) return null;
  if (room.type === 'balcony' && ['light', 'sockets', 'none'].includes(p.group)) return `${room.id}-ALL`;
  switch (p.group) {
    case 'light': return `${room.id}-L`;
    case 'sockets': return `${room.id}-S`;
    case 'lowvoltage': return /socket/.test(p.kind) ? `${room.id}-S` : null;
    case 'none': return p.lightGroup ? `${room.id}-L` : null;
    case 'floor-heating': return `${room.id}-FH`;
    case 'ac': return `${room.id}-AC`;
    default: return `${room.id}-${p.group.toUpperCase()}`;
  }
}

export function circuitsFromPlacement(plan: Plan, placement: Placement, opts: PlanCircuitOptions = {}): CircuitInput[] {
  const panel = panelLocation(plan);
  const install = opts.install ?? 'C';
  const res: CircuitInput[] = [];
  for (const room of plan.rooms) {
    const pts = placement.points.filter((p) => p.room === room.id);
    const by = (g: PowerGroup | PowerGroup[]) => pts.filter((p) => (Array.isArray(g) ? g : [g]).includes(p.group));
    const wet = WET.includes(room.type);
    const env = wet ? ('wet' as const) : undefined;
    const base = { install, room: room.id, environment: env };
    const len = (ps: ElectricPoint[]) => routeLengthM(plan, room, panel, ps);

    const lights = by('light');
    const lightLoads: LoadInput[] = placement.lightGroups
      .filter((g) => g.room === room.id && g.powerW > 0)
      .map((g) => ({ name: g.name, powerW: g.powerW }));
    const sockets = pts.filter((p) => p.group === 'sockets' || (p.group === 'lowvoltage' && /socket/.test(p.kind)));
    const socketLoads = loadsOf(sockets);

    if (room.type === 'balcony') {
      res.push({ ...base, id: `${room.id}-ALL`, name: `${room.name}: всё`, kind: 'sockets', environment: 'outdoor',
        loads: [...lightLoads, ...socketLoads], lengthM: len([...lights, ...sockets]) });
      continue;
    }
    if (lights.length > 0) {
      res.push({ ...base, id: `${room.id}-L`, name: `${room.name}: свет`, kind: 'lighting', loads: lightLoads, lengthM: len(lights) });
    }
    if (sockets.length > 0) {
      res.push({ ...base, id: `${room.id}-S`, name: `${room.name}: розетки`, kind: 'sockets', loads: socketLoads, lengthM: len(sockets),
        afdd: opts.afdd && (room.type === 'bedroom' || room.type === 'kids') ? true : undefined });
    }
    const ac = by('ac');
    if (ac.length > 0) {
      res.push({ ...base, id: `${room.id}-AC`, name: `${room.name}: кондиционер`, kind: 'dedicated', practiceLine: 'ac',
        loads: [toLoad(appliance('ac'))], lengthM: len(ac), rcdType: 'A' });
    }
    const dedicated: [PowerGroup, string, Partial<CircuitInput>][] = [
      ['hob', 'варочная панель', { practiceLine: 'hob', ownRcd: true, rcdType: 'A' }],
      ['oven', 'духовой шкаф', { practiceLine: 'oven', rcdType: 'A' }],
      ['dishwasher', 'посудомойка', { viaSocket: true, ownRcd: true, rcdType: 'A' }],
      ['washer', 'стиральная машина', { viaSocket: true, environment: 'wet', rcdType: 'A' }],
      ['dryer', 'сушильная машина', { viaSocket: true, environment: 'wet', rcdType: 'A' }],
      ['water-heater', 'водонагреватель', { ownRcd: true, rcdType: 'A' }],
    ];
    for (const [g, name, extra] of dedicated) {
      const ps = by(g);
      if (ps.length === 0) continue;
      res.push({ ...base, id: `${room.id}-${g.toUpperCase()}`, name: `${room.name}: ${name}`, kind: 'dedicated',
        loads: loadsOf(ps), lengthM: len(ps), ...extra });
    }
    if (room.floorHeating) {
      const w = Math.round(areaM2(room.polygon) * 0.7 * (opts.floorHeatingWm2 ?? 150) / 10) * 10;
      const thermostat = placement.points.filter((p) => p.kind === 'thermostat' && p.forRoom === room.id);
      res.push({ ...base, id: `${room.id}-FH`, name: `${room.name}: тёплый пол`, kind: 'dedicated', environment: env,
        loads: [{ name: 'Тёплый пол', powerW: w, demandFactor: 0.8 }], lengthM: len(thermostat.length ? thermostat : lights),
        ownRcd: true, rcdType: 'A' });
    }
  }
  if (opts.lengthsM) for (const c of res) if (opts.lengthsM[c.id] !== undefined) c.lengthM = Math.max(1, opts.lengthsM[c.id]!);
  return res;
}

/** Нагрузки по потребителям точек: каждый потребитель учитывается один раз. */
function loadsOf(points: ElectricPoint[]): LoadInput[] {
  const ids = new Set<string>();
  let generic = 0;
  for (const p of points) {
    if (p.appliance) ids.add(p.appliance);
    else generic++;
  }
  const loads = [...ids].map((id) => toLoad(appliance(id)));
  if (generic > 0) loads.push({ name: `Розетки общего назначения (${generic} шт.)`, powerW: 500, demandFactor: 0.3 });
  return loads;
}

/** Двери помещения — для отчёта. */
export function roomDoors(plan: Plan, room: Room) {
  return plan.doors.filter((d) => doorRooms(plan, d).some((r) => r.id === room.id));
}
