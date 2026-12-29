export const COLS = 36;
export const ROWS = 36;
export const WALL = 255;

/** 0 north, 1 east, 2 south, 3 west. +x right, +y down (screen). */
export const DIRS = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
] as const;

export const SPAWNS = [
  { x: 6, y: 18, dir: 1 },
  { x: 29, y: 18, dir: 3 },
  { x: 18, y: 6, dir: 2 },
  { x: 18, y: 29, dir: 0 },
  { x: 8, y: 8, dir: 2 },
  { x: 27, y: 27, dir: 0 },
] as const;

export type Queued = -1 | 0 | 1;
export type Phase = "countdown" | "play" | "over";

export type Rider = {
  id: string;
  name: string;
  color: number;
  bot: boolean;
};

export type Bike = {
  id: string;
  name: string;
  color: number;
  bot: boolean;
  x: number;
  y: number;
  px: number;
  py: number;
  dir: number;
  alive: boolean;
  queued: Queued;
  place: number;
  crashX: number;
  crashY: number;
};

export type Sim = {
  grid: Uint8Array;
  bikes: Bike[];
  tick: number;
  phase: Phase;
  countLeft: number;
  hz: number;
  playTime: number;
  winnerId: string | null;
};

export type StepEvents = {
  died: string[];
  countdown: number | null;
  go: boolean;
  over: boolean;
  speedUp: boolean;
};

const COUNT_HZ = 9;

export function cellIndex(x: number, y: number): number {
  return y * COLS + x;
}

export function cellOpen(sim: Sim, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return false;
  return sim.grid[cellIndex(x, y)] === 0;
}

export function countdownLabel(sim: Sim): number {
  if (sim.phase !== "countdown") return 0;
  return Math.max(0, Math.ceil(sim.countLeft / COUNT_HZ));
}

export function createMatch(riders: Rider[], countdown: boolean): Sim {
  if (riders.length < 1 || riders.length > 6) throw new Error("Ribbon matches take 1 to 6 riders");
  const grid = new Uint8Array(COLS * ROWS);
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      if (x === 0 || y === 0 || x === COLS - 1 || y === ROWS - 1) grid[cellIndex(x, y)] = WALL;
    }
  }
  const bikes: Bike[] = riders.map((r, i) => {
    const s = SPAWNS[i];
    if (!s) throw new Error("missing spawn");
    grid[cellIndex(s.x, s.y)] = r.color + 1;
    return {
      id: r.id,
      name: r.name,
      color: r.color,
      bot: r.bot,
      x: s.x,
      y: s.y,
      px: s.x,
      py: s.y,
      dir: s.dir,
      alive: true,
      queued: 0,
      place: 0,
      crashX: s.x,
      crashY: s.y,
    };
  });
  return {
    grid,
    bikes,
    tick: 0,
    phase: countdown ? "countdown" : "play",
    countLeft: countdown ? 3 * COUNT_HZ : 0,
    hz: 9,
    playTime: 0,
    winnerId: null,
  };
}

export function rle(grid: Uint8Array): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < grid.length) {
    const v = grid[i] ?? 0;
    let n = 1;
    const max = Math.min(grid.length, i + 255);
    while (i + n < max && grid[i + n] === v) n++;
    out.push(v, n);
    i += n;
  }
  return out;
}

export function unrle(src: number[], into: Uint8Array): void {
  into.fill(0);
  let i = 0;
  for (let p = 0; p + 1 < src.length && i < into.length; p += 2) {
    const v = src[p] ?? 0;
    const n = src[p + 1] ?? 0;
    const end = Math.min(into.length, i + n);
    into.fill(v, i, end);
    i = end;
  }
}

/**
 * One fixed simulation step. `decideBot` runs only for living bots and may
 * replace their queued turn. Player queues are applied as-is (±90°, never 180).
 */
