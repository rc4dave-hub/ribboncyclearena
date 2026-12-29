/**
 * Shared turn input. Left is −1, right is +1.
 * Keyboard A / ← and steer > 0 are left (player-visible). Edges only — a hold
 * queues one 90° turn, it does not spin.
 */
const held = new Set<string>();
let steer = 0;
let queued: -1 | 0 | 1 = 0;
let prevLeft = false;
let prevRight = false;

export function resetInput(): void {
  held.clear();
  steer = 0;
  queued = 0;
  prevLeft = false;
  prevRight = false;
}

export function setHeldKeys(codes: string[]): void {
  held.clear();
  for (const code of codes) held.add(code);
}

export function setSteer(v: number): void {
  steer = v;
}

export function keyDown(code: string): void {
  held.add(code);
}

export function keyUp(code: string): void {
  held.delete(code);
}

export function queuePress(turn: -1 | 1): void {
  queued = turn;
}

export function pullTurn(): -1 | 0 | 1 {
  const left = held.has("KeyA") || held.has("ArrowLeft") || steer > 0.25;
  const right = held.has("KeyD") || held.has("ArrowRight") || steer < -0.25;
  let turn: -1 | 0 | 1 = 0;
  if (left && !prevLeft) turn = -1;
  else if (right && !prevRight) turn = 1;
  prevLeft = left;
  prevRight = right;
  if (queued !== 0) {
    turn = queued;
    queued = 0;
  }
  return turn;
}

declare global {
  interface Window {
    __controlsTest?: {
      getYaw: () => number;
      getSpeed: () => number;
      setSteer?: (v: number) => void;
      setKeys?: (codes: string[]) => void;
    };
  }
}

