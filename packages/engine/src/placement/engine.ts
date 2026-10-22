// Расстановка электроточек по планировке и мебели.
// Правила — практика монтажа (docs/PRACTICE.md), нормы — как нижняя граница (зоны санузла, количество розеток).
// Каждая точка получает координаты «В» (высота от чистового пола) и «Д» (от ближайшего угла или откоса).

import type { RoomType } from '../catalog/appliances.js';
import {
  doorSides, normalizePolygon, perimeterMm, roomOpenings, roomWalls, wallByRef, wallPoint,
  centroid, distanceToWalls, furnitureCenter, furnitureCorners, nearestInside, pointInPolygon, wallOfPoint, type Wall, type WallOpening,
} from '../plan/geometry.js';
import type { Door, LightKind, Plan, Pt, Room, WallFurniture } from '../plan/model.js';
import { resolveBrief, type Brief } from '../plan/brief.js';
import { roomConnectivity } from '../plan/connectivity.js';
import {
  FRAME_STEP_MM, RULES, bedPoints, countertopSocketHeight, eyeLevel, multiPointSwitches, tvZone, type PointKind,
} from './rules.js';

/** Группа питания точки — из них собираются линии щита. */
export type PowerGroup =
  | 'light' | 'sockets' | 'ac' | 'lowvoltage' | 'none'
  | 'hob' | 'oven' | 'dishwasher' | 'washer' | 'dryer' | 'water-heater' | 'floor-heating';

export interface ElectricPoint {
  id: string;
  room: string;
  kind: PointKind;
  /** Стена (номер) и буква её левого угла; для потолочных точек — нет. */
  wall?: number;
  wallLetter?: string;
  /** По стене от левого угла, мм. */
  posMm?: number;
  /** От чистового пола, мм (для точек в откосе — от подоконника, см. reveal). */
  heightMm?: number;
  /** Потолочная точка — координаты на плане. */
  ceiling?: Pt;
  /** Точка в оконном откосе. */
  reveal?: { window: string; side: 'left' | 'right'; fromSillMm: number };
  /** Координата «Д»: от чего и сколько. */
  dRef?: string;
  dMm?: number;
  purpose: string;
  group: PowerGroup;
  /** Потребитель из каталога. */
  appliance?: string;
  /** Для выключателей и светильников — группа света. */
  lightGroup?: string;
  /** Ручной светильник плана (plan.lights), из которого получилась точка. */
  lightId?: string;
  /** Вид светильника (для потолочных и ручных точек). */
  lightKind?: LightKind;
  /** Автоматический потолочный светильник — в редакторе его можно взять и передвинуть (станет ручным). */
  autoLight?: boolean;
  /** Помещение, к линии которого относится точка, если оно другое (терморегулятор санузла в прихожей). */
  forRoom?: string;
  source?: string;
  /** Значение — наше допущение, а не правило из источника. */
  assumption?: boolean;
}

export interface LightGroup {
  id: string;
  room: string;
  name: string;
  powerW: number;
}

export interface PlacementWarning {
  room: string;
  text: string;
  level?: 'info' | 'warn';
}

export interface Placement {
  points: ElectricPoint[];
  lightGroups: LightGroup[];
  warnings: PlacementWarning[];
}

const LIVING: RoomType[] = ['living', 'bedroom', 'kids', 'office', 'kitchen'];
const WET: RoomType[] = ['bathroom', 'wc', 'laundry'];
/** Помещения, свет которых включается снаружи, у входа. */
const SWITCH_OUTSIDE: RoomType[] = ['bathroom', 'wc', 'laundry', 'wardrobe', 'balcony'];

interface Ctx {
  plan: Plan;
  brief: Brief;
  points: ElectricPoint[];
  lightGroups: LightGroup[];
  warnings: PlacementWarning[];
  counters: Map<string, number>;
}

function roomById(plan: Plan, id: string): Room {
  const r = plan.rooms.find((x) => x.id === id);
  if (!r) throw new Error(`Нет помещения ${id}`);
  return r;
}

function ceilingOf(plan: Plan, room: Room): number {
  return room.ceilingMm ?? plan.ceilingMm;
}

function add(ctx: Ctx, p: Omit<ElectricPoint, 'id'>): ElectricPoint {
  const n = (ctx.counters.get(p.room) ?? 0) + 1;
  ctx.counters.set(p.room, n);
  const pt: ElectricPoint = { id: `${p.room}.${String(n).padStart(2, '0')}`, ...p };
  ctx.points.push(pt);
  return pt;
}

function addWall(
  ctx: Ctx, room: Room, wall: Wall, posMm: number, heightMm: number,
  rest: Omit<ElectricPoint, 'id' | 'room' | 'wall' | 'wallLetter' | 'posMm' | 'heightMm'>,
): ElectricPoint {
  if (posMm < 50 || posMm > wall.lengthMm - 50) {
    ctx.warnings.push({ room: room.id, text: `${rest.purpose}: точка выходит за стену ${wall.letter}${wall.endLetter} (${Math.round(posMm)} мм) — проверьте расстановку` });
  }
  return add(ctx, { room: room.id, wall: wall.index, wallLetter: wall.letter, posMm: Math.round(posMm), heightMm: Math.round(heightMm), ...rest });
}

function lightGroup(ctx: Ctx, room: Room, key: string, name: string, powerW: number): string {
  const id = `${room.id}:${key}`;
  if (!ctx.lightGroups.some((g) => g.id === id)) ctx.lightGroups.push({ id, room: room.id, name, powerW });
  return id;
}

// ---------------------------------------------------------------- выключатели у дверей

interface ControlPoint {
  /** Помещение, на стене которого стоит выключатель. */
  room: Room;
  wall: Wall;
  opening: WallOpening;
  /** Порядок в блоке у проёма. */
  order: number;
  lightGroup: string;
  label: string;
  thermostatFor?: Room;
}

function needsHallControl(other: RoomType | 'outside'): boolean {
  return other === 'outside' || LIVING.includes(other as RoomType);
}

/**
 * Кто ставит выключатель у какой двери:
 * - свет помещения — внутри него у каждого входа, со стороны ручки;
 * - холл и коридор — у входной двери и у дверей в жилые помещения;
 * - санузлы, гардеробные, балконы — снаружи, у входа, в блоке соседнего помещения;
 * - вытяжка санузла — внутри; терморегулятор тёплого пола — снаружи, на оси выключателя.
 */
function doorControls(ctx: Ctx): ControlPoint[] {
  const res: ControlPoint[] = [];
  for (const room of ctx.plan.rooms) {
    const openings = roomOpenings(ctx.plan, room);
    for (const wall of roomWalls(room)) {
      for (const o of openings.get(wall.index) ?? []) {
        if (o.kind !== 'door') continue;
        const d = o.door!;
        const otherRoom = ctx.plan.rooms.find((r) => r.id !== room.id && roomOpenings(ctx.plan, r).size > 0 &&
          [...roomOpenings(ctx.plan, r).values()].flat().some((x) => x.id === d.id));
        const otherType: RoomType | 'outside' = otherRoom?.type ?? 'outside';
        let order = 0;
        const own = !SWITCH_OUTSIDE.includes(room.type) &&
          (room.type === 'hall' || room.type === 'corridor' ? needsHallControl(otherType) : !SWITCH_OUTSIDE.includes(otherType as RoomType));
        if (own) {
          res.push({ room, wall, opening: o, order: order++, lightGroup: lightGroup(ctx, room, 'main', 'Основной свет', 0), label: `Свет: ${room.name}` });
        }
        // Свет соседнего помещения, которое включается снаружи.
        if (otherRoom && SWITCH_OUTSIDE.includes(otherRoom.type) && !SWITCH_OUTSIDE.includes(room.type)) {
          res.push({ room, wall, opening: o, order: order++, lightGroup: lightGroup(ctx, otherRoom, 'main', 'Основной свет', 0), label: `Свет: ${otherRoom.name}`, thermostatFor: otherRoom.floorHeating ? otherRoom : undefined });
        }
        // Мастер-выключатель и дежурный свет — клавиши у входной двери (Энерголикбез Vr1Rp7twJoo).
        if (d.entrance && (room.type === 'hall' || room.type === 'corridor')) {
          if (ctx.brief.lighting.nightLight) res.push({ room, wall, opening: o, order: order++, lightGroup: lightGroup(ctx, room, 'duty', 'Дежурный свет', 20), label: 'Дежурный свет' });
          if (ctx.brief.comfort.masterSwitch) res.push({ room, wall, opening: o, order: order++, lightGroup: lightGroup(ctx, room, 'master', 'Мастер-выключатель', 0), label: 'Мастер-выключатель: всё, кроме холодильника, роутера, котла' });
        }
        // Вытяжка санузла — изнутри.
        if (WET.includes(room.type) && room.type !== 'laundry') {
          res.push({ room, wall, opening: o, order: order++, lightGroup: lightGroup(ctx, room, 'fan', 'Вытяжка', 30), label: 'Вытяжка (свой выключатель внутри)' });
        }
      }
    }
  }
  return res;
}

