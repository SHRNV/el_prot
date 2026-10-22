// Анкета заказчика: состав семьи, техника, климат, сценарии света, комфорт и безопасность.
// Ответы меняют расстановку точек и состав щита. Значения по умолчанию — практика монтажа
// (docs/PRACTICE.md), поэтому план без анкеты получается по типовым рекомендациям.

export interface Brief {
  household: {
    adults: number;
    kids: number;
    /** Пожилые жильцы — дежурный свет обязателен. */
    elderly: boolean;
    /** Сколько планируют жить: надолго — резервные точки под будущие сценарии. */
    horizon: 'long' | 'short';
  };
  appliances: {
    /** Плита: электрическая (варочная панель и духовка — свои линии) или газовая (розетка под электроподжиг). */
    stove: 'electric' | 'gas';
    robotVacuum: boolean;
    stickVacuum: boolean;
    dryer: boolean;
    disposer: boolean;
    roFilter: boolean;
    coffeeMachine: boolean;
    ironing: boolean;
    shoeDryer: boolean;
    scooter: boolean;
    videoIntercom: boolean;
    multiroom: boolean;
  };
  lighting: {
    /** Основной свет жилых комнат: люстра по центру, точечные по сетке или оба — двумя клавишами. */
    main: 'chandelier' | 'spots' | 'both';
    /** Подсветка: светодиодная лента по периметру потолка (в карнизе) — своя клавиша. */
    accent: 'none' | 'living' | 'all';
    /** Свет у кровати: настенные бра, настольные лампы или ничего. */
    bedside: 'wall' | 'table' | 'none';
    sofaLamps: boolean;
    mirrorLight: boolean;
    cookingLight: boolean;
    /** Дежурный свет в прихожей, коридорах и санузлах (Энерголикбез). */
    nightLight: boolean;
  };
  comfort: {
    windowReveals: boolean;
    christmasTree: boolean;
    usbSockets: boolean;
    /** Мастер-выключатель у входа: обесточить неприоритетные группы (Энерголикбез Vr1Rp7twJoo). */
    masterSwitch: boolean;
    leakProtection: boolean;
    /** УЗДП на розетки спален и детских (Энерголикбез lHZYE0FXW9o). */
    afdd: boolean;
  };
}

export const DEFAULT_BRIEF: Brief = {
  household: { adults: 2, kids: 0, elderly: false, horizon: 'long' },
  appliances: {
    stove: 'electric', robotVacuum: false, stickVacuum: false, dryer: false, disposer: true, roFilter: true, coffeeMachine: false,
    ironing: false, shoeDryer: true, scooter: false, videoIntercom: true, multiroom: false,
  },
  lighting: { main: 'chandelier', accent: 'none', bedside: 'wall', sofaLamps: true, mirrorLight: true, cookingLight: true, nightLight: false },
  comfort: { windowReveals: true, christmasTree: true, usbSockets: true, masterSwitch: false, leakProtection: true, afdd: false },
};

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };
export type BriefInput = DeepPartial<Brief>;

/** Анкета с подставленными значениями по умолчанию и следствиями (дети → УЗДП, пожилые → дежурный свет). */
export function resolveBrief(b: BriefInput | undefined): Brief {
  const r: Brief = {
    household: { ...DEFAULT_BRIEF.household, ...b?.household },
    appliances: { ...DEFAULT_BRIEF.appliances, ...b?.appliances },
    lighting: { ...DEFAULT_BRIEF.lighting, ...b?.lighting },
    comfort: { ...DEFAULT_BRIEF.comfort, ...b?.comfort },
  };
  if (b?.lighting?.nightLight === undefined && r.household.elderly) r.lighting.nightLight = true;
  if (b?.comfort?.afdd === undefined && r.household.kids > 0) r.comfort.afdd = true;
  return r;
}

export interface Question {
  path: string;
  /** base — короткая анкета; pro — только в режиме Pro. */
  level: 'base' | 'pro';
  section: 'Семья' | 'Техника' | 'Свет' | 'Комфорт и безопасность';
  label: string;
  /** Что изменится в проекте. */
  effect: string;
  type: 'bool' | 'number' | 'choice';
  choices?: { value: string; label: string }[];
}

