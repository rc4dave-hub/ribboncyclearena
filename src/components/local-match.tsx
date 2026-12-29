import { useEffect, useRef, useState } from "react";
import { chooseTurn } from "@/game/ai";
import { buzz, sfx, unlockAudio } from "@/game/audio";
import { BIKE_COLORS, BOT_NAMES } from "@/game/constants";
import { pullTurn, resetInput, setHeldKeys, setSteer } from "@/game/input";
import { drawArena, Fx } from "@/game/render";
import { awardRound, DEFAULT_GOAL, roundHeadline, seriesChampion } from "@/game/score";
import { createMatch, step, takeStep, type Rider, type Sim } from "@/game/sim";
import { GoalPicker, MatchScreen, type HudRider, type MatchResult } from "@/components/match-screen";

const YOU = "you";

function practiceRiders(name: string, color: number): Rider[] {
  const riders: Rider[] = [{ id: YOU, name, color, bot: false }];
  let next = 0;
  BOT_NAMES.slice(0, 5).forEach((bot, i) => {
    if (next === color) next += 1;
    riders.push({ id: `bot-${i}`, name: bot, color: next, bot: true });
    next += 1;
  });
  return riders;
}

function toHud(sim: Sim, scores: Map<string, number>): HudRider[] {
  return sim.bikes.map((b) => ({
    id: b.id,
    name: b.name,
    color: b.color,
    alive: b.alive,
    place: b.place,
    you: b.id === YOU,
    score: scores.get(b.id) ?? 0,
  }));
}

function toResult(
  sim: Sim,
  scores: Map<string, number>,
  gains: Map<string, number>,
  championId: string | null,
  goal: number,
  round: number,
): MatchResult {
  const rows = sim.bikes
    .map((b) => ({
      id: b.id,
      name: b.name,
      color: b.color,
      alive: b.alive,
      place: b.place,
      you: b.id === YOU,
      score: scores.get(b.id) ?? 0,
      gain: gains.get(b.id) ?? 0,
    }))
    .sort((a, b) => (a.place || 99) - (b.place || 99));
  const winner = sim.bikes.find((b) => b.id === sim.winnerId);
  const champion = sim.bikes.find((b) => b.id === championId);
  return {
    title: roundHeadline(YOU, sim.winnerId, winner?.name ?? null, championId, champion?.name ?? null),
    rows,
    goal,
    round,
    seriesWon: Boolean(championId),
  };
}

type Props = {
  name: string;
  color: number;
  muted: boolean;
  onToggleMute: () => void;
  onLeave: () => void;
};

export function LocalMatch({ name, color, muted, onToggleMute, onLeave }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [riders, setRiders] = useState<HudRider[]>(() =>
    practiceRiders(name, color).map((r) => ({ ...r, alive: true, place: 0, you: r.id === YOU, score: 0 })),
  );
  const [hz, setHz] = useState(9);
  const [phase, setPhase] = useState("play");
  const [result, setResult] = useState<MatchResult | null>(null);
  const [round, setRound] = useState(0);
  const [goal, setGoal] = useState(DEFAULT_GOAL);
  const scoresRef = useRef(new Map<string, number>());
  const gainsRef = useRef(new Map<string, number>());
  const championRef = useRef<string | null>(null);
  const goalRef = useRef(DEFAULT_GOAL);
  const seriesKey = useRef("");
  goalRef.current = goal;

  useEffect(() => {
    unlockAudio();
    resetInput();
    const key = `${name}:${color}`;
    if (seriesKey.current !== key) {
      seriesKey.current = key;
      scoresRef.current = new Map();
      gainsRef.current = new Map();
      championRef.current = null;
    }
    const sim = createMatch(practiceRiders(name, color), false);
    const fx = new Fx();
    fx.flash("GO", performance.now());
    sfx.go();
    let last = performance.now();
    let acc = 0;
    let aliveSig = "";
    let raf = 0;

    window.__controlsTest = {
      getYaw: () => {
        const bike = sim.bikes.find((b) => b.id === YOU);
        return bike ? -bike.dir * (Math.PI / 2) : 0;
      },
      getSpeed: () => {
        const bike = sim.bikes.find((b) => b.id === YOU);
        return sim.phase === "play" && bike?.alive ? 1 : 0;
      },
      setKeys: (codes) => setHeldKeys(codes),
      setSteer: (v) => setSteer(v),
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      fx.tick(dt);

      const turn = pullTurn();
      const me = sim.bikes.find((b) => b.id === YOU);
      if (turn && me?.alive && sim.phase !== "over") {
        me.queued = turn;
        sfx.turn();
        buzz(12);
      }

      const pace = takeStep(acc, dt, sim.hz, sim.phase !== "over");
      acc = pace.acc;
      if (pace.step) {
        const ev = step(sim, chooseTurn);
        for (const id of ev.died) {
          const bike = sim.bikes.find((b) => b.id === id);
          if (!bike) continue;
          fx.burst(bike.crashX, bike.crashY, BIKE_COLORS[bike.color] ?? "#e8f4ff");
          if (id === YOU) {
            sfx.crash();
            buzz(36);
          }
        }
        if (ev.speedUp) {
          sfx.speed();
          fx.flash("FASTER", performance.now());
          setHz(sim.hz);
        }
        if (ev.go) sfx.go();
        if (ev.over) {
          const awarded = awardRound(scoresRef.current, sim.bikes);
          scoresRef.current = awarded.scores;
          gainsRef.current = awarded.gains;
          championRef.current = seriesChampion(sim.bikes, awarded.scores, goalRef.current);
          if (championRef.current === YOU || (!championRef.current && sim.winnerId === YOU)) sfx.win();
          else sfx.lose();
          setPhase("over");
          setResult(toResult(sim, scoresRef.current, gainsRef.current, championRef.current, goalRef.current, round + 1));
        }
      }

      const sig = sim.bikes.map((b) => (b.alive ? "1" : "0") + b.place).join("");
      if (sig !== aliveSig) {
        aliveSig = sig;
        setRiders(toHud(sim, scoresRef.current));
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const alpha = sim.phase === "play" ? Math.min(1, acc * sim.hz) : 1;
        drawArena(
          canvas,
          { grid: sim.grid, bikes: sim.bikes, alpha, youId: YOU, phase: sim.phase, countdown: 0 },
          fx,
          now,
        );
      }
      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      resetInput();
      delete window.__controlsTest;
    };
  }, [color, name, round]);

  return (
    <MatchScreen
      canvasRef={canvasRef}
      riders={riders}
      hz={hz}
      phase={phase}
      muted={muted}
      onToggleMute={onToggleMute}
      onLeave={onLeave}
      result={result}
      onRematch={() => {
        if (championRef.current) {
          scoresRef.current = new Map();
          gainsRef.current = new Map();
          championRef.current = null;
        }
        setResult(null);
        setPhase("play");
        setHz(9);
        setRound((n) => n + 1);
      }}
      rematchLabel={result?.seriesWon ? "New series" : "Next round"}
      extra={
        result?.seriesWon ? (
          <GoalPicker
            value={goal}
            onChange={(next) => {
              goalRef.current = next;
              setGoal(next);
            }}
          />
        ) : undefined
      }
    />
  );
}