function placeDoorBlocks(ctx: Ctx, controls: ControlPoint[]): Map<string, number> {
  // Количество точек управления каждой группой света → тип выключателей.
  const count = new Map<string, number>();
  for (const c of controls) count.set(c.lightGroup, (count.get(c.lightGroup) ?? 0) + 1);
  return count;
}

/** Сторона проёма для блока выключателей: со стороны ручки; не хватает стены до угла — с другой. */
function switchSide(wall: Wall, opening: WallOpening, latch: 'from' | 'to', n: number): 'from' | 'to' {
  const reach = RULES.switchFromOpening + (n - 1) * FRAME_STEP_MM + 50;
  const fitsTo = opening.toMm + reach <= wall.lengthMm;
  const fitsFrom = opening.fromMm - reach >= 0;
  if (latch === 'to' && !fitsTo && fitsFrom) return 'from';
  if (latch === 'from' && !fitsFrom && fitsTo) return 'to';
  return latch;
}

function emitDoorBlocks(ctx: Ctx, controls: ControlPoint[], kinds: Map<string, PointKind[]>): void {
  const byOpening = new Map<string, ControlPoint[]>();
  for (const c of controls) {
    const key = `${c.room.id}|${c.opening.id}`;
    byOpening.set(key, [...(byOpening.get(key) ?? []), c]);
  }
  for (const list of byOpening.values()) {
    list.sort((a, b) => a.order - b.order);
    const { room, wall, opening } = list[0]!;
    const sides = doorSides(ctx.plan, room, opening);
    const side = switchSide(wall, opening, sides.latch, list.length);
    const dirSign = side === 'to' ? 1 : -1;
    const base = side === 'to' ? opening.toMm : opening.fromMm;
    // Проём во всю стену (проход в кухню в конце коридора): места нет ни с одной стороны — блок на
    // соседней стене у угла со стороны ручки.
    const reach = RULES.switchFromOpening + (list.length - 1) * FRAME_STEP_MM + 50;
    const walls = roomWalls(room);
    const n = walls.length;
    const noRoom = side === 'to' ? base + reach > wall.lengthMm : base - reach < 0;
    const corner = noRoom ? (side === 'to' ? walls[(wall.index + 1) % n]! : walls[(wall.index - 1 + n) % n]!) : undefined;
    list.forEach((c, i) => {
      const step = RULES.switchFromOpening + i * FRAME_STEP_MM;
      const target = corner ?? wall;
      const pos = corner ? (side === 'to' ? step : corner.lengthMm - step) : base + dirSign * step;
      const queue = kinds.get(c.lightGroup)!;
      const kind = queue.shift() ?? 'switch';
      addWall(ctx, room, target, pos, RULES.switchHeight, {
        kind, purpose: c.label, group: 'none', lightGroup: c.lightGroup,
        source: corner ? 'практика монтажа: 900 мм; проём во всю стену — на соседней стене у угла' : 'практика монтажа: 900 мм, 150 мм от проёма, со стороны ручки',
      });
      if (c.thermostatFor) {
        addWall(ctx, room, target, pos, eyeLevel(ctx.plan.residentHeightCm), {
          kind: 'thermostat', purpose: `Терморегулятор тёплого пола: ${c.thermostatFor.name}`, group: 'floor-heating', forRoom: c.thermostatFor.id,
          source: 'практика монтажа: на уровне глаз, на оси выключателя этого санузла',
        });
      }
    });
    if (sides.leafZone) checkLeafZone(ctx, room, wall, sides.leafZone);
  }
}

function checkLeafZone(ctx: Ctx, room: Room, wall: Wall, zone: [number, number]): void {
  for (const p of ctx.points) {
    if (p.room !== room.id || p.wall !== wall.index || p.posMm === undefined) continue;
    if (p.posMm > zone[0] && p.posMm < zone[1] && p.heightMm !== undefined && p.heightMm < 2100) {
      ctx.warnings.push({ room: room.id, text: `${p.id} (${p.purpose}) попадает за открытое полотно двери — перенесите` });
    }
  }
}

// ---------------------------------------------------------------- мебель

function furnitureWall(room: Room, f: WallFurniture): Wall {
  return wallByRef(room, f.wall);
}

