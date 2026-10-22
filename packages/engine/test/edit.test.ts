import { describe, expect, it } from 'vitest';
import { areaM2, demoFlat, designProject, mergeRoomsInPlan, roomNeighborsOf, splitRoomByLine, wallByRef, type Plan } from '../src/index.js';

const supply = { phases: 1, allowedPowerKW: 15, earthing: 'TN-C-S', overheadInput: false, ZeOhm: 0.4 } as const;

describe('разделить и объединить помещения', () => {
  it('разрез по горизонтальной линии: две части, проход между ними, мебель на своих местах', () => {
    const L = demoFlat.rooms.find((r) => r.type === 'living')!;
    const xs = L.polygon.map((p) => p.x);
    const ys = L.polygon.map((p) => p.y);
    const y = Math.round((Math.min(...ys) + Math.max(...ys)) / 2);
    const res = splitRoomByLine(demoFlat, L.id, { x: Math.min(...xs) - 200, y }, { x: Math.max(...xs) + 200, y: y + 50 });
    expect(res.error).toBeUndefined();
    const plan = res.plan!;
    const parts = plan.rooms.filter((r) => r.id === L.id || r.name === 'Новое помещение');
    expect(parts).toHaveLength(2);
    expect(parts.reduce((s, r) => s + areaM2(r.polygon), 0)).toBeCloseTo(areaM2(L.polygon), 1);
    const portal = plan.doors.find((d) => d.portal && d.swingInto === parts[1]!.id)!;
    expect(portal.widthMm).toBeGreaterThan(2000);
    // Мебель гостиной — в одной из частей, на существующей стене.
    for (const f of plan.furniture.filter((f) => parts.some((p) => p.id === f.room))) {
      const room = plan.rooms.find((r) => r.id === f.room)!;
      expect(() => wallByRef(room, f.wall)).not.toThrow();
    }
    expect(designProject(plan, supply).placement.points.length).toBeGreaterThan(20);
  });

  it('разрез мимо помещения — ошибка', () => {
    const L = demoFlat.rooms[0]!;
    expect(splitRoomByLine(demoFlat, L.id, { x: -9000, y: -9000 }, { x: -8000, y: -9000 }).error).toBeTruthy();
  });

  it('объединение через перегородку: площадь — сумма с перегородкой, дверь между ними исчезает', () => {
    const [a, b] = ['K', 'L'];
    expect(roomNeighborsOf(demoFlat, a).map((r) => r.id)).toContain(b);
    const before = demoFlat.doors.length;
    const res = mergeRoomsInPlan(demoFlat, a, b);
    expect(res.error).toBeUndefined();
    const plan = res.plan!;
    expect(plan.rooms.some((r) => r.id === b)).toBe(false);
    const A = (p: Plan, id: string) => areaM2(p.rooms.find((r) => r.id === id)!.polygon);
    expect(A(plan, a)).toBeGreaterThanOrEqual(A(demoFlat, a) + A(demoFlat, b) - 0.1);
    expect(A(plan, a)).toBeLessThan(A(demoFlat, a) + A(demoFlat, b) + 2);
    expect(plan.doors.length).toBeLessThanOrEqual(before);
    expect(plan.furniture.every((f) => f.room !== b)).toBe(true);
    expect(designProject(plan, supply).placement.points.length).toBeGreaterThan(20);
  });

  it('несоседние помещения не объединяются', () => {
    const far = demoFlat.rooms.map((r) => r.id).find((id) => id !== 'K' && !roomNeighborsOf(demoFlat, 'K').some((n) => n.id === id));
    if (far) expect(mergeRoomsInPlan(demoFlat, 'K', far).error).toBeTruthy();
  });

  it('разрез и обратное объединение возвращают площадь', () => {
    const B = demoFlat.rooms.find((r) => r.id === 'B')!;
    const xs = B.polygon.map((p) => p.x);
    const ys = B.polygon.map((p) => p.y);
    const x = Math.round((Math.min(...xs) + Math.max(...xs)) / 2);
    const s = splitRoomByLine(demoFlat, 'B', { x, y: Math.min(...ys) }, { x, y: Math.max(...ys) }).plan!;
    const other = s.rooms.find((r) => r.name === 'Новое помещение')!;
    const m = mergeRoomsInPlan(s, 'B', other.id).plan!;
    expect(areaM2(m.rooms.find((r) => r.id === 'B')!.polygon)).toBeCloseTo(areaM2(B.polygon), 1);
  });
});