export function step(sim: Sim, decideBot: (sim: Sim, bike: Bike) => Queued): StepEvents {
  const ev: StepEvents = { died: [], countdown: null, go: false, over: false, speedUp: false };
  if (sim.phase === "over") return ev;
  sim.tick += 1;

  if (sim.phase === "countdown") {
    const before = Math.ceil(sim.countLeft / COUNT_HZ);
    sim.countLeft -= 1;
    const after = Math.ceil(Math.max(0, sim.countLeft) / COUNT_HZ);
    if (after > 0 && after !== before) ev.countdown = after;
    if (sim.countLeft <= 0) {
      sim.phase = "play";
      ev.go = true;
    }
    return ev;
  }

  for (const bike of sim.bikes) {
    if (bike.alive && bike.bot) bike.queued = decideBot(sim, bike);
  }

  for (const bike of sim.bikes) {
    if (!bike.alive || bike.queued === 0) continue;
    // Left (−1) is counterclockwise on screen: N→W. Right is clockwise: N→E.
    bike.dir = (bike.dir + (bike.queued < 0 ? 3 : 1)) % 4;
    bike.queued = 0;
  }

  type Intent = { bike: Bike; nx: number; ny: number; blocked: boolean };
  const intents: Intent[] = [];
  for (const bike of sim.bikes) {
    if (!bike.alive) continue;
    bike.px = bike.x;
    bike.py = bike.y;
    const d = DIRS[bike.dir];
    if (!d) continue;
    const nx = bike.x + d.x;
    const ny = bike.y + d.y;
    const blocked =
      nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS || sim.grid[cellIndex(nx, ny)] !== 0;
    intents.push({ bike, nx, ny, blocked });
  }

  const byCell = new Map<number, Intent[]>();
  for (const intent of intents) {
    if (intent.blocked) continue;
    const key = cellIndex(intent.nx, intent.ny);
    const group = byCell.get(key);
    if (group) group.push(intent);
    else byCell.set(key, [intent]);
  }
  for (const group of byCell.values()) {
    if (group.length > 1) {
      for (const intent of group) intent.blocked = true;
    }
  }

  for (const intent of intents) {
    if (!intent.blocked) continue;
    intent.bike.alive = false;
    intent.bike.crashX = Math.max(0, Math.min(COLS - 1, intent.nx));
    intent.bike.crashY = Math.max(0, Math.min(ROWS - 1, intent.ny));
    ev.died.push(intent.bike.id);
  }

  if (ev.died.length > 0) {
    const aliveAfter = sim.bikes.filter((b) => b.alive).length;
    const place = aliveAfter + ev.died.length;
    for (const id of ev.died) {
      const bike = sim.bikes.find((b) => b.id === id);
      if (bike) bike.place = place;
    }
  }

  for (const intent of intents) {
    if (!intent.bike.alive) continue;
    intent.bike.x = intent.nx;
    intent.bike.y = intent.ny;
    sim.grid[cellIndex(intent.nx, intent.ny)] = intent.bike.color + 1;
  }

  const prevHz = sim.hz;
  sim.playTime += 1 / sim.hz;
  sim.hz = sim.playTime > 40 ? 15 : sim.playTime > 18 ? 12 : 9;
  if (sim.hz !== prevHz) ev.speedUp = true;

  const alive = sim.bikes.filter((b) => b.alive);
  if (ev.died.length > 0 && alive.length <= 1) {
    if (alive.length === 1 && sim.bikes.length > 1) {
      const winner = alive[0];
      if (winner) {
        winner.place = 1;
        sim.winnerId = winner.id;
      }
    }
    sim.phase = "over";
    ev.over = true;
  }

  return ev;
}

/** One step at a time. Time past a single tick is dropped so a stall cannot fast-forward the race. */
export function takeStep(acc: number, dt: number, hz: number, running: boolean): { acc: number; step: boolean } {
  if (!running || !(hz > 0)) return { acc: 0, step: false };
  const interval = 1 / hz;
  const banked = Math.min(Math.max(0, acc) + Math.min(Math.max(0, dt), interval), interval);
  if (banked >= interval) return { acc: 0, step: true };
  return { acc: banked, step: false };
}