function placeFurniture(ctx: Ctx, room: Room, f: WallFurniture, extraControls: ControlPoint[]): void {
  const wall = furnitureWall(room, f);
  const c = f.centerMm;
  const half = f.widthMm / 2;
  const ceiling = ceilingOf(ctx.plan, room);
  const o = f.opts ?? {};
  switch (f.type) {
    case 'bed': {
      const mattress = o.mattressMm ?? 1600;
      const wallLamps = ctx.brief.lighting.bedside === 'wall';
      const left = wallLamps ? lightGroup(ctx, room, 'bed-left', 'Ночной свет слева', 30) : '';
      const right = wallLamps ? lightGroup(ctx, room, 'bed-right', 'Ночной свет справа', 30) : '';
      for (const p of bedPoints(mattress, o.highHeadboard ?? false)) {
        const isLeft = p.offsetMm < 0;
        const base = { purpose: p.label, source: 'практика монтажа' };
        // Анкета: без бра — нет выводов и их выключателей; без USB — обычные розетки.
        if (!wallLamps && (p.kind === 'lamp-outlet' || p.kind === 'switch')) continue;
        if (p.kind === 'usb-socket' && !ctx.brief.comfort.usbSockets) p.kind = 'socket';
        if (p.kind === 'lamp-outlet') {
          addWall(ctx, room, wall, c + p.offsetMm, p.heightMm, { ...base, kind: p.kind, group: 'light', lightGroup: isLeft ? left : right });
        } else if (p.kind === 'pass-switch') {
          // Учитывается как точка управления основным светом — тип уточнится вместе с дверями.
          extraControls.push({ room, wall, opening: { kind: 'door', id: `bed:${f.id}:${p.offsetMm}`, fromMm: c + p.offsetMm, toMm: c + p.offsetMm }, order: 0, lightGroup: lightGroup(ctx, room, 'main', 'Основной свет', 0), label: p.label });
          addWall(ctx, room, wall, c + p.offsetMm, p.heightMm, { ...base, kind: 'pass-switch', group: 'none', lightGroup: `${room.id}:main` });
        } else if (p.kind === 'switch') {
          addWall(ctx, room, wall, c + p.offsetMm, p.heightMm, { ...base, kind: 'switch', group: 'none', lightGroup: p.label.includes('слева') ? left : right });
        } else {
          addWall(ctx, room, wall, c + p.offsetMm, p.heightMm, { ...base, kind: p.kind, group: 'sockets', appliance: 'bedside' });
        }
      }
      if (room.ac) {
        addWall(ctx, room, wall, c + half + 300, ceiling - 150, {
          kind: 'cable-outlet', purpose: 'Кондиционер над кроватью (поток вдоль стены)', group: 'ac', appliance: 'ac',
          source: 'практика монтажа', assumption: true,
        });
      }
      break;
    }
    case 'tv': {
      const zone = tvZone(o.tvCenterMm ?? 1200, o.standTopMm ?? 500);
      for (const p of zone.points) {
        if (p.kind === 'blank') {
          addWall(ctx, room, wall, c + p.offsetMm, p.heightMm, { kind: 'blank', purpose: 'Заглушка: вертикальный канал Ø40 к ТВ', group: 'none', source: 'практика монтажа' });
          continue;
        }
        addWall(ctx, room, wall, c + p.offsetMm, p.heightMm, {
          kind: p.kind, purpose: p.label, group: p.kind === 'socket' ? 'sockets' : 'lowvoltage',
          appliance: p.heightMm > 900 ? 'tv' : 'tv-stand', source: 'практика монтажа',
        });
      }
      ctx.warnings.push({ room: room.id, text: `ТВ ${f.id}: ${zone.channel}`, level: 'info' });
      if (room.type === 'living' && ctx.brief.comfort.christmasTree) {
        // Ёлка: по 2 розетки слева и справа от ТВ-зоны.
        for (const s of [-1, 1]) {
          for (const k of [0, 1]) {
            addWall(ctx, room, wall, c + s * (half + 300 + k * FRAME_STEP_MM), 300, {
              kind: 'socket', purpose: 'Ёлка, гирлянды', group: 'sockets', appliance: 'christmas-tree', source: 'практика монтажа',
            });
          }
        }
      }
      break;
    }
    case 'sofa': {
      const withLamps = ctx.brief.lighting.sofaLamps;
      const lamps = withLamps ? lightGroup(ctx, room, 'sofa', 'Светильники над диваном', 60) : '';
      for (const s of [-1, 1]) {
        if (withLamps) addWall(ctx, room, wall, c + s * (half - 300), 1500, {
          kind: 'lamp-outlet', purpose: s < 0 ? 'Светильник над диваном слева' : 'Светильник над диваном справа',
          group: 'light', lightGroup: lamps, source: 'практика монтажа: два источника света над диваном', assumption: true,
        });
        addWall(ctx, room, wall, c + s * (half + 150), 300, {
          kind: 'socket', purpose: 'У дивана (зарядки, торшер)', group: 'sockets', appliance: 'sofa',
        });
      }
      const pos = c + half + 150;
      extraControls.push({ room, wall, opening: { kind: 'door', id: `sofa:${f.id}`, fromMm: pos, toMm: pos }, order: 0, lightGroup: lightGroup(ctx, room, 'main', 'Основной свет', 0), label: 'Основной свет у дивана' });
      addWall(ctx, room, wall, pos, RULES.switchHeight, { kind: 'pass-switch', purpose: 'Основной свет у дивана', group: 'none', lightGroup: `${room.id}:main`, source: 'практика монтажа' });
      if (withLamps) addWall(ctx, room, wall, pos + FRAME_STEP_MM, RULES.switchHeight, { kind: 'switch', purpose: 'Светильники над диваном', group: 'none', lightGroup: lamps, source: 'практика монтажа' });
      break;
    }
    case 'desk': {
      const deskTop = f.heightMm ?? 750;
      for (let i = 0; i < 4; i++) {
        addWall(ctx, room, wall, c + (i - 1.5) * FRAME_STEP_MM, deskTop + 150, {
          kind: 'socket', purpose: 'Над рабочим столом', group: 'sockets', appliance: 'desk-pc', source: 'практика монтажа', assumption: i === 0,
        });
      }
      const under = c - half + 200;
      for (let i = 0; i < 3; i++) {
        addWall(ctx, room, wall, under + i * FRAME_STEP_MM, 300, { kind: 'socket', purpose: 'ПК и мониторы', group: 'sockets', appliance: 'desk-pc', source: 'практика монтажа' });
      }
      addWall(ctx, room, wall, under + 3 * FRAME_STEP_MM, 300, { kind: 'utp', purpose: 'Витая пара к ПК', group: 'lowvoltage', source: 'практика монтажа' });
      break;
    }
    case 'wardrobe': {
      const g = lightGroup(ctx, room, `wardrobe-${f.id}`, 'Подсветка шкафа', 20);
      const h = ceiling - 300;
      addWall(ctx, room, wall, c - half + 300, h, { kind: 'cable-outlet', purpose: 'Подсветка шкафа', group: 'light', lightGroup: g, source: 'практика монтажа' });
      for (let i = 0; i < 2; i++) {
        addWall(ctx, room, wall, c - half + 300 + (i + 1) * FRAME_STEP_MM, h, {
          kind: 'socket', purpose: 'Резервная розетка в шкафу', group: 'sockets', appliance: 'wardrobe', source: 'практика монтажа', assumption: true,
        });
      }
      break;
    }
    case 'vanity': {
      const g = lightGroup(ctx, room, `mirror-${f.id}`, 'Подсветка зеркала', 30);
      addWall(ctx, room, wall, c + half + 100, 900, { kind: 'socket', purpose: 'Фен', group: 'sockets', appliance: 'vanity', source: 'практика монтажа' });
      addWall(ctx, room, wall, c + half + 100 + FRAME_STEP_MM, 900, { kind: 'socket', purpose: 'Плойка', group: 'sockets', appliance: 'vanity', source: 'практика монтажа' });
      if (ctx.brief.lighting.mirrorLight) {
        addWall(ctx, room, wall, c + half + 100 + 2 * FRAME_STEP_MM, 900, { kind: 'switch', purpose: 'Подсветка зеркала', group: 'none', lightGroup: g, source: 'практика монтажа' });
        addWall(ctx, room, wall, c, 1700, { kind: 'cable-outlet', purpose: 'Подсветка зеркала', group: 'light', lightGroup: g, assumption: true });
      }
      break;
    }
    case 'dining-table': {
      const g = lightGroup(ctx, room, `table-${f.id}`, 'Свет над столом', 60);
      add(ctx, { room: room.id, kind: 'ceiling-light', ceiling: furnitureCenter(wall, f), purpose: 'Подвес над столом', group: 'light', lightGroup: g, source: 'Энерголикбез: вспомогательный свет зоны' });
      break;
    }
    case 'kitchen':
      placeKitchen(ctx, room, wall, f);
      break;
    case 'sink-mirror': {
      const g = lightGroup(ctx, room, `mirror-${f.id}`, 'Подсветка зеркала', 30);
      const side = c + half + 150;
      addWall(ctx, room, wall, side, 1100, { kind: 'socket-ip44', purpose: 'Фен', group: 'sockets', appliance: 'hairdryer', source: 'практика монтажа' });
      addWall(ctx, room, wall, side + FRAME_STEP_MM, 1100, { kind: 'socket-ip44', purpose: 'Щётка, бритва', group: 'sockets', appliance: 'hairdryer', source: 'практика монтажа' });
      if (ctx.brief.lighting.mirrorLight) {
        addWall(ctx, room, wall, side + 2 * FRAME_STEP_MM, 1100, { kind: 'switch', purpose: 'Подсветка зеркала', group: 'none', lightGroup: g, source: 'практика монтажа' });
        addWall(ctx, room, wall, c, 1800, { kind: 'cable-outlet', purpose: 'Подсветка зеркала (ВВГнг 3×1,5)', group: 'light', lightGroup: g, source: 'практика монтажа', assumption: true });
      }
      break;
    }
    case 'washer':
      addWall(ctx, room, wall, c + half + 100, 400, { kind: 'socket-ip44', purpose: 'Стиральная машина', group: 'washer', appliance: 'washer', source: 'сбоку от машины' });
      if (ctx.brief.appliances.dryer) {
        addWall(ctx, room, wall, c + half + 100, 1300, { kind: 'socket-ip44', purpose: 'Сушильная машина (колонной над стиральной)', group: 'dryer', appliance: 'dryer', source: 'каталог: 1200–1400 мм' });
      }
      if (ctx.brief.comfort.leakProtection) {
        addWall(ctx, room, wall, c - half - 150, 300, { kind: 'socket-ip44', purpose: 'Защита от протечек (сантехшкаф)', group: 'sockets', appliance: 'leak-protection', source: 'практика монтажа', assumption: true });
      }
      break;
    case 'towel-rail':
      addWall(ctx, room, wall, c + half - 100, 600, { kind: 'cable-outlet', purpose: 'Электрический полотенцесушитель', group: 'sockets', appliance: 'towel-rail', source: 'практика монтажа' });
      break;
    case 'water-heater':
      addWall(ctx, room, wall, c + half + 100, 1800, { kind: 'cable-outlet', purpose: 'Водонагреватель', group: 'water-heater', appliance: 'water-heater' });
      break;
    case 'panel':
      for (let i = 0; i < 2; i++) {
        addWall(ctx, room, wall, c + half + 150 + i * FRAME_STEP_MM, 1800, {
          kind: 'socket', purpose: 'Слаботочный шкаф (роутер, ONT)', group: 'lowvoltage', appliance: 'lowvoltage-panel', source: 'практика монтажа',
        });
      }
      break;
    case 'bath':
    case 'shower':
    case 'toilet':
      break; // используются для проверки зон санузла
  }
}

