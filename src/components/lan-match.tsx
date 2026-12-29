import { useEffect, useRef, useState } from "react";
import { chooseTurn } from "@/game/ai";
import { buzz, sfx, unlockAudio } from "@/game/audio";
import { assignColors, BIKE_COLORS, BOT_NAMES, pipClass } from "@/game/constants";
import { pullTurn, resetInput } from "@/game/input";
import { LanGuest, LanHost, type LanCard, type LanServer } from "@/game/lan";
import { lanOnDevice } from "@/game/lan-bus";
import { parseMsg, acceptSnap, buildSnap, type LobbyPlayer, type Snap } from "@/game/protocol";
import { drawArena, Fx } from "@/game/render";
import { awardRound, DEFAULT_GOAL, roundHeadline, seriesChampion } from "@/game/score";
import {
  COLS,
  ROWS,
  countdownLabel,
  createMatch,
  step,
  takeStep,
  unrle,
  type Bike,
  type Rider,
  type Sim,
} from "@/game/sim";
import { GoalPicker, MatchScreen, type HudRider, type MatchResult } from "@/components/match-screen";

type Props = {
  role: "host" | "guest";
  name: string;
  color: number;
  muted: boolean;
  onToggleMute: () => void;
  onLeave: () => void;
};

type Mode = "lobby" | "browse" | "wait" | "live";

function hudOf(bikes: Bike[], youId: string, scores: Map<string, number>): HudRider[] {
  return bikes.map((bike) => ({
    id: bike.id,
    name: bike.name,
    color: bike.color,
    alive: bike.alive,
    place: bike.place,
    you: bike.id === youId,
    score: scores.get(bike.id) ?? 0,
  }));
}

function resultOf(snap: Snap, youId: string, waiting?: string): MatchResult {
  const rows = snap.bikes
    .map((bike) => ({
      id: bike.id,
      name: bike.name,
      color: bike.color,
      alive: bike.alive,
      place: bike.place,
      you: bike.id === youId,
      score: bike.score,
      gain: bike.gain,
    }))
    .sort((a, b) => (a.place || 99) - (b.place || 99));
  const winner = snap.bikes.find((bike) => bike.id === snap.winnerId);
  const champion = snap.bikes.find((bike) => bike.id === snap.championId);
  return {
    title: roundHeadline(youId, snap.winnerId, winner?.name ?? null, snap.championId, champion?.name ?? null),
    rows,
    goal: snap.goal,
    round: snap.round,
    seriesWon: Boolean(snap.championId),
    waiting,
  };
}

