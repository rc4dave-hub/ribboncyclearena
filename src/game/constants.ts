/** Player identity colors. Canvas reads the hex; DOM uses the matching `bg-p*` tokens. */
export const BIKE_COLORS = ["#2ee6ff", "#ff3d8a", "#ffc43d", "#b6ff3c", "#c084fc", "#ff6a2c"] as const;

export const PIP_CLASS = ["bg-p0", "bg-p1", "bg-p2", "bg-p3", "bg-p4", "bg-p5"] as const;

export const COLOR_NAMES = ["Cyan", "Magenta", "Amber", "Lime", "Violet", "Orange"] as const;

export const BOT_NAMES = ["Vex", "Nyx", "Ion", "Kite", "Hex", "Rust"] as const;

export function clampColor(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n >= BIKE_COLORS.length) return 0;
  return n;
}

/** Earlier riders keep a requested color. Later riders get the next free one. */
export function assignColors(requests: { id: string; want: number }[]): Map<string, number> {
  const used = new Set<number>();
  const out = new Map<string, number>();
  for (const row of requests) {
    let color = clampColor(row.want);
    if (used.has(color)) {
      color = 0;
      for (let c = 0; c < BIKE_COLORS.length; c += 1) {
        if (!used.has(c)) {
          color = c;
          break;
        }
      }
    }
    used.add(color);
    out.set(row.id, color);
  }
  return out;
}

export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function makeCode(): string {
  let s = "";
  for (let i = 0; i < 4; i++) {
    s += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return s;
}

export function cleanCode(raw: string): string {
  return raw
    .toUpperCase()
    .split("")
    .filter((ch) => CODE_ALPHABET.includes(ch))
    .join("")
    .slice(0, 4);
}

export function cleanName(raw: string): string {
  const t = raw.replace(/\s+/g, " ").trim().slice(0, 14);
  return t.length > 0 ? t : "Rider";
}

export function pipClass(color: number): string {
  return PIP_CLASS[color] ?? "bg-muted";
}