function placeKitchen(ctx: Ctx, room: Room, wall: Wall, f: WallFurniture): void {
  const o = f.opts ?? {};
  const start = f.centerMm - f.widthMm / 2;
  const top = o.countertopMm ?? RULES.standardCountertop;
  const sockH = countertopSocketHeight(top);
  const items = o.items ?? [];
  const ceiling = ceilingOf(ctx.plan, room);
  const at = (from: number, w: number) => start + from + w / 2;
  const blocked: [number, number][] = [];
  for (const it of items) {
    const c = at(it.fromMm, it.widthMm);
    switch (it.kind) {
      case 'hob':
        blocked.push([start + it.fromMm - 100, start + it.fromMm + it.widthMm + 100]);
        if (ctx.brief.appliances.stove === 'gas') {
          addWall(ctx, room, wall, c + it.widthMm / 2 + 300, 600, { kind: 'socket', purpose: 'Газовая плита: электроподжиг, подсветка духовки', group: 'sockets', appliance: 'gas-stove', source: 'практика монтажа: в соседнем модуле, не за плитой' });
        } else addWall(ctx, room, wall, c + it.widthMm / 2 + 300, 600, { kind: 'power-outlet', purpose: 'Варочная панель — вывод в соседнем модуле', group: 'hob', appliance: 'hob-induction', source: 'практика монтажа: 6 мм², 32 А', assumption: true });
        addWall(ctx, room, wall, c, ceiling - 300, { kind: 'socket', purpose: 'Вытяжка (над шкафами/в коробе)', group: 'sockets', appliance: 'hood' });
        break;
      case 'oven':
        // У газовой плиты духовка своя, газовая.
        if (ctx.brief.appliances.stove === 'gas') break;
        addWall(ctx, room, wall, c + it.widthMm / 2 + 300, 300, { kind: 'power-outlet', purpose: 'Духовой шкаф — в соседнем модуле', group: 'oven', appliance: 'oven', source: 'практика монтажа: 4 мм², 20 А' });
        break;
      case 'microwave-column':
        addWall(ctx, room, wall, c, 300, { kind: 'power-outlet', purpose: 'Духовой шкаф в колонне', group: 'oven', appliance: 'oven', source: 'практика монтажа' });
        addWall(ctx, room, wall, c, RULES.microwaveHeight + 400, { kind: 'socket', purpose: 'Микроволновка в колонне (за нишей)', group: 'sockets', appliance: 'microwave', source: 'практика монтажа', assumption: true });
        break;
      case 'sink':
        blocked.push([start + it.fromMm - 100, start + it.fromMm + it.widthMm + 100]);
        const a = ctx.brief.appliances;
        if (a.disposer || a.roFilter) {
          addWall(ctx, room, wall, c - it.widthMm / 2 + 150, 300, {
            kind: 'socket', purpose: `Под мойкой: ${[a.disposer && 'измельчитель', a.roFilter && 'фильтр'].filter(Boolean).join(', ')}`,
            group: 'sockets', appliance: a.disposer ? 'disposer' : 'ro-filter',
          });
        }
        break;
      case 'washer':
        // Стиральная машина под столешницей: розетка в соседнем модуле, не за машиной; своя линия с УЗО.
        addWall(ctx, room, wall, c + it.widthMm / 2 + 150, 300, { kind: 'socket', purpose: 'Стиральная машина — в соседнем модуле', group: 'washer', appliance: 'washer', source: 'каталог: не за машиной' });
        break;
      case 'dishwasher':
        addWall(ctx, room, wall, c + it.widthMm / 2 + 150, 300, { kind: 'socket', purpose: 'Посудомойка — в соседнем модуле', group: 'dishwasher', appliance: 'dishwasher', source: 'каталог: не за машиной' });
        break;
      case 'fridge':
        blocked.push([start + it.fromMm, start + it.fromMm + it.widthMm]);
        addWall(ctx, room, wall, c + it.widthMm / 2 - 100, 300, { kind: 'socket', purpose: 'Холодильник', group: 'sockets', appliance: 'fridge' });
        break;
      case 'cabinet':
        break;
    }
  }
  // Розетки над столешницей: пары в свободных участках длиной от 400 мм (не над мойкой и плитой).
  const free = subtract([start, start + f.widthMm], blocked).filter(([a, b]) => b - a >= 300);
  const counterSockets: number[] = [];
  for (const [a, b] of free) {
    const blocks = b - a >= 1400 ? 2 : 1;
    for (let k = 0; k < blocks; k++) {
      const c = a + ((k + 0.5) * (b - a)) / blocks;
      for (const dx of [-0.5, 0.5]) {
        counterSockets.push(c + dx * FRAME_STEP_MM);
        addWall(ctx, room, wall, c + dx * FRAME_STEP_MM, sockH, { kind: 'socket', purpose: 'Над столешницей (с крышкой)', group: 'sockets', appliance: 'countertop', source: 'практика монтажа: 1100 мм от пола' });
      }
    }
  }
  // Отдельный холодильник или колонна — столешницы нет, розетки над ней не нужны.
  const hasCounter = items.length === 0 || items.some((i) => ['sink', 'hob', 'dishwasher', 'washer', 'cabinet'].includes(i.kind));
  if (hasCounter && counterSockets.length < 4) {
    ctx.warnings.push({ room: room.id, text: `Над столешницей только ${counterSockets.length} розетки — добавьте блоки в свободных участках (практика: блоки по 2–3, норма для кухни — не меньше 4)` });
  }
  // Подсветка рабочей зоны и её выключатель — в рабочей зоне между мойкой и плитой.
  if (!ctx.brief.lighting.cookingLight) return;
  const g = lightGroup(ctx, room, 'cooking', 'Подсветка рабочей зоны', 40);
  addWall(ctx, room, wall, start + 200, top + 600 + 50, { kind: 'cable-outlet', purpose: 'Подсветка рабочей зоны (под верхними шкафами)', group: 'light', lightGroup: g, assumption: true });
  const sink = items.find((i) => i.kind === 'sink');
  const hob = items.find((i) => i.kind === 'hob');
  let swPos = sink && hob ? (at(sink.fromMm, sink.widthMm) + at(hob.fromMm, hob.widthMm)) / 2 : start + f.widthMm / 2;
  // Если на этом месте блок розеток — выключатель продолжает блок.
  const near = counterSockets.filter((x) => Math.abs(x - swPos) < FRAME_STEP_MM * 1.5);
  if (near.length > 0) swPos = Math.max(...near) + FRAME_STEP_MM;
  addWall(ctx, room, wall, swPos, sockH, { kind: 'switch', purpose: 'Подсветка рабочей зоны', group: 'none', lightGroup: g, source: 'практика монтажа: в самой рабочей зоне' });
}