describe('разрез у стены', () => {
  it('линия в 10 см от угла прилипает к нему: проход — между стенами, без щепки', async () => {
    const { splitRoomByLine, areaM2 } = await import('../src/index.js');
    // Г-образная прихожая с кухней: коридор 2457…3298 вдоль санузла, кухня ниже 3847.
    const hall = { id: 'H', name: 'Прихожая', type: 'hall' as const, polygon: [
      { x: 883, y: 432 }, { x: 3298, y: 432 }, { x: 3298, y: 5913 }, { x: 1082, y: 5913 },
      { x: 1082, y: 3847 }, { x: 2457, y: 3847 }, { x: 2457, y: 1923 }, { x: 883, y: 1923 },
    ] };
    const plan = { ...demoFlat, rooms: [hall], doors: [], windows: [], furniture: [], lights: [], panelAt: undefined };
    const res = splitRoomByLine(plan, 'H', { x: 2300, y: 3940 }, { x: 3400, y: 3950 });
    const p = res.plan!;
    const kitchen = p.rooms.find((r) => r.id !== 'H')!;
    expect(Math.min(...kitchen.polygon.map((q) => q.y))).toBe(3847);
    expect(areaM2(kitchen.polygon)).toBeCloseTo(2.216 * 2.066, 2);
    expect(p.doors[0]!.widthMm).toBe(740);
  });
});

describe('вид проёма', () => {
  it('окно ↔ дверь, проход, вход — один на квартиру', async () => {
    const { demoFlat, openingKind, setOpeningKind } = await import('../src/index.js');
    const w = demoFlat.windows[0]!;
    expect(openingKind(demoFlat, w.id)).toBe('window');
    const p1 = setOpeningKind(demoFlat, w.id, 'balcony');
    const d = p1.doors.find((x) => x.at === w.at)!;
    expect(p1.windows.some((x) => x.id === w.id)).toBe(false);
    expect(openingKind(p1, d.id)).toBe('balcony');
    const p2 = setOpeningKind(p1, d.id, 'window');
    expect(p2.windows).toHaveLength(demoFlat.windows.length);
    const inner = demoFlat.doors.find((x) => !x.entrance && !x.portal)!;
    expect(openingKind(demoFlat, inner.id)).toBe('door');
    expect(openingKind(setOpeningKind(demoFlat, inner.id, 'opening'), inner.id)).toBe('opening');
    const p3 = setOpeningKind(p1, d.id, 'entrance');
    expect(p3.doors.filter((x) => x.entrance).map((x) => x.id)).toEqual([d.id]);
  });
});

describe('вершины помещения', () => {
  it('лишние вершины на прямой и повторы убираются, мебель остаётся на стенах', async () => {
    const { demoFlat, simplifyRoom, wallByRef, areaM2, removeRoomVertex } = await import('../src/index.js');
    const B = demoFlat.rooms.find((r) => r.id === 'B')!;
    const [a, b] = [B.polygon[0]!, B.polygon[1]!];
    // Две лишние точки на верхней стене и повтор угла.
    const noisy = [a, { x: a.x + 1000, y: a.y }, { x: a.x + 1000, y: a.y + 3 }, { x: a.x + 2000, y: a.y }, b, b, ...B.polygon.slice(2)];
    const plan = { ...demoFlat, rooms: demoFlat.rooms.map((r) => (r.id === 'B' ? { ...r, polygon: noisy } : r)) };
    const res = simplifyRoom(plan, 'B');
    expect(res.removed).toBe(4);
    const nb = res.plan.rooms.find((r) => r.id === 'B')!;
    expect(nb.polygon).toHaveLength(B.polygon.length);
    expect(areaM2(nb.polygon)).toBeCloseTo(areaM2(B.polygon), 3);
    for (const f of res.plan.furniture.filter((x) => x.room === 'B')) expect(() => wallByRef(nb, f.wall)).not.toThrow();
    // Удаление вершины: треугольник ещё можно, меньше — нет.
    const r1 = removeRoomVertex(demoFlat, 'B', 0);
    expect(r1.plan!.rooms.find((r) => r.id === 'B')!.polygon).toHaveLength(B.polygon.length - 1);
    expect(removeRoomVertex(r1.plan!, 'B', 0).error).toBeTruthy();
    // Мебель удалённого угла не пропадает — встаёт к ближайшей стене.
    const before = demoFlat.furniture.filter((x) => x.room === 'B').map((x) => x.id).sort();
    expect(r1.plan!.furniture.filter((x) => x.room === 'B').map((x) => x.id).sort()).toEqual(before);
  });
});
