import { describe, expect, it } from 'vitest';
import { demoFlat, placePoints, roomConnectivity } from '../src/index.js';

describe('связность помещений', () => {
  it('в демо-квартире все помещения связаны с входом', () => {
    expect(roomConnectivity(demoFlat)).toEqual({ noEntrance: false, unreachable: [] });
  });
  it('удалили дверь — помещение недоступно, в замечаниях об этом сказано', () => {
    const d = demoFlat.doors.find((x) => !x.entrance && x.swingInto === 'B')!;
    const plan = { ...demoFlat, doors: demoFlat.doors.filter((x) => x.id !== d.id) };
    const c = roomConnectivity(plan);
    expect(c.unreachable.map((r) => r.id)).toContain('B');
    expect(placePoints(plan).warnings.some((w) => w.room === 'B' && w.text.startsWith('Нет двери'))).toBe(true);
  });
  it('без входной двери — проверять не от чего', () => {
    const plan = { ...demoFlat, doors: demoFlat.doors.map((x) => ({ ...x, entrance: undefined })) };
    expect(roomConnectivity(plan)).toEqual({ noEntrance: true, unreachable: [] });
  });
});