function subtract(range: [number, number], cuts: [number, number][]): [number, number][] {
  let parts: [number, number][] = [range];
  for (const [ca, cb] of cuts) {
    parts = parts.flatMap(([a, b]) => {
      if (cb <= a || ca >= b) return [[a, b] as [number, number]];
      const out: [number, number][] = [];
      if (ca > a) out.push([a, ca]);
      if (cb < b) out.push([cb, b]);
      return out;
    });
  }
  return parts;
}

// ---------------------------------------------------------------- прочие правила

const LIGHT_NAMES: Record<LightKind, string> = {
  ceiling: 'Потолочный светильник', spot: 'Точечный светильник', pendant: 'Подвес', wall: 'Бра', strip: 'Светодиодная лента (блок питания)',
};
const LIGHT_W: Record<LightKind, number> = { ceiling: 60, spot: 7, pendant: 40, wall: 30, strip: 50 };

const MANUAL_GROUP_NAMES: Record<string, string> = { main: 'Основной свет', spots: 'Точечный свет' };

/** Ручные светильники помещения; возвращает ключи групп, которые они заняли (main, spots, accent…). */
function placeManualLights(ctx: Ctx, room: Room): Set<string> {
  const list = (ctx.plan.lights ?? []).filter((l) => l.room === room.id);
  const used = new Set<string>();
  for (const l of list) {
    const groupKey = l.group ?? (l.kind === 'wall' || l.kind === 'strip' ? 'accent' : 'main');
    used.add(groupKey);
    const g = lightGroup(ctx, room, groupKey, MANUAL_GROUP_NAMES[groupKey] ?? 'Подсветка', LIGHT_W[l.kind]);
    const base = { purpose: LIGHT_NAMES[l.kind], group: 'light' as PowerGroup, lightGroup: g, lightId: l.id, lightKind: l.kind, source: 'задано вручную' };
    if (l.kind === 'wall' || l.kind === 'strip') {
      const hit = wallOfPoint(room, l.at, 1500);
      if (!hit) continue;
      const h = l.heightMm ?? (l.kind === 'wall' ? 1700 : ceilingOf(ctx.plan, room) - 100);
      addWall(ctx, room, hit.wall, hit.posMm, h, { ...base, kind: l.kind === 'wall' ? 'lamp-outlet' : 'cable-outlet' });
    } else {
      add(ctx, { room: room.id, kind: 'ceiling-light', ceiling: l.at, ...base });
    }
  }
  return used;
}

/** Точечные по сетке: шаг ~1,2 м, от стен 0,5 м; в узком помещении — один ряд по оси. */
export function spotGrid(polygon: Pt[]): Pt[] {
  const poly = normalizePolygon(polygon);
  const xs = poly.map((q) => q.x);
  const ys = poly.map((q) => q.y);
  const axis = (lo: number, hi: number): number[] => {
    const span = hi - lo - 2 * SPOT_MARGIN;
    const n = span <= 0 ? 1 : Math.round(span / SPOT_STEP) + 1;
    if (n === 1) return [(lo + hi) / 2];
    return Array.from({ length: n }, (_, i) => lo + SPOT_MARGIN + (i * span) / (n - 1));
  };
  const res: Pt[] = [];
  for (const y of axis(Math.min(...ys), Math.max(...ys))) {
    for (const x of axis(Math.min(...xs), Math.max(...xs))) {
      const q = { x: Math.round(x / 10) * 10, y: Math.round(y / 10) * 10 };
      if (pointInPolygon(q, poly) && distanceToWalls(q, poly) >= 300) res.push(q);
    }
  }
  return res.length ? res : [nearestInside(centroid(poly), poly, 300)];
}
const SPOT_STEP = 1200;
const SPOT_MARGIN = 500;

function placeCeilingLight(ctx: Ctx, room: Room): void {
  const manual = placeManualLights(ctx, room);
  const poly = normalizePolygon(room.polygon);
  const mode = ctx.brief.lighting.main;
  // «Люстра + точечные» — два сценария в жилых комнатах; в прихожей и санузлах достаточно точечных.
  const chandelier = mode === 'chandelier' || (mode === 'both' && LIVING.includes(room.type));
  const spots = mode !== 'chandelier';
  if (chandelier) {
    const g = lightGroup(ctx, room, 'main', 'Основной свет', room.type === 'living' ? 150 : 80);
    if (!manual.has('main')) add(ctx, { room: room.id, kind: 'ceiling-light', ceiling: nearestInside(centroid(poly), poly, 500), purpose: 'Основной свет', group: 'light', lightGroup: g, lightKind: 'ceiling', autoLight: true, source: 'практика монтажа: ≥ 500 лк, 4000 K' });
  }
  if (mode === 'spots' && LIVING.includes(room.type) && !ctx.warnings.some((w) => w.text.startsWith('Только точечные'))) {
    ctx.warnings.push({ room: room.id, level: 'info', text: 'Только точечные как основной свет практика не советует: равномерных 500 лк от них не получить. Лучше люстра, трек или световые линии, а точечные — вторым сценарием.' });
  }
  if (spots) {
    const key = chandelier ? 'spots' : 'main';
    const grid = manual.has(key) ? [] : spotGrid(poly);
    const g = lightGroup(ctx, room, key, chandelier ? 'Точечный свет' : 'Основной свет', Math.max(1, grid.length) * LIGHT_W.spot);
    for (const at of grid) add(ctx, { room: room.id, kind: 'ceiling-light', ceiling: at, purpose: 'Точечный светильник', group: 'light', lightGroup: g, lightKind: 'spot', autoLight: true, source: 'практика монтажа: шаг ~1,2 м, 0,5 м от стен', assumption: true });
  }
  // Основная группа нужна всегда: к ней привязаны выключатели у входа, у кровати и дивана.
  lightGroup(ctx, room, 'main', 'Основной свет', 80);
  placeCornice(ctx, room);
  if (WET.includes(room.type) && room.type !== 'laundry') {
    const walls = roomWalls(room);
    const w = walls[0]!;
    addWall(ctx, room, w, w.lengthMm - 300, ceilingOf(ctx.plan, room) - 200, { kind: 'cable-outlet', purpose: 'Вытяжной вентилятор', group: 'light', lightGroup: `${room.id}:fan`, source: 'практика монтажа', assumption: true });
  }
}

