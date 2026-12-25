// Проект редактора: планировка + ввод + реквизиты. Хранение в браузере, импорт/экспорт JSON.

import {
  DEFAULT_SETTINGS, demoFlat, type CalcSettings, type FurnitureType, type KitchenItem, type Plan, type ProjectMeta, type RoomType,
  type SupplyInput,
} from '@el-prot/engine';

export interface Project {
  version: 1;
  plan: Plan;
  supply: SupplyInput;
  meta: ProjectMeta;
  /** Тонкие настройки расчёта (режим Pro). */
  settings: CalcSettings;
}

export type UiMode = 'base' | 'pro';
const MODE_KEY = 'el-prot:mode';

export function loadMode(): UiMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'pro' ? 'pro' : 'base';
  } catch {
    return 'base';
  }
}

export function saveMode(m: UiMode): void {
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    // Режим просто не запомнится.
  }
}

const KEY = 'el-prot:project:v1';

/** Открыто по ссылке «?demo»: показываем готовый демо-проект и не трогаем сохранённый в браузере. */
export function isDemoLink(): boolean {
  return new URLSearchParams(location.search).has('demo');
}

/** Начали свой проект — дальше обычный режим с автосохранением. */
export function leaveDemoLink(): void {
  if (isDemoLink()) history.replaceState(null, '', location.pathname);
}

export function demoProject(): Project {
  return {
    version: 1,
    plan: structuredClone(demoFlat),
    supply: { phases: 1, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4, inputBreakerA: 63 },
    meta: { code: 'ЭП-001', object: 'Квартира, демо', author: '' },
    settings: { ...DEFAULT_SETTINGS },
  };
}

export function emptyProject(): Project {
  return {
    version: 1,
    plan: { id: 'p', name: 'Новый объект', ceilingMm: 2700, residentHeightCm: 175, rooms: [], doors: [], windows: [], furniture: [] },
    supply: { phases: 1, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.6 },
    meta: { code: 'ЭП-001', object: 'Новый объект', author: '' },
    settings: { ...DEFAULT_SETTINGS },
  };
}

/** Настройки расчёта с умолчаниями; старое имя профиля практики переводится в новое. */
function withDefaults(s: Partial<CalcSettings> | undefined): CalcSettings {
  const res = { ...DEFAULT_SETTINGS, ...s };
  if ((res.profile as string) !== 'norms') res.profile = 'practice';
  return res;
}

export function loadProject(): Project {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw) as Project;
      if (p.version === 1 && p.plan?.rooms) return { ...p, settings: withDefaults(p.settings) };
    }
  } catch {
    // Хранилище недоступно (приватный режим) — начинаем с демо.
  }
  return demoProject();
}

export function saveProject(p: Project): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Не удалось сохранить — работа продолжается без автосохранения.
  }
}

export function parseProject(text: string): Project {
  const p = JSON.parse(text) as Partial<Project> & { rooms?: unknown };
  // Принимаем и голую планировку (Plan) — например, из примеров движка.
  if (p && 'rooms' in p && !p.plan) return { ...emptyProject(), plan: p as unknown as Plan };
  if (!p || p.version !== 1 || !p.plan) throw new Error('Это не файл проекта el_prot');
  return { ...(p as Project), settings: withDefaults(p.settings) };
}

