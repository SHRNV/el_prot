// Каталог потребителей: типовая мощность, как подключать, где ставить точку.
// Флаг forgotten — то, что чаще всего забывают при проектировании (идёт в чек-лист анкеты).
// Мощности и коэффициенты спроса — типовые значения для черновика; пользователь может их поменять.

import type { Environment, LoadInput, RcdType } from '../model.js';

export type RoomType =
  | 'hall' | 'corridor' | 'living' | 'bedroom' | 'kids' | 'office' | 'wardrobe'
  | 'kitchen' | 'bathroom' | 'wc' | 'laundry' | 'balcony'
  | 'boiler' | 'garage' | 'sauna' | 'outdoor';

export type Connection =
  | 'socket'        // обычная розетка 16 А
  | 'socket-hidden' // розетка в соседнем модуле или за техникой
  | 'terminal'      // вывод кабеля с клеммником
  | 'power-socket'; // силовая розетка 32 А

export interface Appliance {
  id: string;
  name: string;
  powerW: number;
  cosPhi: number;
  demandFactor: number;
  phases: 1 | 3;
  /** Своя линия от щита (иначе — в общую розеточную группу помещения). */
  dedicated: boolean;
  connection: Connection;
  rooms: RoomType[];
  /** Высота центра точки от чистого пола, мм. */
  heightMm?: number;
  mountNote?: string;
  environment?: Environment;
  ownRcd?: boolean;
  rcdType?: RcdType;
  inrush?: boolean;
  forgotten?: boolean;
  /** Вопрос анкеты, который включает этот потребитель. */
  question?: string;
  /** Откуда правило (норма или практика монтажа, см. docs/PRACTICE.md). */
  source?: string;
}

type Def = Omit<Appliance, 'cosPhi' | 'demandFactor' | 'phases' | 'dedicated' | 'connection'> &
  Partial<Pick<Appliance, 'cosPhi' | 'demandFactor' | 'phases' | 'dedicated' | 'connection'>>;

const a = (d: Def): Appliance => ({
  cosPhi: 1,
  demandFactor: 1,
  phases: 1,
  dedicated: false,
  connection: 'socket',
  ...d,
});

