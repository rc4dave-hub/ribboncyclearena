import { useEffect, useRef, useState } from "react";
import { Copy, Share2 } from "lucide-react";
import { chooseTurn } from "@/game/ai";
import { buzz, sfx, unlockAudio } from "@/game/audio";
import { assignColors, BOT_NAMES, BIKE_COLORS, pipClass } from "@/game/constants";
import { pullTurn, resetInput } from "@/game/input";
import { parseMsg, acceptSnap, buildSnap, type LobbyPlayer, type Snap } from "@/game/protocol";
import { drawArena, Fx } from "@/game/render";
import { awardRound, DEFAULT_GOAL, roundHeadline, seriesChampion } from "@/game/score";
import {
  countdownLabel,
  createMatch,
  step,
  takeStep,
  unrle,
  COLS,
  ROWS,
  type Bike,
  type Rider,
  type Sim,
} from "@/game/sim";
import { useP2PRoom } from "@/lib/multiplayer/use-p2p-room";
import { GoalPicker, MatchScreen, type HudRider, type MatchResult } from "@/components/match-screen";

type Props = {
  code: string;
  name: string;
  color: number;
  role: "host" | "guest";
  muted: boolean;
  onToggleMute: () => void;
  onLeave: () => void;
};

type LinkState = LobbyPlayer["state"];

function linkState(connection: string): LinkState {
  if (connection === "connected") return "linked";
  if (connection === "failed") return "blocked";
  return "linking";
}

function hudFromBikes(bikes: Bike[], youId: string, scores: Map<string, number>): HudRider[] {
  return bikes.map((b) => ({
    id: b.id,
    name: b.name,
    color: b.color,
    alive: b.alive,
    place: b.place,
    you: b.id === youId,
    score: scores.get(b.id) ?? 0,
  }));
}

function resultFromSnap(snap: Snap, youId: string, waiting?: string): MatchResult {
  const rows = snap.bikes
    .map((b) => ({
      id: b.id,
      name: b.name,
      color: b.color,
      alive: b.alive,
      place: b.place,
      you: b.id === youId,
      score: b.score,
      gain: b.gain,
    }))
    .sort((a, b) => (a.place || 99) - (b.place || 99));
  const winner = snap.bikes.find((b) => b.id === snap.winnerId);
  const champion = snap.bikes.find((b) => b.id === snap.championId);
  return {
    title: roundHeadline(youId, snap.winnerId, winner?.name ?? null, snap.championId, champion?.name ?? null),
    rows,
    goal: snap.goal,
    round: snap.round,
    seriesWon: Boolean(snap.championId),
    waiting,
  };
}