export const QUESTIONS: Question[] = [
  { path: 'household.adults', level: 'base', section: 'Семья', label: 'Взрослых', type: 'number', effect: 'Пока справочно: попадает в исходные данные проекта.' },
  { path: 'household.kids', level: 'base', section: 'Семья', label: 'Детей', type: 'number', effect: 'Дети → УЗДП на розетки спален и детских, розетки со шторками.' },
  { path: 'household.elderly', level: 'base', section: 'Семья', label: 'Есть пожилые жильцы', type: 'bool', effect: 'Включает дежурный свет: прихожая, коридор, санузлы.' },
  {
    path: 'household.horizon', level: 'pro', section: 'Семья', label: 'Сколько планируете жить', type: 'choice',
    choices: [{ value: 'long', label: 'Надолго' }, { value: 'short', label: '3–5 лет' }],
    effect: 'Надолго → резервная ТВ-точка в спальнях и детских без ТВ: розетка, ТВ, витая пара под обоями.',
  },
  {
    path: 'appliances.stove', level: 'base', section: 'Техника', label: 'Плита', type: 'choice',
    choices: [{ value: 'electric', label: 'Электрическая (индукция, духовка)' }, { value: 'gas', label: 'Газовая' }],
    effect: 'Электрическая — отдельные линии варочной панели (6 мм², 32 А) и духовки (4 мм², 20 А); газовая — розетка под электроподжиг рядом с плитой.',
  },
  { path: 'appliances.robotVacuum', level: 'base', section: 'Техника', label: 'Робот-пылесос', type: 'bool', effect: 'База: розетка 150 мм в прихожей.' },
  { path: 'appliances.stickVacuum', level: 'pro', section: 'Техника', label: 'Вертикальный пылесос со станцией', type: 'bool', effect: 'Розетка 1100 мм в шкафу прихожей.' },
  { path: 'appliances.dryer', level: 'base', section: 'Техника', label: 'Сушильная машина', type: 'bool', effect: 'Розетка IP44 на 1300 мм над стиральной машиной (колонна).' },
  { path: 'appliances.disposer', level: 'pro', section: 'Техника', label: 'Измельчитель отходов', type: 'bool', effect: 'Розетка под мойкой.' },
  { path: 'appliances.roFilter', level: 'pro', section: 'Техника', label: 'Фильтр с помпой', type: 'bool', effect: 'Розетка под мойкой.' },
  { path: 'appliances.coffeeMachine', level: 'pro', section: 'Техника', label: 'Кофемашина на столешнице', type: 'bool', effect: 'Нагрузка кухонной группы; без новых точек.' },
  { path: 'appliances.ironing', level: 'pro', section: 'Техника', label: 'Гладильная зона / отпариватель', type: 'bool', effect: 'Розетка 1000 мм в прихожей у шкафа.' },
  { path: 'appliances.shoeDryer', level: 'pro', section: 'Техника', label: 'Сушилка для обуви', type: 'bool', effect: 'Розетка 300 мм у входной двери.' },
  { path: 'appliances.scooter', level: 'pro', section: 'Техника', label: 'Самокат / велосипед на зарядке', type: 'bool', effect: 'Розетка 300 мм в прихожей.' },
  { path: 'appliances.videoIntercom', level: 'base', section: 'Техника', label: 'Видеодомофон', type: 'bool', effect: 'Питание + 2 витые пары у входа на уровне глаз.' },
  { path: 'appliances.multiroom', level: 'pro', section: 'Техника', label: 'Музыка в санузле и на кухне (мультирум)', type: 'bool', effect: 'Вывод под колонку + витая пара.' },
  {
    path: 'lighting.main', level: 'base', section: 'Свет', label: 'Основной свет', type: 'choice',
    choices: [{ value: 'chandelier', label: 'Люстра по центру' }, { value: 'both', label: 'Люстра + точечные' }, { value: 'spots', label: 'Только точечные' }],
    effect: '«Люстра + точечные» — в жилых комнатах два сценария и две клавиши, точечные сеткой ~1,2 м и 0,5 м от стен. Только точечные практика не советует: равномерных 500 лк от них не получить.',
  },
  {
    path: 'lighting.accent', level: 'base', section: 'Свет', label: 'Подсветка потолка (лента в карнизе)', type: 'choice',
    choices: [{ value: 'none', label: 'Не нужна' }, { value: 'living', label: 'В гостиной' }, { value: 'all', label: 'В гостиной и спальнях' }],
    effect: 'Вывод под блок питания ленты под потолком и своя клавиша у входа.',
  },
  {
    path: 'lighting.bedside', level: 'base', section: 'Свет', label: 'Свет у кровати', type: 'choice',
    choices: [{ value: 'wall', label: 'Бра на стене' }, { value: 'table', label: 'Лампы на тумбах' }, { value: 'none', label: 'Не нужен' }],
    effect: 'Бра → выводы на 1000 мм и свои выключатели; лампы → только розетки на тумбах.',
  },
  { path: 'lighting.sofaLamps', level: 'base', section: 'Свет', label: 'Светильники над диваном', type: 'bool', effect: 'Два вывода и свой выключатель.' },
  { path: 'lighting.mirrorLight', level: 'pro', section: 'Свет', label: 'Подсветка зеркал', type: 'bool', effect: 'Вывод за зеркалом и выключатель рядом.' },
  { path: 'lighting.cookingLight', level: 'pro', section: 'Свет', label: 'Подсветка рабочей зоны кухни', type: 'bool', effect: 'Вывод под верхними шкафами, выключатель в рабочей зоне.' },
  { path: 'lighting.nightLight', level: 'base', section: 'Свет', label: 'Дежурный свет (ночью до туалета)', type: 'bool', effect: 'Низкая подсветка в прихожей, коридоре и санузлах — одной клавишей у входа.' },
  { path: 'comfort.windowReveals', level: 'base', section: 'Комфорт и безопасность', label: 'Розетки в оконных откосах', type: 'bool', effect: 'По розетке в откос; у стола — ещё выключатель основного света.' },
  { path: 'comfort.christmasTree', level: 'base', section: 'Комфорт и безопасность', label: 'Ёлка у ТВ-зоны', type: 'bool', effect: 'По 2 розетки слева и справа от ТВ в гостиной.' },
  { path: 'comfort.usbSockets', level: 'pro', section: 'Комфорт и безопасность', label: 'Розетки с USB у кроватей', type: 'bool', effect: 'Одна из двух розеток над тумбой — с USB.' },
  { path: 'comfort.masterSwitch', level: 'pro', section: 'Комфорт и безопасность', label: 'Мастер-выключатель у входа', type: 'bool', effect: 'Клавиша у входа + импульсное реле в щите: уходя, обесточить всё, кроме холодильника и роутера.' },
  { path: 'comfort.leakProtection', level: 'base', section: 'Комфорт и безопасность', label: 'Защита от протечек', type: 'bool', effect: 'Розетка в сантехшкафу санузла.' },
  { path: 'comfort.afdd', level: 'pro', section: 'Комфорт и безопасность', label: 'УЗДП на спальни и детские', type: 'bool', effect: 'Устройство защиты от дуги на розеточные группы спален и детских.' },
];

export function getAt(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], obj);
}

export function setAt<T>(obj: T, path: string, value: unknown): T {
  const next = structuredClone(obj) as Record<string, unknown>;
  const keys = path.split('.');
  let cur = next;
  for (const k of keys.slice(0, -1)) {
    cur[k] = { ...(cur[k] as Record<string, unknown> | undefined) };
    cur = cur[k] as Record<string, unknown>;
  }
  cur[keys[keys.length - 1]!] = value;
  return next as T;
}

/** Ответы анкеты строками — для листа «Общие данные». */
export function briefSummary(b: Brief): string[] {
  return QUESTIONS.map((q) => {
    const v = getAt(b, q.path);
    const val = q.type === 'bool' ? (v ? 'да' : 'нет') : q.type === 'choice' ? q.choices!.find((c) => c.value === v)?.label ?? String(v) : String(v);
    return `${q.label}: ${val}`;
  });
}
