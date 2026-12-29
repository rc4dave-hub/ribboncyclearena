import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { ChevronLeft, ChevronRight, Volume2, VolumeX } from "lucide-react";
import { pipClass } from "@/game/constants";
import { keyDown, keyUp, queuePress } from "@/game/input";
import { unlockAudio } from "@/game/audio";
import { SCORE_GOALS } from "@/game/score";

export type HudRider = {
  id: string;
  name: string;
  color: number;
  alive: boolean;
  place: number;
  you: boolean;
  score?: number;
  gain?: number;
};

export type MatchResult = {
  title: string;
  rows: HudRider[];
  goal?: number;
  round?: number;
  seriesWon?: boolean;
  waiting?: string;
};

type Props = {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  riders: HudRider[];
  hz: number;
  phase: string;
  muted: boolean;
  onToggleMute: () => void;
  onLeave: () => void;
  result: MatchResult | null;
  onRematch?: () => void;
  rematchLabel?: string;
  watchNote?: string;
  extra?: ReactNode;
};

const TURN_CODES = new Set(["KeyA", "KeyD", "ArrowLeft", "ArrowRight"]);

export function GoalPicker({ value, onChange }: { value: number; onChange: (goal: number) => void }) {
  return (
    <div>
      <p className="text-center text-xs tracking-widest text-muted">FIRST TO</p>
      <div className="mt-2 grid grid-cols-4 gap-2" role="radiogroup" aria-label="Score to win">
        {SCORE_GOALS.map((goal) => {
          const on = goal === value;
          return (
            <button
              key={goal}
              type="button"
              role="radio"
              aria-checked={on}
              className={`h-12 rounded-xl border font-display text-sm font-bold ${on ? "border-primary bg-primary text-primary-ink" : "border-border bg-surface text-fg"}`}
              onClick={() => onChange(goal)}
            >
              {goal}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-center text-xs text-muted">Last bike standing scores 80. First crash scores 0.</p>
    </div>
  );
}

export function MatchScreen({
  canvasRef,
  riders,
  hz,
  phase,
  muted,
  onToggleMute,
  onLeave,
  result,
  onRematch,
  rematchLabel,
  watchNote,
  extra,
}: Props) {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.repeat || !TURN_CODES.has(e.code)) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      e.preventDefault();
      keyDown(e.code);
    };
    const up = (e: KeyboardEvent) => {
      if (!TURN_CODES.has(e.code)) return;
      keyUp(e.code);
    };
    const blur = () => {
      keyUp("KeyA");
      keyUp("KeyD");
      keyUp("ArrowLeft");
      keyUp("ArrowRight");
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const alive = riders.filter((r) => r.alive).length;
  const you = riders.find((r) => r.you);
  const playing = phase !== "over";
  const [closedRound, setClosedRound] = useState<number | null>(null);
  const roundKey = result?.round ?? 0;
  const boardOpen = phase === "over" && Boolean(result) && closedRound !== roundKey;

  return (
    <div className="flex h-dvh flex-col bg-bg" data-game="ribbon" data-phase={phase}>
      <header className="pt-safe flex shrink-0 items-center gap-3 px-4 pb-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5" aria-label="Riders">
          {riders.map((r) => (
            <span
              key={r.id}
              title={r.name}
              className={`rounded-full ${pipClass(r.color)} ${r.alive ? "" : "opacity-25"} ${r.you ? "size-4 ring-2 ring-fg ring-offset-2 ring-offset-bg" : "size-3"}`}
            />
          ))}
          {you ? (
            <span className={`rounded-full px-3 py-1 font-display text-sm font-bold tracking-widest text-bg ${pipClass(you.color)}`}>
              YOU
            </span>
          ) : null}
          {you && (you.score ?? 0) > 0 ? (
            <span className="font-display text-sm tabular-nums text-fg">{you.score}</span>
          ) : null}
          <span className="ml-1 font-display text-sm tabular-nums text-muted">
            {alive} up{hz > 9 ? " · fast" : ""}
          </span>
        </div>
        <button
          type="button"
          className="grid size-11 place-items-center rounded-full border border-border bg-surface text-fg"
          aria-label={muted ? "Unmute" : "Mute"}
          aria-pressed={muted}
          onClick={onToggleMute}
        >
          {muted ? <VolumeX className="size-5" /> : <Volume2 className="size-5" />}
        </button>
        <button
          type="button"
          className="h-11 rounded-full border border-border bg-surface px-3 text-sm text-muted"
          onClick={onLeave}
        >
          Leave
        </button>
      </header>

      <div className="relative min-h-0 flex-1">
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full touch-none" />
        {watchNote && !result ? (
          <p className="pointer-events-none absolute inset-x-0 top-3 text-center text-sm text-muted">{watchNote}</p>
        ) : null}
        {result && !boardOpen ? (
          <div className="absolute inset-x-0 top-3 flex justify-center px-4">
            <button
              type="button"
              className="h-11 rounded-full border border-border bg-surface/95 px-4 text-sm text-fg backdrop-blur-sm"
              onClick={() => setClosedRound(null)}
            >
              Scores
            </button>
          </div>
        ) : null}
        {result && boardOpen ? (
          <div className="absolute inset-0 flex items-end justify-center p-4 sm:items-center">
            <div className="w-full max-w-sm rounded-2xl border border-border bg-surface/95 p-5 backdrop-blur-sm">
              <p className="font-display text-xs tracking-widest text-primary">ROUND OVER</p>
              <h2 className="mt-1 text-balance font-display text-2xl font-bold text-fg">{result.title}</h2>
              {result.goal ? (
                <p className="mt-1 text-sm text-muted">
                  Round {result.round || 1} · first to {result.goal}
                </p>
              ) : null}
              <ol className="mt-4 flex max-h-48 flex-col gap-2 overflow-y-auto">
                {result.rows.map((row) => (
                  <li key={row.id} className="flex items-center gap-3 text-sm">
                    <span className="w-6 font-display tabular-nums text-muted">{row.place > 0 ? row.place : "–"}</span>
                    <span className={`size-2.5 rounded-full ${pipClass(row.color)}`} />
                    <span className={`min-w-0 flex-1 truncate ${row.you ? "font-semibold text-fg" : "text-fg"}`}>
                      {row.name}
                      {row.you ? " · you" : ""}
                    </span>
                    <span className="font-display text-xs tabular-nums text-muted">+{row.gain ?? 0}</span>
                    <span className="w-8 text-right font-display text-sm tabular-nums text-fg">{row.score ?? 0}</span>
                  </li>
                ))}
              </ol>
              {result.waiting ? <p className="mt-3 text-sm text-muted">{result.waiting}</p> : null}
              {extra ? <div className="mt-4">{extra}</div> : null}
              <div className="mt-5 flex gap-2">
                {onRematch ? (
                  <button
                    type="button"
                    className="h-12 flex-1 rounded-xl bg-primary font-display text-sm font-bold tracking-wide text-primary-ink"
                    onClick={onRematch}
                  >
                    {rematchLabel ?? "Ride again"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="h-12 flex-1 rounded-xl bg-primary font-display text-sm font-bold tracking-wide text-primary-ink"
                    onClick={() => setClosedRound(roundKey)}
                  >
                    Close
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <p className="shrink-0 pb-1 text-center text-xs text-muted">
        <span className="ribbon-keys hidden sm:inline">A or ← left · D or → right</span>
        <span className="ribbon-tap">
          <span className="hidden sm:inline"> · </span>
          Tap to turn 90°
        </span>
      </p>
      <div className="ribbon-turns pb-safe flex shrink-0 gap-3 px-3">
        <button
          type="button"
          disabled={!playing}
          aria-label="Turn left"
          className="flex h-24 flex-1 items-center justify-center gap-2 rounded-2xl border border-border bg-surface font-display text-xl font-bold tracking-wide text-fg active:bg-primary active:text-primary-ink disabled:opacity-40"
          onPointerDown={(e) => {
            if (!playing) return;
            e.preventDefault();
            unlockAudio();
            queuePress(-1);
          }}
        >
          <ChevronLeft className="size-7" />
          Left
        </button>
        <button
          type="button"
          disabled={!playing}
          aria-label="Turn right"
          className="flex h-24 flex-1 items-center justify-center gap-2 rounded-2xl border border-border bg-surface font-display text-xl font-bold tracking-wide text-fg active:bg-primary active:text-primary-ink disabled:opacity-40"
          onPointerDown={(e) => {
            if (!playing) return;
            e.preventDefault();
            unlockAudio();
            queuePress(1);
          }}
        >
          Right
          <ChevronRight className="size-7" />
        </button>
      </div>
    </div>
  );
}