export function NetMatch({ code, name, color, role, muted, onToggleMute, onLeave }: Props) {
  const room = `r${code}`;
  const p2p = useP2PRoom({ room, name });
  const p2pRef = useRef(p2p);
  p2pRef.current = p2p;

  const [fill, setFill] = useState(true);
  const [goal, setGoal] = useState(DEFAULT_GOAL);
  const fillRef = useRef(true);
  const [roster, setRoster] = useState<LobbyPlayer[]>([]);
  const [status, setStatus] = useState(role === "host" ? "Opening the room…" : "Looking for that code…");
  const [live, setLive] = useState(false);
  const [stalled, setStalled] = useState(false);
  const [full, setFull] = useState(false);
  const [hostLeft, setHostLeft] = useState(false);
  const [copied, setCopied] = useState(false);
  const [riders, setRiders] = useState<HudRider[]>([]);
  const [hz, setHz] = useState(9);
  const [phase, setPhase] = useState("lobby");
  const [result, setResult] = useState<MatchResult | null>(null);
  const [watching, setWatching] = useState(false);
  const [round, setRound] = useState(0);
  const [colorTick, setColorTick] = useState(0);

  const colorWants = useRef(new Map<string, number>());
  const fullSent = useRef(new Set<string>());
  const simRef = useRef<Sim | null>(null);
  const hostIdRef = useRef(role === "host" ? p2p.selfId : "");
  const sawHost = useRef(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rosterRef = useRef<LobbyPlayer[]>([]);
  const liveRef = useRef(false);
  const applySnapRef = useRef<(snap: Snap) => void>(() => {});

  useEffect(() => {
    hostIdRef.current = role === "host" ? p2p.selfId : hostIdRef.current;
  }, [p2p.selfId, role]);

  useEffect(() => {
    if (role !== "guest") return;
    const t = window.setTimeout(() => setStalled(true), 10000);
    return () => window.clearTimeout(t);
  }, [role]);

  useEffect(() => {
    if (role !== "host") return;
    const requests: { id: string; want: number }[] = [{ id: p2p.selfId, want: color }];
    const kept = new Set<string>([p2p.selfId]);
    for (const peer of p2p.peers) {
      if (requests.length >= 6) {
        if (!fullSent.current.has(peer.id)) {
          p2p.send({ k: "full" }, peer.id);
          fullSent.current.add(peer.id);
        }
        continue;
      }
      kept.add(peer.id);
      requests.push({ id: peer.id, want: colorWants.current.get(peer.id) ?? (requests.length % 6) });
    }
    for (const id of [...colorWants.current.keys()]) {
      if (!kept.has(id)) colorWants.current.delete(id);
    }
    const assigned = assignColors(requests);
    const people: LobbyPlayer[] = requests.map((row) => {
      const peer = p2p.peers.find((item) => item.id === row.id);
      return {
        id: row.id,
        name: row.id === p2p.selfId ? name : peer?.name || "Rider",
        color: assigned.get(row.id) ?? 0,
        state: row.id === p2p.selfId ? "linked" : linkState(peer?.connectionState ?? ""),
      };
    });
    rosterRef.current = people;
    setRoster(people);
    if (!p2p.joined) setStatus("Opening the room…");
    else if (!liveRef.current) setStatus("Share the code. Start when the bikes you want are linked.");
  }, [color, colorTick, name, p2p.joined, p2p.peers, p2p.selfId, p2p.send, role]);

  useEffect(() => {
    return p2p.onMessage((from, data) => {
      const msg = parseMsg(data);
      if (!msg) return;
      if (role === "host" && msg.k === "color") {
        if (liveRef.current) return;
        if (colorWants.current.get(from) === msg.color) return;
        colorWants.current.set(from, msg.color);
        setColorTick((n) => n + 1);
        return;
      }
      if (role === "host" && msg.k === "in") {
        const sim = simRef.current;
        if (!sim || sim.phase === "over") return;
        const bike = sim.bikes.find((b) => b.id === from);
        if (bike?.alive) bike.queued = msg.turn;
        return;
      }
      if (role !== "guest") return;
      if (msg.k === "full") {
        setFull(true);
        setStatus("That match already has 6 riders.");
        return;
      }
      if (msg.k === "lobby" && msg.hostId === from) {
        hostIdRef.current = msg.hostId;
        sawHost.current = true;
        setStalled(false);
        setRoster(msg.players);
        rosterRef.current = msg.players;
        setStatus(msg.fill ? "Host will fill empty bikes with bots." : "Waiting for the host to start.");
      }
      if (msg.k === "snap" && from === hostIdRef.current) {
        applySnapRef.current(msg);
      }
    });
  }, [p2p.onMessage, role]);

  useEffect(() => {
    if (role !== "guest") return;
    const send = () => {
      if (liveRef.current) return;
      p2pRef.current.send({ k: "color", color });
    };
    send();
    const id = window.setInterval(send, 700);
    return () => window.clearInterval(id);
  }, [color, role]);

  const ghosts = useRef(new Map<string, Bike>());
  const gridRef = useRef(new Uint8Array(COLS * ROWS));
  const snapAt = useRef(0);
  const hzRef = useRef(9);
  const phaseRef = useRef("lobby");
  const tickRef = useRef(-1);
  const fxRef = useRef<Fx | null>(null);
  const overHandled = useRef(false);
  const countHeard = useRef(-1);
  const scoresRef = useRef(new Map<string, number>());
  const gainsRef = useRef(new Map<string, number>());
  const goalRef = useRef(DEFAULT_GOAL);
  const roundRef = useRef(0);
  const championRef = useRef<string | null>(null);
  const settledRef = useRef(false);
  const seenRound = useRef(0);
  goalRef.current = goal;

  function applySnap(snap: Snap) {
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
    const fx = fxRef.current ?? new Fx();
    fxRef.current = fx;
    const next = new Map<string, Bike>();
    for (const row of snap.bikes) {
      const prev = ghosts.current.get(row.id);
      if (prev?.alive && !row.alive) {
        fx.burst(row.x, row.y, BIKE_COLORS[row.color] ?? "#e8f4ff");
        if (row.id === p2p.selfId) {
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
    const totals = new Map(snap.bikes.map((b) => [b.id, b.score]));
    setRiders(hudFromBikes(bikes, p2p.selfId, totals));
    setWatching(!bikes.some((b) => b.id === p2p.selfId));
    if (snap.phase === "countdown" && snap.countdown !== countHeard.current && snap.countdown > 0) {
      countHeard.current = snap.countdown;
      sfx.tick(snap.countdown);
    }
    if (snap.phase === "play" && phaseRef.current !== "play") {
      sfx.go();
      fx.flash("GO", performance.now());
    }
    phaseRef.current = snap.phase;
    setPhase(snap.phase);
    setLive(true);
    liveRef.current = true;
    if (snap.phase === "over") {
      const waiting = snap.championId
        ? "Still connected. Waiting for the host to start a new series."
        : "Still connected. Waiting for the next round.";
      if (!overHandled.current) {
        overHandled.current = true;
        if (snap.championId === p2p.selfId || (!snap.championId && snap.winnerId === p2p.selfId)) sfx.win();
        else sfx.lose();
      }
      setResult(resultFromSnap(snap, p2p.selfId, waiting));
    } else {
      overHandled.current = false;
      setResult(null);
    }
  }
  applySnapRef.current = applySnap;

  useEffect(() => {
    if (role !== "guest" || !sawHost.current) return;
    const present = p2p.peers.some((p) => p.id === hostIdRef.current);
    if (!present && liveRef.current) setHostLeft(true);
  }, [p2p.peers, role]);

  useEffect(() => {
    if (role !== "host" || liveRef.current) return;
    const id = window.setInterval(() => {
      const msg = {
        k: "lobby" as const,
        hostId: p2pRef.current.selfId,
        code,
        fill: fillRef.current,
        players: rosterRef.current,
      };
      p2pRef.current.send(msg);
    }, 600);
    return () => window.clearInterval(id);
  }, [code, role, round]);

  useEffect(() => {
    if (!live) return;
    unlockAudio();
    resetInput();
    const fx = fxRef.current ?? new Fx();
    fxRef.current = fx;
    let last = performance.now();
    let acc = 0;
    let raf = 0;
    let lastSpeed = 9;

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      fx.tick(dt);
      const turn = pullTurn();

      if (role === "host") {
        const sim = simRef.current;
        if (sim) {
          const me = sim.bikes.find((b) => b.id === p2pRef.current.selfId);
          if (turn && me?.alive && sim.phase !== "over") {
            me.queued = turn;
            sfx.turn();
            buzz(12);
          }
          const pace = takeStep(acc, dt, sim.hz, sim.phase !== "over");
          acc = pace.acc;
          if (pace.step) {
            const before = countdownLabel(sim);
            const ev = step(sim, chooseTurn);
            const after = countdownLabel(sim);
            if (ev.countdown && ev.countdown !== before) sfx.tick(ev.countdown);
            if (after > 0 && after !== before && !ev.countdown && sim.phase === "countdown") sfx.tick(after);
            for (const id of ev.died) {
              const bike = sim.bikes.find((b) => b.id === id);
              if (!bike) continue;
              fx.burst(bike.crashX, bike.crashY, BIKE_COLORS[bike.color] ?? "#e8f4ff");
              if (id === p2pRef.current.selfId) {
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
            publish(sim);
          } else if (sim.phase === "over" && now % 400 < 20) {
            publish(sim);
          }
          const sig = sim.bikes.map((b) => (b.alive ? "1" : "0") + b.place).join("");
          if (sig !== aliveSig.current) {
            aliveSig.current = sig;
            setRiders(hudFromBikes(sim.bikes, p2pRef.current.selfId, scoresRef.current));
          }
          setPhase(sim.phase);
          const canvas = canvasRef.current;
          if (canvas) {
            drawArena(
              canvas,
              {
                grid: sim.grid,
                bikes: sim.bikes,
                alpha: sim.phase === "play" ? Math.min(1, acc * sim.hz) : 1,
                youId: p2pRef.current.selfId,
                phase: sim.phase,
                countdown: countdownLabel(sim),
              },
              fx,
              now,
            );
          }
        }
      } else if (turn && phaseRef.current !== "over") {
        const host = hostIdRef.current;
        if (host) p2pRef.current.send({ k: "in", turn }, host);
        sfx.turn();
        buzz(12);
      }

      if (role === "guest") {
        const canvas = canvasRef.current;
        const bikes = [...ghosts.current.values()];
        if (canvas && bikes.length > 0) {
          const alpha = Math.min(1, ((now - snapAt.current) / 1000) * hzRef.current);
          drawArena(
            canvas,
            {
              grid: gridRef.current,
              bikes,
              alpha,
              youId: p2pRef.current.selfId,
              phase: phaseRef.current === "countdown" || phaseRef.current === "over" ? phaseRef.current : "play",
              countdown: countHeard.current > 0 && phaseRef.current === "countdown" ? countHeard.current : 0,
            },
            fx,
            now,
          );
        }
        if (hzRef.current > lastSpeed) {
          lastSpeed = hzRef.current;
          fx.flash("FASTER", now);
        } else {
          lastSpeed = hzRef.current;
        }
      }

      raf = requestAnimationFrame(frame);
    };

    const aliveSig = { current: "" };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      resetInput();
    };
  }, [live, role, round]);

  function publish(sim: Sim) {
    p2pRef.current.broadcast(
      buildSnap(sim, {
        round: roundRef.current,
        goal: goalRef.current,
        championId: championRef.current,
        scores: scoresRef.current,
        gains: gainsRef.current,
      }),
    );
  }

  function settle(sim: Sim) {
    if (settledRef.current) return;
    settledRef.current = true;
    const awarded = awardRound(scoresRef.current, sim.bikes);
    scoresRef.current = awarded.scores;
    gainsRef.current = awarded.gains;
    championRef.current = seriesChampion(sim.bikes, awarded.scores, goalRef.current);
    const you = p2pRef.current.selfId;
    if (championRef.current === you || (!championRef.current && sim.winnerId === you)) sfx.win();
    else sfx.lose();
    setPhase("over");
    setRiders(hudFromBikes(sim.bikes, you, scoresRef.current));
    setResult(
      resultFromSnap(
        buildSnap(sim, {
          round: roundRef.current,
          goal: goalRef.current,
          championId: championRef.current,
          scores: scoresRef.current,
          gains: gainsRef.current,
        }),
        you,
      ),
    );
  }

  function startMatch() {
    if (championRef.current) {
      scoresRef.current = new Map();
      gainsRef.current = new Map();
      championRef.current = null;
    }
    const humans = rosterRef.current.filter((p) => p.state !== "blocked");
    if (humans.length < 2 && !fillRef.current) return;
    const used = new Set(humans.map((h) => h.color));
    const riders: Rider[] = humans.map((h) => ({
      id: h.id,
      name: h.name,
      color: h.color,
      bot: false,
    }));
    if (fillRef.current) {
      let bi = 0;
      while (riders.length < 6 && bi < BOT_NAMES.length) {
        let color = 0;
        for (let c = 0; c < 6; c++) {
          if (!used.has(c)) {
            color = c;
            break;
          }
        }
        used.add(color);
        riders.push({ id: `bot-${bi}`, name: BOT_NAMES[bi] ?? "Bot", color, bot: true });
        bi += 1;
      }
    }
    if (riders.length < 2) return;
    roundRef.current += 1;
    settledRef.current = false;
    const sim = createMatch(riders, true);
    simRef.current = sim;
    overHandled.current = false;
    seenRound.current = roundRef.current;
    tickRef.current = sim.tick;
    setResult(null);
    setRiders(hudFromBikes(sim.bikes, p2p.selfId, scoresRef.current));
    setWatching(false);
    setPhase("countdown");
    setHz(9);
    setLive(true);
    liveRef.current = true;
    sfx.tick(3);
    setRound((n) => n + 1);
    publish(sim);
  }

  async function copyCode() {
    const text = `Join my Ribbon match. Code ${code}`;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      setCopied(false);
    }
    return text;
  }

  async function shareCode() {
    const text = `Join my Ribbon match. Code ${code}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: "Ribbon", text });
        return;
      } catch {
        /* user dismissed or share failed — fall through to copy */
      }
    }
    await copyCode();
  }

  if (!live) {
    const linked = roster.filter((p) => p.state === "linked").length;
    const canStart = role === "host" && (linked >= 2 || (fill && linked >= 1));
    return (
      <div className="mx-auto flex h-dvh w-full max-w-lg flex-col px-5" data-game="ribbon" data-phase="lobby">
        <header className="pt-safe flex items-center justify-between pb-2">
          <button type="button" className="h-11 px-1 text-sm text-muted" onClick={onLeave}>
            Back
          </button>
          <p className="font-display text-xs tracking-widest text-primary">
            {role === "host" ? "HOSTING" : "JOINING"}
          </p>
          <span className="w-12" />
        </header>

        <div className="flex flex-1 flex-col justify-center gap-6 overflow-y-auto pb-6">
          <div className="text-center">
            <p className="text-sm text-muted">Match code</p>
            <p className="mt-1 font-display text-6xl font-bold tracking-widest text-fg tabular-nums">{code}</p>
            {role === "host" ? (
              <div className="mt-4 flex justify-center gap-2">
                <button
                  type="button"
                  className="inline-flex h-11 items-center gap-2 rounded-full border border-border bg-surface px-4 text-sm text-fg"
                  onClick={() => void copyCode()}
                >
                  <Copy className="size-4" />
                  {copied ? "Copied" : "Copy"}
                </button>
                <button
                  type="button"
                  className="inline-flex h-11 items-center gap-2 rounded-full border border-border bg-surface px-4 text-sm text-fg"
                  onClick={() => void shareCode()}
                >
                  <Share2 className="size-4" />
                  Share
                </button>
              </div>
            ) : null}
          </div>

          <p className="text-pretty text-center text-sm text-muted" aria-live="polite">
            {full ? "That match already has 6 riders." : hostLeft ? "The host left." : status}
            {stalled && role === "guest" && !sawHost.current
              ? " No host yet — check the code, and that every phone has this same Ribbon open."
              : ""}
          </p>

          <ul className="flex flex-col gap-2">
            {roster.map((p) => (
              <li
                key={p.id}
                className="flex items-center gap-3 rounded-xl border border-border bg-surface px-3 py-3"
              >
                <span className={`size-3 rounded-full ${pipClass(p.color)}`} />
                <span className="min-w-0 flex-1 truncate text-fg">
                  {p.name}
                  {p.id === p2p.selfId ? " · you" : ""}
                  {role === "host" && p.id === p2p.selfId ? " · host" : ""}
                </span>
                <span className="text-xs uppercase tracking-wider text-muted">
                  {p.state === "linked" ? "Linked" : p.state === "blocked" ? "Blocked" : "Linking"}
                </span>
              </li>
            ))}
            {roster.length === 0 ? <li className="text-center text-sm text-muted">Waiting for riders…</li> : null}
          </ul>

          {role === "host" ? (
            <div className="flex flex-col gap-3">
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
                disabled={!canStart || !p2p.joined}
                className="h-14 rounded-xl bg-primary font-display text-base font-bold tracking-wide text-primary-ink disabled:opacity-40"
                onClick={startMatch}
              >
                Start match
              </button>
              <p className="text-center text-xs text-muted">Up to 6 riders. Same Wi-Fi is the fast path.</p>
            </div>
          ) : (
            <p className="text-center text-sm text-muted">Waiting for the host to start.</p>
          )}
        </div>
      </div>
    );
  }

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
      watchNote={
        hostLeft ? "Host left the match." : watching ? "Watching this round — you’ll ride the next one." : undefined
      }
    />
  );
}