/** Лента по периметру потолка: вывод под блок питания под потолком у угла длинной глухой стены. */
function placeCornice(ctx: Ctx, room: Room): void {
  const accent = ctx.brief.lighting.accent;
  const rooms: RoomType[] = accent === 'living' ? ['living'] : accent === 'all' ? ['living', 'bedroom', 'kids', 'office'] : [];
  if (!rooms.includes(room.type)) return;
  const openings = roomOpenings(ctx.plan, room);
  const free = (w: Wall) => !(openings.get(w.index) ?? []).some((o) => o.fromMm < 700);
  const walls = [...roomWalls(room)].sort((a, b) => b.lengthMm - a.lengthMm);
  const wall = walls.find(free) ?? walls[0]!;
  const powerW = Math.round((perimeterMm(normalizePolygon(room.polygon)) / 1000) * 10);
  const g = lightGroup(ctx, room, 'cornice', 'Подсветка потолка (лента)', powerW);
  addWall(ctx, room, wall, 300, ceilingOf(ctx.plan, room) - 100, {
    kind: 'cable-outlet', purpose: 'Лента в карнизе: блок питания', group: 'light', lightGroup: g, source: 'практика монтажа: блок питания в доступном месте', assumption: true,
  });
}

function placeReveals(ctx: Ctx, room: Room): void {
  if (!LIVING.includes(room.type) || !ctx.brief.comfort.windowReveals) return;
  const openings = roomOpenings(ctx.plan, room);
  for (const wall of roomWalls(room)) {
    for (const o of openings.get(wall.index) ?? []) {
      if (o.kind !== 'window') continue;
      const desk = ctx.plan.furniture.find((f) => f.room === room.id && f.type === 'desk');
      // Розетка в откосе: со стороны стола, если он рядом, иначе справа.
      let side: 'left' | 'right' = 'right';
      if (desk) {
        const dw = furnitureWall(room, desk);
        const deskPos = dw.index === wall.index ? desk.centerMm : undefined;
        if (deskPos !== undefined) side = deskPos < o.fromMm ? 'left' : 'right';
      }
      const pos = side === 'left' ? o.fromMm : o.toMm;
      add(ctx, {
        room: room.id, kind: 'socket', wall: wall.index, wallLetter: wall.letter, posMm: Math.round(pos),
        reveal: { window: o.id, side, fromSillMm: 150 }, dRef: 'подоконник', dMm: 150,
        purpose: room.type === 'kitchen' ? 'Розетка в откосе (чайник на подоконнике)' : 'Розетка в откосе (телефон, увлажнитель, гирлянда)',
        group: 'sockets', appliance: 'window-reveal', source: 'практика монтажа', assumption: true,
      });
      if (desk && furnitureWall(room, desk).index === wall.index && Math.min(Math.abs(desk.centerMm - o.fromMm), Math.abs(desk.centerMm - o.toMm)) < 1500) {
        add(ctx, {
          room: room.id, kind: 'pass-switch', wall: wall.index, wallLetter: wall.letter, posMm: Math.round(pos),
          reveal: { window: o.id, side, fromSillMm: 250 }, dRef: 'подоконник', dMm: 250,
          purpose: 'Основной свет — из-за стола, в откосе', group: 'none', lightGroup: `${room.id}:main`,
          source: 'практика монтажа', assumption: true,
        });
      }
    }
  }
}

function placeHall(ctx: Ctx, room: Room): void {
  if (room.type !== 'hall' && room.type !== 'corridor') return;
  const openings = roomOpenings(ctx.plan, room);
  for (const wall of roomWalls(room)) {
    for (const o of openings.get(wall.index) ?? []) {
      if (o.kind !== 'door' || !o.door!.entrance) continue;
      const sides = doorSides(ctx.plan, room, o);
      const s = sides.latch === 'to' ? 1 : -1;
      const base = (sides.latch === 'to' ? o.toMm : o.fromMm) + s * (RULES.switchFromOpening + 3 * FRAME_STEP_MM + 300);
      const a = ctx.brief.appliances;
      if (a.videoIntercom) {
        addWall(ctx, room, wall, base, eyeLevel(ctx.plan.residentHeightCm), { kind: 'intercom', purpose: 'Видеодомофон: питание + 2 витые пары', group: 'lowvoltage', appliance: 'intercom', source: 'практика монтажа' });
      }
      // Низкие розетки у входа — блоком под выключателями.
      const low: [boolean, string, string][] = [
        [a.shoeDryer, 'Сушилка для обуви', 'shoe-dryer'],
        [a.scooter, 'Зарядка самоката / велосипеда', 'scooter'],
      ];
      let k = 0;
      for (const [on, purpose, app] of low) {
        if (!on) continue;
        addWall(ctx, room, wall, (sides.latch === 'to' ? o.toMm : o.fromMm) + s * (RULES.switchFromOpening + k++ * FRAME_STEP_MM), 300, { kind: 'socket', purpose, group: 'sockets', appliance: app, assumption: true });
      }
    }
  }
  // Розетки для пылесоса — в точке холла, ближайшей к центру квартиры.
  const all = ctx.plan.rooms.flatMap((r) => normalizePolygon(r.polygon));
  const center = { x: all.reduce((s, p) => s + p.x, 0) / all.length, y: all.reduce((s, p) => s + p.y, 0) / all.length };
  let best: { wall: Wall; pos: number; d: number } | undefined;
  for (const wall of roomWalls(room)) {
    for (const [a, b] of freeSegments(ctx, room, wall)) {
      if (b - a < 300) continue;
      const pos = Math.min(Math.max(((center.x - wall.a.x) * wall.dir.x + (center.y - wall.a.y) * wall.dir.y), a + 100), b - 100);
      const p = wallPoint(wall, pos);
      const d = Math.hypot(p.x - center.x, p.y - center.y);
      if (!best || d < best.d) best = { wall, pos, d };
    }
  }
  if (best) {
    for (const dx of [-0.5, 0.5]) {
      addWall(ctx, room, best.wall, best.pos + dx * FRAME_STEP_MM, 300, { kind: 'socket', purpose: 'Пылесос (шнура хватает на всю квартиру)', group: 'sockets', appliance: 'vacuum', source: 'практика монтажа' });
    }
    if (ctx.brief.appliances.robotVacuum) {
      const pos = best.pos + 600 < best.wall.lengthMm - 300 ? best.pos + 600 : best.pos - 600;
      addWall(ctx, room, best.wall, pos, 150, { kind: 'socket', purpose: 'База робота-пылесоса (50 см по бокам, 1 м спереди свободно)', group: 'sockets', appliance: 'robot-vacuum', source: 'каталог: 100–200 мм' });
    }
  }
  // Шкаф прихожей: станция вертикального пылесоса и гладильная зона.
  const ward = ctx.plan.furniture.find((f) => f.room === room.id && f.type === 'wardrobe');
  const a = ctx.brief.appliances;
  if (ward && (a.stickVacuum || a.ironing)) {
    const w = furnitureWall(room, ward);
    const x = ward.centerMm + ward.widthMm / 2 - 300;
    if (a.stickVacuum) addWall(ctx, room, w, x, 1100, { kind: 'socket', purpose: 'Станция вертикального пылесоса (в шкафу)', group: 'sockets', appliance: 'stick-vacuum', assumption: true });
    if (a.ironing) addWall(ctx, room, w, x - FRAME_STEP_MM * (a.stickVacuum ? 1 : 0), a.stickVacuum ? 1100 : 1000, { kind: 'socket', purpose: 'Утюг / отпариватель', group: 'sockets', appliance: 'iron', assumption: true });
  } else if (a.stickVacuum || a.ironing) {
    ctx.warnings.push({ room: room.id, text: 'Станция пылесоса и гладильная зона ставятся в шкаф прихожей — добавьте шкаф', level: 'info' });
  }
}

