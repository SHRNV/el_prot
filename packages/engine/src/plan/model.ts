// Модель планировки. Все размеры — мм. Ось X вправо, ось Y вниз (как на экране и на листе),
// начало — левый верхний угол плана.
//
// Помещение — многоугольник по чистовым поверхностям стен. Стена помещения — ребро многоугольника.
// Проёмы и мебель привязываются к стенам. Высоты — от чистового пола.

import type { RoomType } from '../catalog/appliances.js';
import type { BriefInput } from './brief.js';

export interface Pt {
  x: number;
  y: number;
}

export interface Room {
  id: string;
  name: string;
  type: RoomType;
  /** Вершины по чистовым поверхностям стен, в любом порядке обхода. */
  polygon: Pt[];
  /** Высота до чистового потолка, мм. По умолчанию — из плана. */
  ceilingMm?: number;
  /** Нужен ли кондиционер. */
  ac?: boolean;
  /** Тёплый пол с терморегулятором. */
  floorHeating?: boolean;
  /** Бризер (приточная вентиляция) у окна. */
  breather?: boolean;
  /** Электрокарниз. */
  curtains?: boolean;
  /** Увлажнитель / очиститель воздуха. */
  humidifier?: boolean;
}

export interface Door {
  id: string;
  /** Центр проёма — любая точка внутри толщины стены. */
  at: Pt;
  widthMm: number;
  /** Помещение, в которое открывается полотно (или откроется будущая дверь у портала). 'outside' — наружу. */
  swingInto: string;
  /**
   * Где петли, если стоять в помещении swingInto лицом к проёму.
   * Ручка — с противоположной стороны. Для портала задаётся будущая дверь.
   */
  hinge: 'left' | 'right';
  /** Портал без полотна сейчас. */
  portal?: boolean;
  /** Входная дверь квартиры или дома. */
  entrance?: boolean;
}

export interface Window {
  id: string;
  at: Pt;
  widthMm: number;
  /** Низ проёма (подоконник) от чистового пола. */
  sillMm: number;
  /** Верх проёма от чистового пола. */
  topMm: number;
}

export type FurnitureType =
  | 'bed' | 'wardrobe' | 'tv' | 'sofa' | 'desk' | 'vanity' | 'dining-table'
  | 'kitchen' | 'bath' | 'shower' | 'sink-mirror' | 'washer' | 'toilet' | 'towel-rail' | 'water-heater'
  | 'panel';

/** Мебель у стены: центр по стене (от левого угла стены, если смотреть на неё из помещения), ширина, глубина. */
export interface WallFurniture {
  id: string;
  type: FurnitureType;
  room: string;
  /** Номер стены помещения (см. roomWalls) или буква левого угла стены: 'A', 'B', … */
  wall: number | string;
  centerMm: number;
  widthMm: number;
  depthMm: number;
  /** Отступ от стены, мм (стол посреди комнаты, срисованный с плана). По умолчанию 0 — вплотную. */
  offsetMm?: number;
  heightMm?: number;
  /** Параметры конкретного типа. */
  opts?: FurnitureOpts;
}

export interface FurnitureOpts {
  /** bed: ширина матраса. */
  mattressMm?: number;
  /** bed: высокое изголовье — выключатели и розетки над тумбами. */
  highHeadboard?: boolean;
  /** tv: высота центра ТВ и верх тумбы. */
  tvCenterMm?: number;
  standTopMm?: number;
  /** kitchen: высота столешницы и элементы вдоль фронта (смещение от левого края гарнитура). */
  countertopMm?: number;
  items?: KitchenItem[];
}

export interface KitchenItem {
  kind: 'sink' | 'hob' | 'oven' | 'dishwasher' | 'washer' | 'fridge' | 'microwave-column' | 'cabinet';
  /** Начало модуля от левого края гарнитура. */
  fromMm: number;
  widthMm: number;
}

export type LightKind = 'ceiling' | 'spot' | 'pendant' | 'wall' | 'strip';

export interface PlanLight {
  id: string;
  room: string;
  /** Точка на плане; для бра и ленты — у стены (берётся ближайшая стена). */
  at: Pt;
  kind: LightKind;
  /** Группа (своя клавиша): 'main' — основной свет, иначе подсветка. По умолчанию: потолочные — main. */
  group?: string;
  /** Высота вывода для бра и ленты, мм от пола. */
  heightMm?: number;
}

export interface Plan {
  id: string;
  name: string;
  ceilingMm: number;
  rooms: Room[];
  doors: Door[];
  windows: Window[];
  furniture: WallFurniture[];
  /**
   * Светильники, поставленные вручную. Если в помещении есть ручной основной свет, автоматический
   * светильник по центру не ставится; подсветка (бра, лента) получает свою группу и клавишу.
   */
  lights?: PlanLight[];
  /** Где щит: помещение и точка. По умолчанию — у входной двери. */
  panelAt?: { room: string; at: Pt };
  /** Рост основного жильца, см — для видеодомофона и терморегуляторов. */
  residentHeightCm?: number;
  /** Анкета заказчика (см. plan/brief.ts). Без анкеты — рекомендации по умолчанию. */
  brief?: BriefInput;
}
