// Демо-планировка: двухкомнатная квартира ~60 м². Размеры — мм, ось Y вниз.
//
//   ┌─────────┬──────────────────┬─────────────┐
//   │ Кухня   │ Гостиная         │ Спальня     │   ← окна сверху
//   │         ⫶ (портал)         │             │
//   ├─────────┤                  │             │
//   │ Санузел ├──────┬───────────┴─┬───────────┤
//   │         ┆ Прихожая / холл                │
//   └─────────┴────────────────────────[вход]──┘

import type { Plan } from '../plan/model.js';

export const demoFlat: Plan = {
  id: 'demo-2k',
  name: 'Двушка 60 м²',
  ceilingMm: 2700,
  residentHeightCm: 175,
  rooms: [
    { id: 'K', name: 'Кухня', type: 'kitchen', polygon: [{ x: 0, y: 0 }, { x: 3400, y: 0 }, { x: 3400, y: 3800 }, { x: 0, y: 3800 }] },
    { id: 'L', name: 'Гостиная', type: 'living', ac: true, polygon: [{ x: 3500, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 4600 }, { x: 3500, y: 4600 }] },
    { id: 'B', name: 'Спальня', type: 'bedroom', ac: true, polygon: [{ x: 8100, y: 0 }, { x: 11600, y: 0 }, { x: 11600, y: 4600 }, { x: 8100, y: 4600 }] },
    { id: 'WC', name: 'Санузел', type: 'bathroom', floorHeating: true, polygon: [{ x: 0, y: 3900 }, { x: 3400, y: 3900 }, { x: 3400, y: 6400 }, { x: 0, y: 6400 }] },
    { id: 'H', name: 'Прихожая', type: 'hall', polygon: [{ x: 3500, y: 4700 }, { x: 11600, y: 4700 }, { x: 11600, y: 6400 }, { x: 3500, y: 6400 }] },
  ],
  doors: [
    { id: 'D1', at: { x: 10600, y: 6450 }, widthMm: 900, swingInto: 'H', hinge: 'left', entrance: true },
    { id: 'D2', at: { x: 5000, y: 4650 }, widthMm: 800, swingInto: 'L', hinge: 'left' },
    { id: 'D3', at: { x: 8600, y: 4650 }, widthMm: 800, swingInto: 'B', hinge: 'right' },
    { id: 'D4', at: { x: 3450, y: 5600 }, widthMm: 700, swingInto: 'H', hinge: 'left' },
    { id: 'D5', at: { x: 3450, y: 1050 }, widthMm: 900, swingInto: 'K', hinge: 'right', portal: true },
  ],
  windows: [
    { id: 'W1', at: { x: 1700, y: -50 }, widthMm: 1400, sillMm: 850, topMm: 2300 },
    { id: 'W2', at: { x: 5800, y: -50 }, widthMm: 2000, sillMm: 850, topMm: 2300 },
    { id: 'W3', at: { x: 9850, y: -50 }, widthMm: 1600, sillMm: 850, topMm: 2300 },
  ],
  furniture: [
    // Кухня: гарнитур вдоль левой стены (D→A), слева направо, если смотреть на стену.
    { id: 'kit', type: 'kitchen', room: 'K', wall: 'D', centerMm: 1900, widthMm: 3400, depthMm: 600, opts: {
      countertopMm: 900,
      items: [
        { kind: 'fridge', fromMm: 0, widthMm: 600 },
        { kind: 'cabinet', fromMm: 600, widthMm: 300 },
        { kind: 'sink', fromMm: 900, widthMm: 600 },
        { kind: 'dishwasher', fromMm: 1500, widthMm: 600 },
        { kind: 'hob', fromMm: 2100, widthMm: 600 },
        { kind: 'oven', fromMm: 2100, widthMm: 600 },
        { kind: 'cabinet', fromMm: 2700, widthMm: 700 },
      ] } },
    { id: 'table', type: 'dining-table', room: 'K', wall: 'C', centerMm: 1400, widthMm: 1200, depthMm: 800 },
    // Гостиная: ТВ на левой стене, диван напротив, стол у окна.
    { id: 'tv', type: 'tv', room: 'L', wall: 'D', centerMm: 1600, widthMm: 1600, depthMm: 450, opts: { tvCenterMm: 1200, standTopMm: 500 } },
    { id: 'sofa', type: 'sofa', room: 'L', wall: 'B', centerMm: 3000, widthMm: 2000, depthMm: 950 },
    { id: 'desk', type: 'desk', room: 'L', wall: 'A', centerMm: 3950, widthMm: 1000, depthMm: 600, heightMm: 750 },
    // Спальня: кровать изголовьем к правой стене, ось — 1650 от стены с окном.
    { id: 'bed', type: 'bed', room: 'B', wall: 'B', centerMm: 1650, widthMm: 1700, depthMm: 2100, opts: { mattressMm: 1600 } },
    { id: 'tvB', type: 'tv', room: 'B', wall: 'D', centerMm: 2950, widthMm: 1200, depthMm: 400, opts: { tvCenterMm: 1100, standTopMm: 500 } },
    { id: 'wardB', type: 'wardrobe', room: 'B', wall: 'C', centerMm: 1150, widthMm: 2100, depthMm: 600 },
    // Санузел.
    { id: 'tub', type: 'bath', room: 'WC', wall: 'D', centerMm: 950, widthMm: 1700, depthMm: 750 },
    { id: 'sink', type: 'sink-mirror', room: 'WC', wall: 'A', centerMm: 2400, widthMm: 600, depthMm: 500 },
    { id: 'washer', type: 'washer', room: 'WC', wall: 'A', centerMm: 1400, widthMm: 600, depthMm: 600 },
    { id: 'rail', type: 'towel-rail', room: 'WC', wall: 'C', centerMm: 1400, widthMm: 500, depthMm: 100 },
    // Прихожая: встроенный шкаф со щитами.
    { id: 'wardH', type: 'wardrobe', room: 'H', wall: 'C', centerMm: 4100, widthMm: 3000, depthMm: 600 },
    { id: 'panel', type: 'panel', room: 'H', wall: 'C', centerMm: 5300, widthMm: 300, depthMm: 120 },
  ],
  panelAt: { room: 'H', at: { x: 6300, y: 6300 } },
};