/** Дежурный свет: низкая подсветка в прихожей и коридорах, в санузлах — сверху; одной клавишей. */
function placeNightLight(ctx: Ctx): void {
  if (!ctx.brief.lighting.nightLight) return;
  const hall = ctx.plan.rooms.find((r) => r.type === 'hall') ?? ctx.plan.rooms.find((r) => r.type === 'corridor');
  if (!hall) return;
  const g = lightGroup(ctx, hall, 'duty', 'Дежурный свет', 20);
  for (const room of ctx.plan.rooms) {
    const isPath = room.type === 'hall' || room.type === 'corridor';
    const isWet = WET.includes(room.type);
    if (!isPath && !isWet) continue;
    const walls = roomWalls(room)
      .map((w) => ({ w, segs: freeSegments(ctx, room, w).filter(([a, b]) => b - a >= 300) }))
      .filter((x) => x.segs.length > 0)
      .sort((p, q) => q.w.lengthMm - p.w.lengthMm);
    const target = walls[0];
    if (!target) continue;
    const [a, b] = target.segs.sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0]!;
    const h = isWet ? ceilingOf(ctx.plan, room) - 300 : 300;
    addWall(ctx, room, target.w, (a + b) / 2, h, {
      kind: 'cable-outlet', purpose: isWet ? 'Дежурный свет (в санузле — сверху)' : 'Дежурный свет (низко, светит в пол)',
      group: 'light', lightGroup: g, source: 'Энерголикбез', assumption: true,
    });
  }
}

/** Климат и шторы по анкете помещения: бризер, увлажнитель, электрокарниз. */
function placeClimate(ctx: Ctx, room: Room): void {
  if (!room.breather && !room.humidifier && !room.curtains) return;
  const ops = roomOpenings(ctx.plan, room);
  for (const wall of roomWalls(room)) {
    const win = (ops.get(wall.index) ?? []).find((o) => o.kind === 'window');
    if (!win) continue;
    const ceiling = ceilingOf(ctx.plan, room);
    if (room.curtains) {
      addWall(ctx, room, wall, win.fromMm - 150, ceiling - 100, { kind: 'cable-outlet', purpose: 'Электрокарниз', group: 'sockets', appliance: 'curtains', source: 'каталог: под потолком у края карниза', assumption: true });
    }
    if (room.breather) {
      addWall(ctx, room, wall, win.fromMm - 450, 1600, { kind: 'cable-outlet', purpose: 'Бризер (у наружной стены)', group: 'sockets', appliance: 'breather', assumption: true });
    }
    if (room.humidifier) {
      addWall(ctx, room, wall, win.toMm + 300, 300, { kind: 'socket', purpose: 'Увлажнитель / очиститель воздуха', group: 'sockets', appliance: 'humidifier', assumption: true });
    }
    return;
  }
  ctx.warnings.push({ room: room.id, text: 'Бризер, увлажнитель и электрокарниз ставятся у окна — в помещении нет окна', level: 'warn' });
}

/** Мультирум: вывод под колонку и витая пара в санузле и на кухне. */
function placeMultiroom(ctx: Ctx, room: Room): void {
  if (!ctx.brief.appliances.multiroom || !(['bathroom', 'kitchen'] as RoomType[]).includes(room.type)) return;
  const w = roomWalls(room).sort((a, b) => b.lengthMm - a.lengthMm)[0]!;
  const h = ceilingOf(ctx.plan, room) - 200;
  addWall(ctx, room, w, 400, h, { kind: 'cable-outlet', purpose: 'Колонка мультирум', group: 'sockets', appliance: 'multiroom', source: 'практика монтажа', assumption: true });
  addWall(ctx, room, w, 400 + FRAME_STEP_MM, h, { kind: 'utp', purpose: 'Витая пара к колонке', group: 'lowvoltage', source: 'практика монтажа', assumption: true });
}

/** Резерв под будущий ТВ в спальнях и детских без ТВ — под обоями. */
function placeReserveTv(ctx: Ctx, room: Room): void {
  if (ctx.brief.household.horizon !== 'long' || !(['bedroom', 'kids'] as RoomType[]).includes(room.type)) return;
  if (ctx.plan.furniture.some((f) => f.room === room.id && f.type === 'tv')) return;
  const walls = roomWalls(room);
  const bed = ctx.plan.furniture.find((f) => f.room === room.id && f.type === 'bed');
  let wall = walls.slice().sort((a, b) => b.lengthMm - a.lengthMm)[0]!;
  let pos = wall.lengthMm / 2;
  if (bed) {
    // Стена напротив изголовья: нормаль смотрит навстречу, а ось кровати попадает на стену.
    const bw = furnitureWall(room, bed);
    const axis = wallPoint(bw, bed.centerMm, 0);
    for (const w of walls) {
      if (w.inward.x * bw.inward.x + w.inward.y * bw.inward.y > -0.99) continue;
      const t = (axis.x - w.a.x) * w.dir.x + (axis.y - w.a.y) * w.dir.y;
      if (t > 300 && t < w.lengthMm - 300) { wall = w; pos = t; break; }
    }
  }
  const free = freeSegments(ctx, room, wall).find(([a, b]) => pos >= a + 150 && pos <= b - 150);
  if (!free) return;
  const kinds: PointKind[] = ['socket', 'socket', 'tv', 'utp'];
  kinds.forEach((kind, i) => addWall(ctx, room, wall, pos + (i - 1.5) * FRAME_STEP_MM, 1200, {
    kind, purpose: 'Резерв под ТВ: скрыто под обоями', group: kind === 'socket' ? 'sockets' : 'lowvoltage',
    appliance: kind === 'socket' ? 'tv' : undefined, source: 'практика монтажа: альтернативные расстановки', assumption: true,
  }));
}

/** Свободные участки стены: без проёмов, зоны открывания дверей, высокой мебели; 150 мм от углов. */
function freeSegments(ctx: Ctx, room: Room, wall: Wall): [number, number][] {
  const cuts: [number, number][] = [[0, 150], [wall.lengthMm - 150, wall.lengthMm]];
  for (const o of roomOpenings(ctx.plan, room).get(wall.index) ?? []) {
    cuts.push([o.fromMm - 100, o.toMm + 100]);
    if (o.kind === 'door') {
      const sides = doorSides(ctx.plan, room, o);
      if (sides.leafZone) cuts.push(sides.leafZone);
      // Блок выключателей у притвора.
      const side = switchSide(wall, o, sides.latch, 2);
      const base = side === 'to' ? o.toMm : o.fromMm;
      cuts.push(side === 'to' ? [base, base + 450] : [base - 450, base]);
    }
  }
  for (const f of ctx.plan.furniture) {
    if (f.room !== room.id || furnitureWall(room, f).index !== wall.index) continue;
    if (['wardrobe', 'kitchen', 'bath', 'shower', 'washer', 'bed', 'sofa', 'tv', 'desk', 'sink-mirror', 'toilet', 'panel'].includes(f.type)) {
      cuts.push([f.centerMm - f.widthMm / 2 - 100, f.centerMm + f.widthMm / 2 + 100]);
    }
  }
  return subtract([0, wall.lengthMm], cuts);
}

/** Минимум розеток: в жилых комнатах — 1 на каждые полные и неполные 4 м периметра (СП 31-110 / СП 256 — сверить). */
function fillSockets(ctx: Ctx, room: Room): void {
  if (!['living', 'bedroom', 'kids', 'office'].includes(room.type)) return;
  const need = Math.ceil(perimeterMm(normalizePolygon(room.polygon)) / 4000);
  const have = () => ctx.points.filter((p) => p.room === room.id && (p.kind === 'socket' || p.kind === 'usb-socket') && !p.reveal).length;
  // Каждая стена без розеток получает розетку, пока не набран минимум или стены не кончились.
  const walls = roomWalls(room)
    .map((w) => ({ w, segs: freeSegments(ctx, room, w).filter(([a, b]) => b - a >= 300) }))
    .filter((x) => x.segs.length > 0)
    .sort((a, b) => Math.max(...b.segs.map(([p, q]) => q - p)) - Math.max(...a.segs.map(([p, q]) => q - p)));
  for (const { w, segs } of walls) {
    const hasOnWall = ctx.points.some((p) => p.room === room.id && p.wall === w.index && (p.kind === 'socket' || p.kind === 'usb-socket'));
    const longest = Math.max(...segs.map(([p, q]) => q - p));
    if (have() >= need && (hasOnWall || longest < 1000)) continue;
    const [a, b] = segs.sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0]!;
    addWall(ctx, room, w, (a + b) / 2, 300, { kind: 'socket', purpose: 'Розетка общего назначения', group: 'sockets', source: 'СП: 1 розетка на 4 м периметра (сверить); 300 мм' });
  }
  if (have() < need) ctx.warnings.push({ room: room.id, text: `Розеток ${have()} при минимуме ${need} — не хватило свободных стен` });
}

