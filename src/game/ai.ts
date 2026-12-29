import { DIRS, cellOpen, type Bike, type Queued, type Sim } from "./sim";

function openDistance(sim: Sim, x: number, y: number, dir: number): number {
  const d = DIRS[dir];
  if (!d) return 0;
  let n = 0;
  let cx = x;
  let cy = y;
  for (let i = 0; i < 18; i++) {
    cx += d.x;
    cy += d.y;
    if (!cellOpen(sim, cx, cy)) break;
    n += 1;
  }
  return n;
}

/** ±90° when the lane ahead is about to close. Otherwise mostly straight. */
export function chooseTurn(sim: Sim, bike: Bike): Queued {
  if (!bike.alive) return 0;
  const left = (bike.dir + 3) % 4;
  const right = (bike.dir + 1) % 4;
  const ahead = openDistance(sim, bike.x, bike.y, bike.dir);
  const l = openDistance(sim, bike.x, bike.y, left);
  const r = openDistance(sim, bike.x, bike.y, right);

  if (ahead <= 1) {
    if (l === 0 && r === 0) return 0;
    if (l === r) return Math.random() < 0.5 ? -1 : 1;
    return l > r ? -1 : 1;
  }

  if (ahead < 5 && (l > ahead + 3 || r > ahead + 3) && l !== r) {
    return l > r ? -1 : 1;
  }

  if (ahead > 7 && Math.random() < 0.045) {
    if (l > 5 && l > r + 2) return -1;
    if (r > 5 && r > l + 2) return 1;
  }
  return 0;
}
