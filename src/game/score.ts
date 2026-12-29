/** Points by elimination order. Index 0 is the first rider to crash. */
export const LOSE_POINTS = [0, 20, 30, 40, 50] as const;
export const WIN_POINTS = 80;
export const SCORE_GOALS = [80, 160, 240, 400] as const;
export const DEFAULT_GOAL = 240;

export type FinishBike = { id: string; place: number; alive: boolean };

export function pointsForFinish(place: number, riderCount: number, survived: boolean): number {
  if (survived) return WIN_POINTS;
  if (place <= 0 || riderCount < 1) return 0;
  const deathIndex = riderCount - place;
  if (deathIndex < 0 || deathIndex >= LOSE_POINTS.length) return 0;
  return LOSE_POINTS[deathIndex] ?? 0;
}

export function awardRound(
  scores: Map<string, number>,
  bikes: FinishBike[],
): { scores: Map<string, number>; gains: Map<string, number> } {
  const next = new Map(scores);
  const gains = new Map<string, number>();
  const riders = bikes.length;
  for (const bike of bikes) {
    const survived = bike.alive && bike.place === 1;
    const gain = pointsForFinish(bike.place, riders, survived);
    gains.set(bike.id, gain);
    next.set(bike.id, (next.get(bike.id) ?? 0) + gain);
  }
  return { scores: next, gains };
}

/** Highest score at or over the goal. Ties break toward the better finish this round. */
export function seriesChampion(bikes: FinishBike[], scores: Map<string, number>, goal: number): string | null {
  let best: string | null = null;
  let bestScore = -1;
  let bestPlace = 99;
  for (const bike of bikes) {
    const score = scores.get(bike.id) ?? 0;
    if (score < goal) continue;
    const place = bike.place > 0 ? bike.place : 99;
    if (score > bestScore || (score === bestScore && place < bestPlace)) {
      best = bike.id;
      bestScore = score;
      bestPlace = place;
    }
  }
  return best;
}

export function roundHeadline(
  youId: string,
  winnerId: string | null,
  winnerName: string | null,
  championId: string | null,
  championName: string | null,
): string {
  if (championId) return championId === youId ? "You win the match" : `${championName ?? "A rider"} wins the match`;
  if (winnerId && winnerId === youId) return "You were the last standing";
  if (winnerName) return `${winnerName} was the last standing`;
  return "No one left standing";
}
