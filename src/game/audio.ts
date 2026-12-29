let ctx: AudioContext | null = null;
let muted = false;

export function isMuted(): boolean {
  return muted;
}

export function setMuted(next: boolean): void {
  muted = next;
  if (next && typeof navigator !== "undefined") navigator.vibrate?.(0);
}

export function unlockAudio(): void {
  if (typeof window === "undefined") return;
  const AC = window.AudioContext;
  if (!AC) return;
  if (!ctx) ctx = new AC();
  if (ctx.state === "suspended") void ctx.resume();
}

function blip(freq: number, dur: number, type: OscillatorType, gain: number): void {
  if (!ctx || muted) return;
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  amp.gain.setValueAtTime(gain, t);
  amp.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(amp);
  amp.connect(ctx.destination);
  osc.start(t);
  osc.stop(t + dur);
}

export function buzz(ms: number): void {
  if (muted || typeof navigator === "undefined") return;
  navigator.vibrate?.(ms);
}

export const sfx = {
  turn: () => blip(540, 0.045, "square", 0.028),
  crash: () => {
    blip(92, 0.22, "sawtooth", 0.05);
    blip(180, 0.1, "square", 0.03);
  },
  tick: (n: number) => blip(380 + (3 - n) * 70, 0.07, "square", 0.04),
  go: () => blip(680, 0.12, "square", 0.05),
  win: () => {
    blip(523, 0.09, "square", 0.04);
    window.setTimeout(() => blip(659, 0.09, "square", 0.04), 90);
    window.setTimeout(() => blip(784, 0.16, "square", 0.045), 180);
  },
  lose: () => blip(140, 0.2, "sawtooth", 0.04),
  speed: () => blip(240, 0.14, "sawtooth", 0.03),
};