export const APPLIANCES: Appliance[] = [
  // --- Кухня ---
  a({ id: 'hob-induction', name: 'Индукционная варочная панель', powerW: 7400, cosPhi: 0.98, demandFactor: 0.65,
      dedicated: true, connection: 'terminal', rooms: ['kitchen'], heightMm: 600, ownRcd: true, rcdType: 'A',
      mountNote: 'Вывод кабеля в соседнем модуле или под столешницей, не за духовкой' }),
  a({ id: 'oven', name: 'Духовой шкаф', powerW: 3500, demandFactor: 0.8, dedicated: true, connection: 'socket-hidden',
      rooms: ['kitchen'], heightMm: 300, rcdType: 'A', mountNote: 'В соседнем модуле или в цоколе, не за духовкой' }),
  a({ id: 'dishwasher', name: 'Посудомоечная машина', powerW: 2100, cosPhi: 0.95, demandFactor: 0.7, dedicated: true,
      connection: 'socket-hidden', rooms: ['kitchen'], heightMm: 300, ownRcd: true, rcdType: 'A',
      mountNote: 'В соседнем модуле (не за машиной — не влезет вилка)' }),
  a({ id: 'fridge', name: 'Холодильник', powerW: 300, cosPhi: 0.8, demandFactor: 0.6, connection: 'socket-hidden',
      rooms: ['kitchen'], heightMm: 300, inrush: true, mountNote: 'Сбоку или в соседнем модуле; встроенный — в соседнем шкафу' }),
  a({ id: 'gas-stove', name: 'Газовая плита (электроподжиг, подсветка)', powerW: 100, demandFactor: 0.3, rooms: ['kitchen'], heightMm: 600,
      mountNote: 'Розетка в соседнем модуле, не за плитой' }),
  a({ id: 'hood', name: 'Вытяжка', powerW: 250, cosPhi: 0.9, demandFactor: 0.8, connection: 'socket-hidden',
      rooms: ['kitchen'], heightMm: 2100, mountNote: 'Над верхними шкафами или в коробе, на 10–15 см выше корпуса вытяжки' }),
  a({ id: 'microwave', name: 'Микроволновая печь', powerW: 1500, demandFactor: 0.4, rooms: ['kitchen'], heightMm: 1100,
      mountNote: 'Над столешницей или в нише шкафа' }),
  a({ id: 'kettle', name: 'Чайник', powerW: 2200, demandFactor: 0.3, rooms: ['kitchen'], heightMm: 1100,
      mountNote: 'Над столешницей: 150–200 мм от столешницы' }),
  a({ id: 'coffee', name: 'Кофемашина', powerW: 1500, demandFactor: 0.3, rooms: ['kitchen'], heightMm: 1100 }),
  a({ id: 'countertop', name: 'Мелкая техника на столешнице (блендер, тостер, мультиварка)', powerW: 1500, demandFactor: 0.3,
      rooms: ['kitchen'], heightMm: 1100, mountNote: 'Блоки по 2–3 розетки вдоль столешницы, не над мойкой и плитой' }),
  a({ id: 'disposer', name: 'Измельчитель отходов', powerW: 500, cosPhi: 0.8, demandFactor: 0.2, connection: 'socket-hidden',
      rooms: ['kitchen'], heightMm: 300, inrush: true, forgotten: true, mountNote: 'Под мойкой, + пневмокнопка на столешнице' }),
  a({ id: 'ro-filter', name: 'Фильтр обратного осмоса с помпой', powerW: 60, demandFactor: 0.5, connection: 'socket-hidden',
      rooms: ['kitchen'], heightMm: 300, forgotten: true, mountNote: 'Под мойкой, выше возможного уровня воды' }),
  a({ id: 'kitchen-led', name: 'Подсветка рабочей зоны', powerW: 60, demandFactor: 1, connection: 'terminal',
      rooms: ['kitchen'], heightMm: 2100, forgotten: true, mountNote: 'Вывод над верхними шкафами под блок питания' }),

  // --- Санузел, постирочная ---
  a({ id: 'washer', name: 'Стиральная машина', powerW: 2200, cosPhi: 0.95, demandFactor: 0.7, dedicated: true,
      rooms: ['bathroom', 'laundry', 'kitchen'], heightMm: 400, environment: 'wet', ownRcd: true, rcdType: 'A',
      mountNote: 'Сбоку от машины, вне зон 0–2, IP44 с крышкой' }),
  a({ id: 'dryer', name: 'Сушильная машина', powerW: 2500, cosPhi: 0.95, demandFactor: 0.7, dedicated: true,
      rooms: ['bathroom', 'laundry'], heightMm: 1300, environment: 'wet', ownRcd: true, rcdType: 'A',
      mountNote: 'Если сушилка стоит колонной на стиралке — розетка выше, на 1200–1400 мм', forgotten: true }),
  a({ id: 'water-heater', name: 'Накопительный водонагреватель', powerW: 2000, demandFactor: 0.8, dedicated: true,
      connection: 'terminal', rooms: ['bathroom', 'wc', 'boiler'], heightMm: 1800, environment: 'wet', ownRcd: true, rcdType: 'A',
      question: 'Будет ли бойлер?' }),
  a({ id: 'towel-rail', name: 'Электрический полотенцесушитель', powerW: 300, demandFactor: 0.8, connection: 'terminal',
      rooms: ['bathroom', 'wc'], heightMm: 600, environment: 'wet', forgotten: true,
      mountNote: 'Всегда электрический (водяные текут); скрытый вывод кабеля', source: 'практика монтажа' }),
  a({ id: 'underfloor-bath', name: 'Электрический тёплый пол', powerW: 1500, demandFactor: 0.8, dedicated: true,
      connection: 'terminal', rooms: ['bathroom', 'wc', 'kitchen', 'hall'], heightMm: 900, environment: 'wet', ownRcd: true,
      mountNote: 'Терморегулятор на высоте выключателей, вне зон 0–2; гофра под датчик пола' }),
  a({ id: 'hairdryer', name: 'Фен, щётка, бритва у зеркала', powerW: 2000, demandFactor: 0.3, rooms: ['bathroom'],
      heightMm: 1100, environment: 'wet', mountNote: '2 розетки сбоку от зеркала, не ближе 600 мм от ванны/душа (вне зоны 2)',
      source: 'практика монтажа' }),
  a({ id: 'mirror-light', name: 'Подсветка зеркала (вывод + свой выключатель)', powerW: 60, connection: 'terminal',
      rooms: ['bathroom', 'hall', 'bedroom'], heightMm: 1700, environment: 'wet', forgotten: true,
      mountNote: 'Отдельный кабель ВВГнг 3×1,5 за зеркалом и отдельный выключатель рядом с розетками',
      source: 'практика монтажа' }),
  a({ id: 'smart-toilet', name: 'Электронная крышка-биде / инсталляция с подсветкой', powerW: 1200, demandFactor: 0.3,
      connection: 'socket-hidden', rooms: ['wc', 'bathroom'], heightMm: 300, environment: 'wet', forgotten: true,
      mountNote: 'Сбоку от унитаза, IP44. Унитазы со встроенным гигиеническим смесителем — механические, питание не нужно',
      source: 'практика монтажа' }),
  a({ id: 'bath-fan', name: 'Вытяжной вентилятор санузла', powerW: 30, connection: 'terminal',
      rooms: ['bathroom', 'wc', 'laundry'], heightMm: 2300, forgotten: true,
      mountNote: 'Свой выключатель внутри санузла (достаётся с унитаза); без датчиков на включение, допустим таймер на выключение',
      source: 'практика монтажа' }),
  a({ id: 'leak-protection', name: 'Защита от протечек (краны с электроприводом)', powerW: 20, connection: 'socket-hidden',
      rooms: ['bathroom', 'wc', 'boiler'], heightMm: 300, forgotten: true,
      mountNote: 'В сантехническом шкафу; лучше беспроводные датчики', source: 'практика монтажа' }),
  a({ id: 'plumbing-cabinet-light', name: 'Подсветка сантехнического шкафа', powerW: 10, connection: 'terminal',
      rooms: ['bathroom', 'wc'], forgotten: true, mountNote: 'От контура защиты от протечек: лампа + выключатель',
      source: 'практика монтажа' }),
  a({ id: 'multiroom', name: 'Мультирум (музыка в помещении)', powerW: 30, connection: 'terminal',
      rooms: ['bathroom', 'kitchen', 'living'], forgotten: true, mountNote: 'Витая пара + розетка', source: 'практика монтажа' }),

  // --- Прихожая, коридор, гардеробная ---
  a({ id: 'robot-vacuum', name: 'База робота-пылесоса', powerW: 50, rooms: ['hall', 'corridor', 'living'], heightMm: 150,
      forgotten: true, mountNote: 'Низко, 100–200 мм; свободное место 50 см по бокам и 1 м спереди' }),
  a({ id: 'vacuum', name: 'Розетки для пылесоса в центральном холле', powerW: 2000, demandFactor: 0.3,
      rooms: ['hall', 'corridor'], heightMm: 300, forgotten: true,
      mountNote: '2 розетки в точке, откуда шнура хватает до самого дальнего угла квартиры', source: 'практика монтажа' }),
  a({ id: 'wardrobe', name: 'Шкаф: подсветка + 2 резервные розетки', powerW: 300, demandFactor: 0.3,
      rooms: ['hall', 'bedroom', 'kids', 'wardrobe'], heightMm: 2100, forgotten: true,
      mountNote: 'Вывод под подсветку (≈300 мм от потолка) и 2 розетки внутри шкафа (сушилка, зарядки)',
      source: 'практика монтажа' }),
  a({ id: 'stick-vacuum', name: 'Станция вертикального пылесоса', powerW: 100, rooms: ['hall', 'wardrobe', 'corridor'],
      heightMm: 1100, forgotten: true, mountNote: 'В кладовой/шкафу у места хранения' }),
  a({ id: 'shoe-dryer', name: 'Сушилка для обуви', powerW: 100, rooms: ['hall'], heightMm: 300, forgotten: true }),
  a({ id: 'scooter', name: 'Зарядка самоката/велосипеда', powerW: 300, demandFactor: 0.5, rooms: ['hall', 'garage'],
      heightMm: 300, forgotten: true }),
  a({ id: 'intercom', name: 'Видеодомофон', powerW: 15, connection: 'terminal', rooms: ['hall'], heightMm: 1600,
      forgotten: true, mountNote: 'На уровне глаз; питание + 2 витые пары (к вызывной панели и сигнал на ТВ)',
      source: 'практика монтажа' }),
  a({ id: 'lowvoltage-panel', name: 'Слаботочный щит (роутер, ONT, коммутатор)', powerW: 100, rooms: ['hall', 'corridor', 'wardrobe'],
      connection: 'socket-hidden', heightMm: 1800, forgotten: true, mountNote: 'Розетка (лучше 2) внутри слаботочного щита' }),
  a({ id: 'iron', name: 'Утюг / отпариватель', powerW: 2200, demandFactor: 0.3, rooms: ['wardrobe', 'laundry', 'bedroom'],
      heightMm: 1000, forgotten: true, mountNote: 'У гладильной зоны или в гардеробной' }),

  // --- Жилые комнаты ---
  a({ id: 'tv', name: 'Телевизор + приставки', powerW: 300, demandFactor: 0.7, connection: 'socket-hidden',
      rooms: ['living', 'bedroom', 'kids', 'kitchen'], heightMm: 1200,
      mountNote: 'За ТВ рамка на 4: розетка, ТВ-кабель, витая пара, пустой модуль; канал ≥ Ø40 мм к тумбе',
      source: 'практика монтажа' }),
  a({ id: 'tv-stand', name: 'ТВ-тумба (саундбар, консоль, ресивер)', powerW: 300, demandFactor: 0.5,
      rooms: ['living', 'bedroom', 'kids'], heightMm: 400,
      mountNote: 'Два блока по 4 на 100 мм ниже верха тумбы: 5 розеток, ТВ, витая пара, пустой',
      source: 'практика монтажа' }),
  a({ id: 'ac', name: 'Кондиционер (внутренний блок)', powerW: 1000, cosPhi: 0.9, demandFactor: 0.8, dedicated: true,
      connection: 'terminal', rooms: ['living', 'bedroom', 'kids', 'office', 'kitchen'], heightMm: 2200, inrush: true,
      rcdType: 'A', mountNote: 'Вывод кабеля сбоку от блока со стороны трассы, на 10–15 см ниже потолка',
      question: 'В каких комнатах будут кондиционеры?' }),
  a({ id: 'humidifier', name: 'Увлажнитель / очиститель воздуха', powerW: 400, demandFactor: 0.6,
      rooms: ['living', 'bedroom', 'kids', 'office'], heightMm: 300, forgotten: true }),
  a({ id: 'breather', name: 'Бризер (приточная вентиляция)', powerW: 60, connection: 'terminal',
      rooms: ['living', 'bedroom', 'kids', 'office'], heightMm: 1600, forgotten: true,
      mountNote: 'Вывод у места бризера (обычно у окна, у наружной стены)' }),
  a({ id: 'curtains', name: 'Электрокарниз', powerW: 60, connection: 'terminal', rooms: ['living', 'bedroom', 'kids'],
      heightMm: 2500, forgotten: true, mountNote: 'Под потолком у края карниза; точную высоту — по потолку минус 100 мм' }),
  a({ id: 'window-reveal', name: 'Розетки в оконных откосах', powerW: 300, demandFactor: 0.3,
      rooms: ['living', 'bedroom', 'kids', 'office', 'kitchen'], forgotten: true,
      mountNote: 'Высота — от подоконника. Телефон, увлажнитель, гирлянда; на кухне — чайник на широком подоконнике',
      source: 'практика монтажа' }),
  a({ id: 'christmas-tree', name: 'Ёлка: по 2 розетки слева и справа от ТВ-зоны', powerW: 100, rooms: ['living'],
      heightMm: 300, forgotten: true, source: 'практика монтажа' }),
  a({ id: 'bedside', name: 'Розетки у кровати (телефон, ночник)', powerW: 100, demandFactor: 0.5,
      rooms: ['bedroom', 'kids'], heightMm: 700, mountNote: 'С каждой стороны над центром тумбы: 2 розетки, одна с USB',
      source: 'практика монтажа' }),
  a({ id: 'vanity', name: 'Макияжная зона (фен, плойка)', powerW: 2000, demandFactor: 0.3, rooms: ['bedroom', 'hall'],
      heightMm: 900, mountNote: '2 розетки + отдельный выключатель подсветки зеркала', source: 'практика монтажа' }),
  a({ id: 'sofa', name: 'Зарядки у дивана', powerW: 100, demandFactor: 0.5, rooms: ['living'], heightMm: 300 }),
  a({ id: 'desk-pc', name: 'Рабочее место (ПК, мониторы, лампа)', powerW: 600, cosPhi: 0.95, demandFactor: 0.7,
      rooms: ['office', 'kids', 'bedroom'], heightMm: 900,
      mountNote: '3 розетки + витая пара под ПК, 4 розетки над столом; выключатель основного света и розетка в откосе',
      source: 'практика монтажа' }),
  a({ id: 'projector', name: 'Проектор', powerW: 300, connection: 'terminal', rooms: ['living'], heightMm: 2600,
      forgotten: true, mountNote: 'Вывод на потолке у места проектора + гофра под HDMI' }),
  a({ id: 'baby-monitor', name: 'Радионяня / ночник / камера', powerW: 20, rooms: ['kids'], heightMm: 1500, forgotten: true }),

  // --- Балкон, улица, хозпостройки ---
  a({ id: 'balcony-socket', name: 'Розетка на балконе/лоджии', powerW: 1000, demandFactor: 0.3, rooms: ['balcony'],
      heightMm: 300, environment: 'outdoor', forgotten: true, mountNote: 'IP44 с крышкой; если лоджия неутеплённая' }),
  a({ id: 'outdoor-socket', name: 'Уличные розетки (мойка, косилка, инструмент)', powerW: 2200, demandFactor: 0.3,
      dedicated: true, rooms: ['outdoor'], heightMm: 600, environment: 'outdoor', ownRcd: true,
      mountNote: 'IP44–IP54, под навесом; у крыльца, у гаража, в зоне барбекю' }),
  a({ id: 'well-pump', name: 'Насос скважины', powerW: 1100, cosPhi: 0.8, demandFactor: 0.7, dedicated: true,
      connection: 'terminal', rooms: ['boiler', 'outdoor'], environment: 'wet', ownRcd: true, inrush: true,
      question: 'Водоснабжение от скважины?' }),
  a({ id: 'septic', name: 'Компрессор септика', powerW: 100, cosPhi: 0.8, dedicated: true, connection: 'terminal',
      rooms: ['outdoor'], environment: 'outdoor', ownRcd: true, forgotten: true, question: 'Септик с компрессором?' }),
  a({ id: 'gate-intercom', name: 'Вызывная панель у калитки + электрозамок', powerW: 30, dedicated: false,
      connection: 'terminal', rooms: ['outdoor'], environment: 'outdoor', forgotten: true,
      mountNote: 'Закладывать на самом раннем этапе: кабели от дома до калитки в трубе, концы загерметизировать',
      source: 'практика монтажа' }),
  a({ id: 'gate', name: 'Привод ворот / шлагбаума', powerW: 500, cosPhi: 0.8, demandFactor: 0.3, dedicated: true,
      connection: 'terminal', rooms: ['outdoor'], environment: 'outdoor', ownRcd: true, inrush: true, forgotten: true }),
  a({ id: 'ev-charger', name: 'Зарядка электромобиля 7 кВт', powerW: 7400, demandFactor: 1, dedicated: true,
      connection: 'terminal', rooms: ['garage', 'outdoor'], heightMm: 1200, ownRcd: true, rcdType: 'A', forgotten: true,
      mountNote: 'Станция должна иметь контроль утечки 6 мА DC, иначе нужно УЗО типа B',
      question: 'Планируется ли электромобиль?' }),
  a({ id: 'gutter-heating', name: 'Обогрев водостоков и кровли', powerW: 1500, dedicated: true, connection: 'terminal',
      rooms: ['outdoor'], environment: 'outdoor', ownRcd: true, forgotten: true }),
  a({ id: 'outdoor-light', name: 'Уличное освещение (фасад, дорожки)', powerW: 300, connection: 'terminal',
      rooms: ['outdoor'], environment: 'outdoor', forgotten: true, mountNote: 'Управление: датчик освещённости + реле времени' }),
  a({ id: 'cctv', name: 'Видеонаблюдение (видеорегистратор, PoE-коммутатор)', powerW: 100, connection: 'socket-hidden',
      rooms: ['hall', 'boiler'], heightMm: 1800, forgotten: true, mountNote: 'В слаботочном щите; камеры — по витой паре (PoE)' }),
  a({ id: 'sauna-heater', name: 'Электрокаменка', powerW: 9000, phases: 3, dedicated: true, connection: 'terminal',
      rooms: ['sauna'], ownRcd: true, mountNote: 'Термостойкий кабель (РКГМ/ПРКА) от пульта к печи; пульт вне парилки',
      question: 'Будет ли баня с электропечью?' }),

  // --- Котельная, инженерия ---
  a({ id: 'gas-boiler', name: 'Газовый котёл (электроника, насос)', powerW: 150, cosPhi: 0.9, dedicated: true,
      rooms: ['boiler', 'kitchen'], heightMm: 1200, rcdType: 'A',
      mountNote: 'Через стабилизатор или ИБП; розетка сбоку от котла, не под ним', question: 'Какое отопление?' }),
  a({ id: 'electric-boiler', name: 'Электрокотёл 9 кВт', powerW: 9000, phases: 3, demandFactor: 0.8, dedicated: true,
      connection: 'terminal', rooms: ['boiler'], rcdType: 'A', question: 'Какое отопление?' }),
  a({ id: 'circulation-pumps', name: 'Циркуляционные насосы, автоматика отопления', powerW: 200, cosPhi: 0.8, dedicated: true,
      rooms: ['boiler'], heightMm: 1200, inrush: true, forgotten: true, mountNote: 'Лучше через ИБП, чтобы отопление не встало' }),
  a({ id: 'ups', name: 'ИБП / инвертор для резерва', powerW: 1000, cosPhi: 0.9, demandFactor: 0.5, dedicated: true,
      rooms: ['boiler'], heightMm: 600, forgotten: true }),
  a({ id: 'garage-sockets', name: 'Розетки в гараже / мастерской', powerW: 3000, cosPhi: 0.85, demandFactor: 0.3,
      dedicated: true, rooms: ['garage'], heightMm: 1100, inrush: true, mountNote: 'Над верстаком, 1000–1200 мм' }),
];

export function appliance(id: string): Appliance {
  const x = APPLIANCES.find((y) => y.id === id);
  if (!x) throw new Error(`Нет потребителя «${id}» в каталоге`);
  return x;
}

/** Чек-лист «не забыть» для набора помещений. */
export function forgottenChecklist(rooms: RoomType[]): Appliance[] {
  const set = new Set(rooms);
  return APPLIANCES.filter((x) => x.forgotten && x.rooms.some((r) => set.has(r)));
}

/** Потребитель каталога как нагрузка линии. */
export function toLoad(x: Appliance, quantity = 1): LoadInput {
  return {
    name: x.name,
    powerW: x.powerW,
    cosPhi: x.cosPhi,
    demandFactor: x.demandFactor,
    quantity,
    inrush: x.inrush,
  };
}