export function LanMatch({ role, name, color, muted, onToggleMute, onLeave }: Props) {
  const onPhone = lanOnDevice();
  const [mode, setMode] = useState<Mode>(role === "host" ? "lobby" : "browse");
  const [cards, setCards] = useState<LanCard[]>([]);
  const [servers, setServers] = useState<LanServer[]>([]);
  const [note, setNote] = useState("");
  const [fill, setFill] = useState(true);
  const [goal, setGoal] = useState(DEFAULT_GOAL);
  const [riders, setRiders] = useState<HudRider[]>([]);
  const [hz, setHz] = useState(9);
  const [phase, setPhase] = useState("lobby");
  const [result, setResult] = useState<MatchResult | null>(null);
  const [joining, setJoining] = useState("");
  const [room, setRoom] = useState<LobbyPlayer[]>([]);
  const [hostId, setHostId] = useState("");

  const fillRef = useRef(true);
  const hostRef = useRef<LanHost | null>(null);
  const guestRef = useRef<LanGuest | null>(null);
  const modeRef = useRef<Mode>(mode);
  const inbox = useRef<{ from: string; data: unknown }[]>([]);
  const simRef = useRef<Sim | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const youIdRef = useRef("");
  const ghosts = useRef(new Map<string, Bike>());
  const gridRef = useRef(new Uint8Array(COLS * ROWS));
  const snapAt = useRef(0);
  const hzRef = useRef(9);
  const phaseRef = useRef("lobby");
  const tickRef = useRef(-1);
  const overHandled = useRef(false);
  const countHeard = useRef(-1);
  const syncRef = useRef<() => void>(() => {});
  const scoresRef = useRef(new Map<string, number>());
  const gainsRef = useRef(new Map<string, number>());
  const goalRef = useRef(DEFAULT_GOAL);
  const roundRef = useRef(0);
  const championRef = useRef<string | null>(null);
  const settledRef = useRef(false);
  const seenRound = useRef(0);
  const overPulse = useRef(0);
  const roomSig = useRef("");
  goalRef.current = goal;

  modeRef.current = mode;
  syncRef.current = () => {
    const host = hostRef.current;
    if (host) setCards(host.cards());
    const guest = guestRef.current;
    if (!guest) return;
    setServers(guest.servers);
    if (guest.failed) {
      setNote(guest.note);
      if (modeRef.current === "live") {
        setResult({ title: guest.note || "Lost the Wi-Fi link", rows: [] });
        return;
      }
      if (modeRef.current !== "browse") setMode("browse");
      return;
    }
    if (guest.linked && modeRef.current === "browse") setMode("wait");
  };

  useEffect(() => {
    let dead = false;
    if (role === "host") {
      const host = new LanHost(name, color, () => syncRef.current());
      host.onMessage = (from, data) => inbox.current.push({ from, data });
      hostRef.current = host;
      youIdRef.current = host.selfId;
      host.start().catch(() => {
        if (!dead) setNote("Couldn't broadcast. Check Wi-Fi, then leave and host again.");
      });
      return () => {
        dead = true;
        host.close();
      };
    }
    const guest = new LanGuest(name, color, () => syncRef.current());
    guest.onMessage = (data) => inbox.current.push({ from: "", data });
    guestRef.current = guest;
    youIdRef.current = guest.selfId;
    guest.start().catch(() => {
      if (!dead) setNote("Couldn't listen for games. Check Wi-Fi and try again.");
    });
    return () => {
      dead = true;
      guest.close();
    };
  }, [color, name, role]);

  useEffect(() => {
    const fx = new Fx();
    let last = performance.now();
    let acc = 0;
    let aliveSig = "";
    let raf = 0;

    const applySnap = (snap: Snap) => {
      if (!acceptSnap(seenRound.current, tickRef.current, snap)) return;
      if (snap.round !== seenRound.current) {
        seenRound.current = snap.round;
        overHandled.current = false;
        countHeard.current = -1;
      }
      tickRef.current = snap.tick;
      snapAt.current = performance.now();
      hzRef.current = snap.hz;
      setHz(snap.hz);
      unrle(snap.grid, gridRef.current);
      const next = new Map<string, Bike>();
      for (const row of snap.bikes) {
        const prev = ghosts.current.get(row.id);
        if (prev?.alive && !row.alive) {
          fx.burst(row.x, row.y, BIKE_COLORS[row.color] ?? "#e8f4ff");
          if (row.id === youIdRef.current) {
            sfx.crash();
            buzz(36);
          }
        }
        next.set(row.id, {
          id: row.id,
          name: row.name,
          color: row.color,
          bot: row.bot,
          x: row.x,
          y: row.y,
          px: prev ? prev.x : row.x,
          py: prev ? prev.y : row.y,
          dir: row.dir,
          alive: row.alive,
          queued: row.q,
          place: row.place,
          crashX: row.x,
          crashY: row.y,
        });
      }
      ghosts.current = next;
      const bikes = [...next.values()];
      const totals = new Map(snap.bikes.map((bike) => [bike.id, bike.score]));
      setRiders(hudOf(bikes, youIdRef.current, totals));
      if (snap.phase === "countdown" && snap.countdown > 0 && snap.countdown !== countHeard.current) {
        countHeard.current = snap.countdown;
        sfx.tick(snap.countdown);
      }
      if (snap.phase === "play" && phaseRef.current !== "play") {
        sfx.go();
        fx.flash("GO", performance.now());
      }
      phaseRef.current = snap.phase;
      setPhase(snap.phase);
      if (modeRef.current !== "live") {
        modeRef.current = "live";
        setMode("live");
      }
      if (snap.phase === "over") {
        const waiting = snap.championId
          ? "Still connected. Waiting for the host to start a new series."
          : "Still connected. Waiting for the next round.";
        if (!overHandled.current) {
          overHandled.current = true;
          if (snap.championId === youIdRef.current || (!snap.championId && snap.winnerId === youIdRef.current)) sfx.win();
          else sfx.lose();
        }
        setResult(resultOf(snap, youIdRef.current, waiting));
      } else {
        overHandled.current = false;
        setResult(null);
      }
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      fx.tick(dt);

      while (inbox.current.length > 0) {
        const item = inbox.current.shift();
        if (!item) break;
        const msg = parseMsg(item.data);
        if (!msg) continue;
        if (role === "host" && msg.k === "in") {
          const bike = simRef.current?.bikes.find((row) => row.id === item.from);
          if (bike?.alive && simRef.current?.phase !== "over") bike.queued = msg.turn;
        }
        if (role === "guest" && msg.k === "lobby") {
          const sig = `${msg.hostId}|${msg.players.map((player) => `${player.id}:${player.color}:${player.name}`).join(",")}`;
          if (sig !== roomSig.current) {
            roomSig.current = sig;
            setHostId(msg.hostId);
            setRoom(msg.players);
          }
          continue;
        }
        if (role === "guest" && msg.k === "snap") applySnap(msg);
      }

      const sim = simRef.current;
      if (role === "host" && sim) {
        const turn = sim.phase === "over" ? 0 : pullTurn();
        const me = sim.bikes.find((bike) => bike.id === youIdRef.current);
        if (turn && me?.alive) {
          me.queued = turn;
          sfx.turn();
          buzz(12);
        }
        const pace = takeStep(acc, dt, sim.hz, sim.phase !== "over");
        acc = pace.acc;
        if (pace.step) {
          const ev = step(sim, chooseTurn);
          if (ev.countdown) sfx.tick(ev.countdown);
          for (const id of ev.died) {
            const bike = sim.bikes.find((row) => row.id === id);
            if (!bike) continue;
            fx.burst(bike.crashX, bike.crashY, BIKE_COLORS[bike.color] ?? "#e8f4ff");
            if (id === youIdRef.current) {
              sfx.crash();
              buzz(36);
            }
          }
          if (ev.go) {
            sfx.go();
            fx.flash("GO", performance.now());
          }
          if (ev.speedUp) {
            sfx.speed();
            fx.flash("FASTER", performance.now());
            setHz(sim.hz);
          }
          if (ev.over) settle(sim);
          hostRef.current?.broadcast(snapOf(sim));
        } else if (sim.phase === "over" && now - overPulse.current > 400) {
          overPulse.current = now;
          hostRef.current?.broadcast(snapOf(sim));
        }
        const sig = sim.bikes.map((bike) => (bike.alive ? "1" : "0") + bike.place).join("");
        if (sig !== aliveSig) {
          aliveSig = sig;
          setRiders(hudOf(sim.bikes, youIdRef.current, scoresRef.current));
          setPhase(sim.phase);
        }
        const canvas = canvasRef.current;
        if (canvas) {
          drawArena(
            canvas,
            {
              grid: sim.grid,
              bikes: sim.bikes,
              alpha: sim.phase === "play" ? Math.min(1, acc * sim.hz) : 1,
              youId: youIdRef.current,
              phase: sim.phase,
              countdown: countdownLabel(sim),
            },
            fx,
            now,
          );
        }
      } else if (role === "guest" && modeRef.current === "live") {
        const turn = phaseRef.current === "over" ? 0 : pullTurn();
        if (turn) {
          guestRef.current?.send({ k: "in", turn });
          sfx.turn();
          buzz(12);
        }
        const canvas = canvasRef.current;
        const bikes = [...ghosts.current.values()];
        if (canvas && bikes.length > 0) {
          drawArena(
            canvas,
            {
              grid: gridRef.current,
              bikes,
              alpha: Math.min(1, ((now - snapAt.current) / 1000) * hzRef.current),
              youId: youIdRef.current,
              phase: phaseRef.current === "countdown" || phaseRef.current === "over" ? phaseRef.current : "play",
              countdown: phaseRef.current === "countdown" ? countHeard.current : 0,
            },
            fx,
            now,
          );
        }
      }

      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [role]);

  useEffect(() => {
    if (role !== "host") return;
    const send = () => {
      if (modeRef.current !== "lobby") return;
      const host = hostRef.current;
      if (!host) return;
      const linked = host.linked();
      const assigned = assignColors([
        { id: host.selfId, want: color },
        ...linked.map((rider) => ({ id: rider.id, want: rider.color })),
      ]);
      host.broadcast({
        k: "lobby",
        hostId: host.selfId,
        code: "",
        fill: fillRef.current,
        players: [
          { id: host.selfId, name, color: assigned.get(host.selfId) ?? color, state: "linked" },
          ...linked.map((rider) => ({
            id: rider.id,
            name: rider.name,
            color: assigned.get(rider.id) ?? rider.color,
            state: "linked" as const,
          })),
        ],
      });
    };
    send();
    const id = window.setInterval(send, 700);
    return () => window.clearInterval(id);
  }, [role, cards, color, name, fill]);

  async function joinServer(server: LanServer) {
    const guest = guestRef.current;
    if (!guest || joining) return;
    setJoining(server.id);
    setNote("");
    unlockAudio();
    const err = await guest.connect(server);
    setJoining("");
    if (err) {
      setNote(err);
      setMode("browse");
      return;
    }
    setMode("wait");
  }

  function snapOf(sim: Sim) {
    return buildSnap(sim, {
      round: roundRef.current,
      goal: goalRef.current,
      championId: championRef.current,
      scores: scoresRef.current,
      gains: gainsRef.current,
    });
  }

  function settle(sim: Sim) {
    if (settledRef.current) return;
    settledRef.current = true;
    const awarded = awardRound(scoresRef.current, sim.bikes);
    scoresRef.current = awarded.scores;
    gainsRef.current = awarded.gains;
    championRef.current = seriesChampion(sim.bikes, awarded.scores, goalRef.current);
    const you = youIdRef.current;
    if (championRef.current === you || (!championRef.current && sim.winnerId === you)) sfx.win();
    else sfx.lose();
    setPhase("over");
    setRiders(hudOf(sim.bikes, you, scoresRef.current));
    setResult(resultOf(snapOf(sim), you));
  }

  function startMatch() {
    const host = hostRef.current;
    if (!host) return;
    if (championRef.current) {
      scoresRef.current = new Map();
      gainsRef.current = new Map();
      championRef.current = null;
    }
    const linkedRiders = host.linked();
    const assigned = assignColors([
      { id: host.selfId, want: color },
      ...linkedRiders.map((rider) => ({ id: rider.id, want: rider.color })),
    ]);
    const humans: Rider[] = [{ id: host.selfId, name, color: assigned.get(host.selfId) ?? color, bot: false }];
    for (const rider of linkedRiders) {
      if (humans.length >= 6) break;
      humans.push({
        id: rider.id,
        name: rider.name,
        color: assigned.get(rider.id) ?? 0,
        bot: false,
      });
    }
    if (humans.length < 2 && !fillRef.current) return;
    const used = new Set(humans.map((rider) => rider.color));
    const matchRiders = [...humans];
    if (fillRef.current) {
      let bi = 0;
      while (matchRiders.length < 6 && bi < BOT_NAMES.length) {
        let botColor = 0;
        for (let c = 0; c < 6; c += 1) {
          if (!used.has(c)) {
            botColor = c;
            break;
          }
        }
        used.add(botColor);
        matchRiders.push({ id: `bot-${bi}`, name: BOT_NAMES[bi] ?? "Bot", color: botColor, bot: true });
        bi += 1;
      }
    }
    if (matchRiders.length < 2) return;
    host.lock();
    resetInput();
    unlockAudio();
    roundRef.current += 1;
    settledRef.current = false;
    const sim = createMatch(matchRiders, true);
    simRef.current = sim;
    overHandled.current = false;
    seenRound.current = roundRef.current;
    tickRef.current = sim.tick;
    setResult(null);
    setRiders(hudOf(sim.bikes, host.selfId, scoresRef.current));
    setPhase("countdown");
    setHz(9);
    setMode("live");
    sfx.tick(3);
    host.broadcast(snapOf(sim));
  }

  const linked = cards.length;
  const canStart = fill || linked >= 1;
  const seatColors = assignColors([
    { id: "host", want: color },
    ...cards.map((card) => ({ id: card.id, want: card.color })),
  ]);

  if (mode === "live") {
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
        onRematch={role === "host" ? startMatch : undefined}
        rematchLabel={result?.seriesWon ? "New series" : "Next round"}
        extra={
          result?.seriesWon && role === "host" ? (
            <GoalPicker
              value={goal}
              onChange={(next) => {
                goalRef.current = next;
                setGoal(next);
              }}
            />
          ) : undefined
        }
        watchNote={role === "guest" && !riders.some((rider) => rider.you) ? "Waiting for your bike." : undefined}
      />
    );
  }

  return (
    <div className="mx-auto flex h-dvh w-full max-w-lg flex-col px-5" data-game="ribbon" data-phase="lan">
      <header className="pt-safe flex items-center justify-between pb-2">
        <button type="button" className="h-11 px-1 text-sm text-muted" onClick={onLeave}>
          Back
        </button>
        <p className="font-display text-xs tracking-widest text-primary">SAME WI-FI</p>
        <span className="w-12" />
      </header>
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto pb-6">
        {note ? <p className="text-center text-sm text-fg">{note}</p> : null}

        {mode === "browse" && role === "guest" ? (
          <>
            <div className="flex items-center justify-center gap-2 text-sm text-primary">
              <span className="size-2 animate-pulse rounded-full bg-primary" />
              Looking for games
            </div>
            <p className="text-pretty text-center text-sm text-muted">
              {onPhone
                ? "Stay on the same Wi-Fi as the host. Their game shows up here. Internet can be off."
                : "Stay on the same Wi-Fi as the host. Phone-to-phone games show up when each phone is running the Ribbon app."}
            </p>
            {servers.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted">
                No games yet. Ask the host to tap Host on Wi-Fi.
              </p>
            ) : (
              <ul className="flex flex-col gap-2" aria-live="polite">
                {servers.map((server) => (
                  <li key={server.id}>
                    <button
                      type="button"
                      disabled={joining !== ""}
                      className="flex h-16 w-full items-center gap-3 rounded-xl border border-border bg-surface px-4 text-left disabled:opacity-50"
                      onClick={() => void joinServer(server)}
                    >
                      <span className={`size-3 shrink-0 rounded-full ${pipClass(server.color)}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-display text-lg text-fg">{server.name}</span>
                        <span className="text-xs tracking-widest text-muted">
                          {server.players === 1 ? "1 RIDER" : `${server.players} RIDERS`}
                        </span>
                      </span>
                      <span className="font-display text-sm font-bold tracking-widest text-primary">
                        {joining === server.id ? "…" : "JOIN"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}

        {mode === "wait" ? (
          <>
            <p className="text-center font-display text-lg text-fg">Waiting for the host to start</p>
            <ul className="flex flex-col gap-2">
              {(room.length > 0
                ? room
                : [{ id: youIdRef.current || "you", name, color, state: "linked" as const }]
              ).map((player) => (
                <li key={player.id} className="flex items-center gap-3 rounded-xl border border-border bg-surface px-3 py-3">
                  <span className={`size-3 shrink-0 rounded-full ${pipClass(player.color)}`} />
                  <span className="min-w-0 flex-1 truncate text-fg">
                    {player.name}
                    {player.id === youIdRef.current ? " · you" : ""}
                    {player.id === hostId ? " · host" : ""}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : null}

        {mode === "lobby" && role === "host" ? (
          <>
            <div className="flex items-center justify-center gap-2 text-sm text-primary">
              <span className="size-2 animate-pulse rounded-full bg-primary" />
              Broadcasting on this Wi-Fi
            </div>
            <p className="text-pretty text-center text-sm text-muted">
              {onPhone
                ? "Other phones tap Join on Wi-Fi and pick this game. Internet can be off."
                : "Other phones need the Ribbon app on this same Wi-Fi. They tap Join on Wi-Fi and pick this game."}
            </p>
            <ul className="flex flex-col gap-2">
              <li className="flex items-center gap-3 rounded-xl border border-border bg-surface px-3 py-3">
                <span className={`size-3 rounded-full ${pipClass(seatColors.get("host") ?? color)}`} />
                <span className="flex-1 text-fg">{name} · you · host</span>
                <span className="text-xs tracking-widest text-muted">LINKED</span>
              </li>
              {cards.map((card) => (
                <li key={card.id} className="flex items-center gap-3 rounded-xl border border-border bg-surface px-3 py-3">
                  <span className={`size-3 rounded-full ${pipClass(seatColors.get(card.id) ?? card.color)}`} />
                  <span className="flex-1 text-fg">{card.name}</span>
                  <span className="text-xs tracking-widest text-muted">JOINED</span>
                </li>
              ))}
            </ul>
            <button
              type="button"
              role="switch"
              aria-checked={fill}
              className="flex h-12 items-center justify-between rounded-xl border border-border bg-surface px-4 text-sm text-fg"
              onClick={() => {
                fillRef.current = !fillRef.current;
                setFill(fillRef.current);
              }}
            >
              Fill empty bikes with bots
              <span className={`h-6 w-11 rounded-full p-0.5 ${fill ? "bg-primary" : "bg-surface-2"}`}>
                <span className={`block size-5 rounded-full bg-fg ${fill ? "ml-auto" : ""}`} />
              </span>
            </button>
            <GoalPicker
              value={goal}
              onChange={(next) => {
                goalRef.current = next;
                setGoal(next);
              }}
            />
            <button
              type="button"
              disabled={!canStart}
              className="h-14 rounded-xl bg-primary font-display text-base font-bold text-primary-ink disabled:opacity-40"
              onClick={startMatch}
            >
              Start match
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}
