import { countdownLabel, rle, type Phase, type Queued, type Sim } from "./sim";

export type SnapBike = {
  id: string;
  name: string;
  color: number;
  x: number;
  y: number;
  dir: number;
  alive: boolean;
  q: Queued;
  place: number;
  bot: boolean;
  score: number;
  gain: number;
};

export type Snap = {
  k: "snap";
  tick: number;
  hz: number;
  phase: Phase;
  countdown: number;
  winnerId: string | null;
  round: number;
  goal: number;
  championId: string | null;
  grid: number[];
  bikes: SnapBike[];
};

export type LobbyPlayer = {
  id: string;
  name: string;
  color: number;
  state: "linked" | "linking" | "blocked";
};

export type LobbyMsg = {
  k: "lobby";
  hostId: string;
  code: string;
  fill: boolean;
  players: LobbyPlayer[];
};

export type InputMsg = { k: "in"; turn: -1 | 1 };
export type ColorMsg = { k: "color"; color: number };
export type FullMsg = { k: "full" };
export type NetMsg = Snap | LobbyMsg | InputMsg | ColorMsg | FullMsg;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function isQueued(v: unknown): v is Queued {
  return v === -1 || v === 0 || v === 1;
}

export function parseMsg(data: unknown): NetMsg | null {
  if (!isRecord(data) || typeof data.k !== "string") return null;
  if (data.k === "in" && (data.turn === -1 || data.turn === 1)) {
    return { k: "in", turn: data.turn };
  }
  if (data.k === "color" && typeof data.color === "number") {
    const color = Math.floor(data.color);
    if (color >= 0 && color <= 5) return { k: "color", color };
  }
  if (data.k === "full") return { k: "full" };
  if (data.k === "lobby" && typeof data.hostId === "string" && Array.isArray(data.players)) {
    const players: LobbyPlayer[] = [];
    for (const row of data.players) {
      if (!isRecord(row)) continue;
      if (typeof row.id !== "string" || typeof row.name !== "string") continue;
      if (typeof row.color !== "number") continue;
      const state = row.state === "linked" || row.state === "blocked" ? row.state : "linking";
      players.push({ id: row.id, name: row.name, color: row.color, state });
    }
    return {
      k: "lobby",
      hostId: data.hostId,
      code: typeof data.code === "string" ? data.code : "",
      fill: Boolean(data.fill),
      players,
    };
  }
  if (data.k === "snap" && typeof data.tick === "number" && Array.isArray(data.bikes) && Array.isArray(data.grid)) {
    const phase: Phase = data.phase === "countdown" || data.phase === "over" ? data.phase : "play";
    const bikes: SnapBike[] = [];
    for (const row of data.bikes) {
      if (!isRecord(row)) continue;
      if (typeof row.id !== "string" || typeof row.name !== "string") continue;
      bikes.push({
        id: row.id,
        name: row.name,
        color: typeof row.color === "number" ? row.color : 0,
        x: typeof row.x === "number" ? row.x : 0,
        y: typeof row.y === "number" ? row.y : 0,
        dir: typeof row.dir === "number" ? row.dir : 0,
        alive: Boolean(row.alive),
        q: isQueued(row.q) ? row.q : 0,
        place: typeof row.place === "number" ? row.place : 0,
        bot: Boolean(row.bot),
        score: typeof row.score === "number" ? row.score : 0,
        gain: typeof row.gain === "number" ? row.gain : 0,
      });
    }
    const grid = data.grid.filter((n): n is number => typeof n === "number");
    return {
      k: "snap",
      tick: data.tick,
      hz: typeof data.hz === "number" ? data.hz : 9,
      phase,
      countdown: typeof data.countdown === "number" ? data.countdown : 0,
      winnerId: typeof data.winnerId === "string" ? data.winnerId : null,
      round: typeof data.round === "number" ? data.round : 1,
      goal: typeof data.goal === "number" ? data.goal : 0,
      championId: typeof data.championId === "string" && data.championId ? data.championId : null,
      grid,
      bikes,
    };
  }
  return null;
}

export function acceptSnap(seenRound: number, seenTick: number, snap: Snap): boolean {
  if (snap.round < seenRound) return false;
  if (snap.round === seenRound && snap.tick < seenTick) return false;
  return true;
}

export function buildSnap(
  sim: Sim,
  series: { round: number; goal: number; championId: string | null; scores: Map<string, number>; gains: Map<string, number> },
): Snap {
  const over = sim.phase === "over";
  return {
    k: "snap",
    tick: sim.tick,
    hz: sim.hz,
    phase: sim.phase,
    countdown: countdownLabel(sim),
    winnerId: sim.winnerId,
    round: series.round,
    goal: series.goal,
    championId: series.championId,
    grid: rle(sim.grid),
    bikes: sim.bikes.map((bike) => ({
      id: bike.id,
      name: bike.name,
      color: bike.color,
      x: bike.x,
      y: bike.y,
      dir: bike.dir,
      alive: bike.alive,
      q: bike.queued,
      place: bike.place,
      bot: bike.bot,
      score: series.scores.get(bike.id) ?? 0,
      gain: over ? (series.gains.get(bike.id) ?? 0) : 0,
    })),
  };
}
