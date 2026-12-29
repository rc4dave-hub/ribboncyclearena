import { BIKE_COLORS } from "./constants";
import { COLS, ROWS, type Bike, type Phase } from "./sim";

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
};

export class Fx {
  particles: Particle[] = [];
  shake = 0;
  banner: { text: string; until: number } | null = null;
  readonly reduced: boolean;

  constructor() {
    this.reduced =
      typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  burst(cellX: number, cellY: number, color: string): void {
    this.shake = this.reduced ? 0 : 1;
    const n = this.reduced ? 4 : 16;
    for (let i = 0; i < n; i++) {
      const a = (Math.PI * 2 * i) / n + Math.random() * 0.4;
      const s = 0.5 + Math.random() * 1.6;
      this.particles.push({
        x: cellX + 0.5,
        y: cellY + 0.5,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        life: 1,
        color,
      });
    }
  }

  flash(text: string, now: number): void {
    this.banner = { text, until: now + 680 };
  }

  tick(dt: number): void {
    this.shake = Math.max(0, this.shake - dt * 3.2);
    for (const p of this.particles) {
      p.x += p.vx * dt * 9;
      p.y += p.vy * dt * 9;
      p.life -= dt * 1.7;
    }
    if (this.particles.length > 0) this.particles = this.particles.filter((p) => p.life > 0);
  }
}

export type DrawView = {
  grid: Uint8Array;
  bikes: Bike[];
  alpha: number;
  youId: string;
  phase: Phase;
  countdown: number;
};

function colorOf(index: number): string {
  return BIKE_COLORS[index] ?? "#e8f4ff";
}

export function drawArena(canvas: HTMLCanvasElement, view: DrawView, fx: Fx, now: number): void {
  const cssW = canvas.clientWidth;
  const cssH = canvas.clientHeight;
  if (cssW < 2 || cssH < 2) return;
  const dpr = Math.min(2.5, window.devicePixelRatio || 1);
  const bw = Math.max(1, Math.round(cssW * dpr));
  const bh = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const shake = fx.shake * 5;
  const sx = shake ? (Math.random() - 0.5) * shake : 0;
  const sy = shake ? (Math.random() - 0.5) * shake : 0;

  ctx.clearRect(0, 0, cssW, cssH);
  ctx.fillStyle = "#07090e";
  ctx.fillRect(0, 0, cssW, cssH);

  const size = Math.min(cssW, cssH) - 12;
  const ox = (cssW - size) / 2 + sx;
  const oy = (cssH - size) / 2 + sy;
  const cell = size / COLS;
  const play = cell;
  const playSize = size - cell * 2;

  const floor = ctx.createLinearGradient(ox, oy, ox, oy + size);
  floor.addColorStop(0, "#101820");
  floor.addColorStop(1, "#0b1016");
  ctx.fillStyle = floor;
  ctx.fillRect(ox + play, oy + play, playSize, playSize);

  ctx.strokeStyle = "rgba(232,244,255,0.045)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i <= COLS - 2; i++) {
    const x = ox + play + i * cell;
    ctx.moveTo(x, oy + play);
    ctx.lineTo(x, oy + play + playSize);
  }
  for (let i = 0; i <= ROWS - 2; i++) {
    const y = oy + play + i * cell;
    ctx.moveTo(ox + play, y);
    ctx.lineTo(ox + play + playSize, y);
  }
  ctx.stroke();

  const youBike = view.bikes.find((bike) => bike.id === view.youId);
  const youOwner = youBike ? youBike.color + 1 : -1;
  const gap = Math.max(0.4, cell * 0.08);
  for (let y = 1; y < ROWS - 1; y++) {
    for (let x = 1; x < COLS - 1; x++) {
      const owner = view.grid[y * COLS + x] ?? 0;
      if (owner === 0 || owner === 255) continue;
      const yours = owner === youOwner;
      ctx.fillStyle = colorOf(owner - 1);
      ctx.globalAlpha = yours ? 1 : 0.8;
      ctx.fillRect(ox + x * cell + gap, oy + y * cell + gap, cell - gap * 2, cell - gap * 2);
    }
  }
  ctx.globalAlpha = 1;

  const alpha = Math.max(0, Math.min(1, view.alpha));
  for (const bike of view.bikes) {
    if (!bike.alive) continue;
    const gx = bike.px + (bike.x - bike.px) * alpha;
    const gy = bike.py + (bike.y - bike.py) * alpha;
    drawBike(ctx, ox, oy, cell, gx, gy, bike.dir, colorOf(bike.color), bike.queued);
  }

  for (const p of fx.particles) {
    ctx.globalAlpha = Math.max(0, p.life);
    ctx.fillStyle = p.color;
    const px = ox + p.x * cell;
    const py = oy + p.y * cell;
    ctx.fillRect(px - 2, py - 2, 4, 4);
  }
  ctx.globalAlpha = 1;

  ctx.strokeStyle = "rgba(46,230,255,0.45)";
  ctx.lineWidth = 2;
  ctx.strokeRect(ox + play, oy + play, playSize, playSize);

  if (view.phase === "countdown" && view.countdown > 0) {
    drawCenter(ctx, cssW, cssH, String(view.countdown), "GET SET");
  } else if (fx.banner && now < fx.banner.until) {
    drawCenter(ctx, cssW, cssH, fx.banner.text, "");
  }
}

function drawCenter(ctx: CanvasRenderingContext2D, w: number, h: number, title: string, sub: string): void {
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "700 64px Oxanium, Outfit, sans-serif";
  ctx.fillStyle = "rgba(7,9,14,0.45)";
  ctx.fillText(title, w / 2 + 2, h / 2 + 2);
  ctx.fillStyle = "#e8f4ff";
  ctx.fillText(title, w / 2, h / 2);
  if (sub) {
    ctx.font = "600 14px Outfit, sans-serif";
    ctx.fillStyle = "#8ea0b5";
    ctx.fillText(sub, w / 2, h / 2 + 46);
  }
  ctx.restore();
}

function drawBike(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  cell: number,
  gx: number,
  gy: number,
  dir: number,
  color: string,
  queued: number,
): void {
  const cx = ox + (gx + 0.5) * cell;
  const cy = oy + (gy + 0.5) * cell;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(dir * (Math.PI / 2));

  ctx.fillStyle = color;
  ctx.globalAlpha = 0.35;
  ctx.beginPath();
  ctx.arc(0, 0, cell * 0.55, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;

  ctx.fillStyle = color;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(0, -cell * 0.46);
  ctx.lineTo(cell * 0.32, cell * 0.34);
  ctx.lineTo(0, cell * 0.12);
  ctx.lineTo(-cell * 0.32, cell * 0.34);
  ctx.closePath();
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(7,9,14,0.45)";
  ctx.stroke();

  ctx.fillStyle = "#f7fdff";
  ctx.beginPath();
  ctx.arc(0, 0, cell * 0.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  if (queued !== 0) {
    const turnDir = (dir + (queued < 0 ? 3 : 1)) % 4;
    const ddx = turnDir === 1 ? 1 : turnDir === 3 ? -1 : 0;
    const ddy = turnDir === 2 ? 1 : turnDir === 0 ? -1 : 0;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cx + ddx * cell * 0.85, cy + ddy * cell * 0.85, Math.max(3, cell * 0.18), 0, Math.PI * 2);
    ctx.fill();
  }
}
