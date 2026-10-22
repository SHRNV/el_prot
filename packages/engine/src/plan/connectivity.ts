// Связность помещений: в каждое помещение должен вести путь от входной двери через двери и проходы.
// Разрыв — признак ошибки планировки (распознавание не нашло дверь, дверь не на стене помещения,
// дверь удалили): у такого помещения нет входа — некуда поставить выключатель у двери.

import { doorRooms } from './geometry.js';
import type { Plan, Room } from './model.js';

export interface Connectivity {
  /** Входная дверь не задана — проверять не от чего. */
  noEntrance: boolean;
  /** Помещения, в которые от входа не попасть. */
  unreachable: Room[];
}

export function roomConnectivity(plan: Plan): Connectivity {
  const links = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!links.has(a)) links.set(a, new Set());
    links.get(a)!.add(b);
  };
  const start = new Set<string>();
  for (const d of plan.doors) {
    const rooms = doorRooms(plan, d).map((r) => r.id);
    if (d.entrance) for (const r of rooms) start.add(r);
    for (const a of rooms) for (const b of rooms) if (a !== b) link(a, b);
  }
  if (!start.size) return { noEntrance: true, unreachable: [] };
  const seen = new Set(start);
  const queue = [...start];
  while (queue.length) {
    for (const n of links.get(queue.shift()!) ?? []) if (!seen.has(n)) { seen.add(n); queue.push(n); }
  }
  return { noEntrance: false, unreachable: plan.rooms.filter((r) => !seen.has(r.id)) };
}