export function nextId(prefix: string, used: string[]): string {
  let n = 1;
  while (used.includes(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

export const ROOM_TYPES: { value: RoomType; label: string }[] = [
  { value: 'living', label: 'Гостиная' }, { value: 'bedroom', label: 'Спальня' }, { value: 'kids', label: 'Детская' },
  { value: 'office', label: 'Кабинет' }, { value: 'kitchen', label: 'Кухня' }, { value: 'hall', label: 'Прихожая / холл' },
  { value: 'corridor', label: 'Коридор' }, { value: 'bathroom', label: 'Ванная / санузел' }, { value: 'wc', label: 'Туалет' },
  { value: 'laundry', label: 'Постирочная' }, { value: 'wardrobe', label: 'Гардеробная' }, { value: 'balcony', label: 'Лоджия / балкон' },
  { value: 'boiler', label: 'Котельная' }, { value: 'garage', label: 'Гараж' }, { value: 'sauna', label: 'Баня' },
];

export const FURNITURE: { type: FurnitureType; label: string; w: number; d: number; rooms?: RoomType[] }[] = [
  { type: 'bed', label: 'Кровать', w: 1700, d: 2100 },
  { type: 'wardrobe', label: 'Шкаф', w: 2000, d: 600 },
  { type: 'tv', label: 'ТВ + тумба', w: 1600, d: 450 },
  { type: 'sofa', label: 'Диван', w: 2000, d: 950 },
  { type: 'desk', label: 'Рабочий стол', w: 1200, d: 600 },
  { type: 'vanity', label: 'Туалетный столик', w: 900, d: 450 },
  { type: 'dining-table', label: 'Обеденный стол', w: 1200, d: 800 },
  { type: 'kitchen', label: 'Кухонный гарнитур', w: 3000, d: 600 },
  { type: 'bath', label: 'Ванна', w: 1700, d: 750 },
  { type: 'shower', label: 'Душ', w: 900, d: 900 },
  { type: 'sink-mirror', label: 'Раковина с зеркалом', w: 600, d: 500 },
  { type: 'washer', label: 'Стиральная машина', w: 600, d: 600 },
  { type: 'toilet', label: 'Унитаз', w: 400, d: 650 },
  { type: 'towel-rail', label: 'Полотенцесушитель', w: 500, d: 100 },
  { type: 'water-heater', label: 'Водонагреватель', w: 450, d: 450 },
  { type: 'panel', label: 'Щит (силовой + слаботочный)', w: 300, d: 120 },
];

export const furnitureLabel = (t: FurnitureType) => FURNITURE.find((f) => f.type === t)?.label ?? t;

export const KITCHEN_KINDS: { value: KitchenItem['kind']; label: string }[] = [
  { value: 'fridge', label: 'Холодильник' }, { value: 'sink', label: 'Мойка' }, { value: 'dishwasher', label: 'Посудомойка' }, { value: 'washer', label: 'Стиральная машина' },
  { value: 'hob', label: 'Варочная панель' }, { value: 'oven', label: 'Духовка (под варочной)' },
  { value: 'microwave-column', label: 'Колонна: духовка + СВЧ' }, { value: 'cabinet', label: 'Шкаф' },
];

export { defaultKitchenItems } from '@el-prot/engine';

/** Масштаб всего плана вокруг начала координат (поправка масштаба после распознавания). */
export function scalePlan(plan: Plan, k: number): Plan {
  const p = (q: { x: number; y: number }) => ({ x: Math.round(q.x * k), y: Math.round(q.y * k) });
  const r10 = (v: number) => Math.round((v * k) / 10) * 10;
  return {
    ...plan,
    rooms: plan.rooms.map((r) => ({ ...r, polygon: r.polygon.map(p) })),
    doors: plan.doors.map((d) => ({ ...d, at: p(d.at), widthMm: r10(d.widthMm) })),
    windows: plan.windows.map((w) => ({ ...w, at: p(w.at), widthMm: r10(w.widthMm) })),
    furniture: plan.furniture.map((f) => ({
      ...f, centerMm: Math.round(f.centerMm * k), widthMm: r10(f.widthMm), depthMm: r10(f.depthMm),
      ...(f.offsetMm ? { offsetMm: Math.round(f.offsetMm * k) } : {}),
    })),
    lights: plan.lights?.map((l) => ({ ...l, at: p(l.at) })),
    panelAt: plan.panelAt && { ...plan.panelAt, at: p(plan.panelAt.at) },
  };
}