function placeAc(ctx: Ctx, room: Room): void {
  if (!room.ac) return;
  if (ctx.points.some((p) => p.room === room.id && p.group === 'ac')) return;
  const openings = roomOpenings(ctx.plan, room);
  for (const wall of roomWalls(room)) {
    const win = (openings.get(wall.index) ?? []).find((o) => o.kind === 'window');
    if (!win) continue;
    const pos = win.toMm + 400 < wall.lengthMm - 300 ? win.toMm + 400 : win.fromMm - 400;
    addWall(ctx, room, wall, pos, ceilingOf(ctx.plan, room) - 150, {
      kind: 'cable-outlet', purpose: 'Кондиционер (вывод сбоку от блока)', group: 'ac', appliance: 'ac', source: 'каталог: 10–15 см ниже потолка', assumption: true,
    });
    return;
  }
}

/** Зоны санузла: розетки не ближе 600 мм от ванны/душа (зона 2, ГОСТ Р 50571.7.701). */
function checkWetZones(ctx: Ctx, room: Room): void {
  if (!WET.includes(room.type)) return;
  const tubs = ctx.plan.furniture.filter((f) => f.room === room.id && (f.type === 'bath' || f.type === 'shower'));
  for (const t of tubs) {
    const w = furnitureWall(room, t);
    const corners = furnitureCorners(w, t);
    const minX = Math.min(...corners.map((p) => p.x)) - 600;
    const maxX = Math.max(...corners.map((p) => p.x)) + 600;
    const minY = Math.min(...corners.map((p) => p.y)) - 600;
    const maxY = Math.max(...corners.map((p) => p.y)) + 600;
    for (const p of ctx.points) {
      if (p.room !== room.id || p.wall === undefined || !['socket', 'socket-ip44', 'switch'].includes(p.kind)) continue;
      const pw = roomWalls(room)[p.wall]!;
      const xy = wallPoint(pw, p.posMm!, 0);
      if (xy.x > minX && xy.x < maxX && xy.y > minY && xy.y < maxY && (p.heightMm ?? 0) < 2250) {
        ctx.warnings.push({ room: room.id, text: `${p.id} (${p.purpose}) ближе 600 мм к ${t.type === 'bath' ? 'ванне' : 'душу'} — зоны 0–2, перенесите (ГОСТ Р 50571.7.701)` });
      }
    }
  }
}

/** Координата «Д»: от ближайшего угла или откоса проёма. */
function assignD(ctx: Ctx): void {
  for (const p of ctx.points) {
    if (p.wall === undefined || p.reveal || p.posMm === undefined) continue;
    const room = roomById(ctx.plan, p.room);
    const wall = roomWalls(room)[p.wall]!;
    const cands: { ref: string; d: number }[] = [
      { ref: `угла ${wall.letter}`, d: p.posMm },
      { ref: `угла ${wall.endLetter}`, d: wall.lengthMm - p.posMm },
    ];
    for (const o of roomOpenings(ctx.plan, room).get(wall.index) ?? []) {
      const what = o.kind === 'door' ? `откоса ${o.id}` : `откоса окна ${o.id}`;
      if (p.posMm <= o.fromMm) cands.push({ ref: what, d: o.fromMm - p.posMm });
      if (p.posMm >= o.toMm) cands.push({ ref: what, d: p.posMm - o.toMm });
    }
    const best = cands.reduce((a, b) => (b.d < a.d ? b : a));
    p.dRef = best.ref;
    p.dMm = Math.round(best.d);
  }
}

// ---------------------------------------------------------------- главный вход

export function placePoints(plan: Plan): Placement {
  const ctx: Ctx = { plan, brief: resolveBrief(plan.brief), points: [], lightGroups: [], warnings: [], counters: new Map() };
  for (const room of plan.rooms) placeCeilingLight(ctx, room);

  const controls = doorControls(ctx);
  const extra: ControlPoint[] = [];
  for (const f of plan.furniture) {
    // Мебель удалённого помещения не ломает расчёт — просто пропускаем её.
    const room = plan.rooms.find((r) => r.id === f.room);
    if (room) placeFurniture(ctx, room, f, extra);
  }

  // Откосы до подсчёта точек управления: выключатель в откосе у стола — ещё одна точка основного света.
  for (const room of plan.rooms) placeReveals(ctx, room);
  const revealSwitches = ctx.points.filter((p) => p.reveal && p.kind === 'pass-switch');

  // Группы света без выключателя (подвес над столом и т.п.) — клавиша в блоке у входа в помещение.
  // Подсветку шкафа не трогаем: обычно она от датчика двери.
  for (const g of ctx.lightGroups) {
    if (g.id.endsWith(':main') || g.id.endsWith(':fan') || g.id.includes(':wardrobe')) continue;
    if (controls.some((c) => c.lightGroup === g.id)) continue;
    const hasSwitch = ctx.points.some((p) => p.lightGroup === g.id && /switch/.test(p.kind));
    if (hasSwitch) continue;
    const entry = controls.find((c) => c.room.id === g.room && c.lightGroup === `${g.room}:main`);
    if (entry) controls.push({ ...entry, order: entry.order + 0.5, lightGroup: g.id, label: g.name, thermostatFor: undefined });
    else ctx.warnings.push({ room: g.room, text: `${g.name}: нет места для выключателя у входа` });
  }

  // Типы выключателей по числу точек управления каждой группой: 2 проходных + (N−2) перекрёстных.
  const count = placeDoorBlocks(ctx, controls);
  for (const e of extra) count.set(e.lightGroup, (count.get(e.lightGroup) ?? 0) + 1);
  for (const r of revealSwitches) count.set(r.lightGroup!, (count.get(r.lightGroup!) ?? 0) + 1);
  const kinds = new Map<string, PointKind[]>();
  for (const [g, n] of count) kinds.set(g, multiPointSwitches(n));
  // Точки у мебели и в откосах уже стоят — снимаем для них типы с конца очереди.
  const furnitureSwitches = ctx.points.filter((p) => (p.kind === 'pass-switch') && p.lightGroup);
  for (const p of furnitureSwitches) {
    const q = kinds.get(p.lightGroup!)!;
    p.kind = q.pop() ?? 'switch';
  }
  emitDoorBlocks(ctx, controls, kinds);

  for (const room of plan.rooms) {
    placeClimate(ctx, room);
    placeMultiroom(ctx, room);
    placeReserveTv(ctx, room);
  }
  for (const room of plan.rooms) {
    placeHall(ctx, room);
    placeAc(ctx, room);
    fillSockets(ctx, room);
    checkWetZones(ctx, room);
  }
  placeNightLight(ctx);
  assignD(ctx);
  // Помещение без двери или прохода — ошибка планировки: выключатель у входа поставить некуда.
  for (const r of roomConnectivity(plan).unreachable) {
    ctx.warnings.push({ room: r.id, text: 'Нет двери или прохода: помещение не связано с остальными — добавьте проём (инструмент «Дверь») или поставьте дверь на его стену' });
  }
  return { points: ctx.points, lightGroups: ctx.lightGroups, warnings: ctx.warnings };
}

export type { Door };
