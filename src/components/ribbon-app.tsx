import { useEffect, useState } from "react";
import { cleanCode, cleanName, COLOR_NAMES, makeCode, pipClass } from "@/game/constants";
import { isMuted, setMuted, unlockAudio } from "@/game/audio";
import { LocalMatch } from "@/components/local-match";
import { NetMatch } from "@/components/net-match";
import { LanMatch } from "@/components/lan-match";

type Screen =
  | { kind: "menu" }
  | { kind: "join" }
  | { kind: "practice" }
  | { kind: "lan"; role: "host" | "guest" }
  | { kind: "net"; role: "host" | "guest"; code: string };

export function RibbonApp() {
  const [screen, setScreen] = useState<Screen>({ kind: "menu" });
  const [name, setName] = useState("Rider");
  const [color, setColor] = useState(0);
  const [code, setCode] = useState("");
  const [muted, setMutedUi] = useState(false);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem("ribbon-name");
    if (saved) setName(saved);
    const savedColor = Number(localStorage.getItem("ribbon-color"));
    if (Number.isInteger(savedColor) && savedColor >= 0 && savedColor < 6) setColor(savedColor);
    const mute = localStorage.getItem("ribbon-mute") === "1";
    setMuted(mute);
    setMutedUi(mute);
    const onDevice = "Capacitor" in window;
    setInstalled(onDevice);
    if (import.meta.env.PROD && "serviceWorker" in navigator && !onDevice) {
      navigator.serviceWorker.register("/ribbon-sw.js").catch(() => {});
    }
  }, []);

  function toggleMute() {
    const next = !isMuted();
    setMuted(next);
    setMutedUi(next);
    localStorage.setItem("ribbon-mute", next ? "1" : "0");
  }

  function rememberColor(next: number) {
    setColor(next);
    localStorage.setItem("ribbon-color", String(next));
  }

  function rememberName(value: string) {
    setName(value.slice(0, 14));
    localStorage.setItem("ribbon-name", value.slice(0, 14));
  }

  if (screen.kind === "practice") {
    return (
      <div className="mx-auto h-dvh w-full max-w-lg">
        <LocalMatch
          name={cleanName(name)}
          color={color}
          muted={muted}
          onToggleMute={toggleMute}
          onLeave={() => setScreen({ kind: "menu" })}
        />
      </div>
    );
  }

  if (screen.kind === "lan") {
    return (
      <LanMatch
        key={`${screen.role}-${cleanName(name)}-${color}`}
        role={screen.role}
        name={cleanName(name)}
        color={color}
        muted={muted}
        onToggleMute={toggleMute}
        onLeave={() => setScreen({ kind: "menu" })}
      />
    );
  }

  if (screen.kind === "net") {
    return (
      <div className="mx-auto h-dvh w-full max-w-lg">
        <NetMatch
          key={`${screen.role}-${screen.code}-${cleanName(name)}-${color}`}
          code={screen.code}
          name={cleanName(name)}
          color={color}
          role={screen.role}
          muted={muted}
          onToggleMute={toggleMute}
          onLeave={() => setScreen({ kind: "menu" })}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto flex h-dvh w-full max-w-lg flex-col overflow-y-auto px-5">
      <div className="pt-safe flex flex-1 flex-col justify-center gap-8 pb-8">
        <header className="text-center">
          <div className="relative mx-auto mb-5 h-16 w-40" aria-hidden>
            <span className="absolute top-8 left-1 h-1 w-28 -rotate-12 rounded-full bg-p0" />
            <span className="absolute top-6 left-8 h-1 w-28 rotate-12 rounded-full bg-p1" />
            <span className="absolute top-7 left-16 size-3 rounded-full bg-fg" />
          </div>
          <p className="font-display text-xs tracking-widest text-primary">SIX-RIDER LIGHT CYCLES</p>
          <h1 className="mt-2 font-display text-5xl font-bold tracking-wide text-fg">Ribbon</h1>
          <p className="mx-auto mt-3 max-w-xs text-pretty text-muted">
            Top-down. Always moving. Tap left or right — last bike riding wins.
          </p>
        </header>

        <label className="flex flex-col gap-2 text-sm text-muted">
          Your name
          <input
            value={name}
            maxLength={14}
            autoComplete="nickname"
            enterKeyHint="done"
            className="h-12 rounded-xl border border-border bg-surface px-4 font-display text-lg text-fg"
            onChange={(e) => rememberName(e.target.value)}
          />
        </label>

        <div className="flex flex-col gap-2">
          <span className="text-sm text-muted">Your color</span>
          <div className="flex gap-2" role="radiogroup" aria-label="Your color">
            {COLOR_NAMES.map((label, index) => (
              <button
                key={label}
                type="button"
                role="radio"
                aria-checked={color === index}
                aria-label={label}
                className={`size-11 rounded-full ${pipClass(index)} ${color === index ? "ring-2 ring-fg ring-offset-2 ring-offset-bg" : ""}`}
                onClick={() => rememberColor(index)}
              />
            ))}
          </div>
          <p className="text-xs text-muted">
            {COLOR_NAMES[color]} dot and trail. If that color is taken, you get the next free one.
          </p>
        </div>

        {screen.kind === "join" ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              unlockAudio();
              const next = cleanCode(code);
              if (next.length !== 4) return;
              setScreen({ kind: "net", role: "guest", code: next });
            }}
          >
            <label className="flex flex-col gap-2 text-sm text-muted">
              Match code
              <input
                value={code}
                inputMode="text"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                maxLength={4}
                placeholder="K7QP"
                aria-label="Match code"
                className="h-14 rounded-xl border border-border bg-surface px-4 text-center font-display text-3xl tracking-widest text-fg uppercase"
                onChange={(e) => setCode(cleanCode(e.target.value))}
              />
            </label>
            <button
              type="submit"
              disabled={cleanCode(code).length !== 4}
              className="h-14 rounded-xl bg-primary font-display text-base font-bold tracking-wide text-primary-ink disabled:opacity-40"
            >
              Join match
            </button>
            <button
              type="button"
              className="h-11 text-sm text-muted"
              onClick={() => setScreen({ kind: "menu" })}
            >
              Back
            </button>
          </form>
        ) : (
          <div className="flex flex-col gap-3">
            <button
              type="button"
              className="h-14 rounded-xl bg-primary font-display text-base font-bold tracking-wide text-primary-ink"
              onClick={() => {
                unlockAudio();
                setScreen({ kind: "lan", role: "host" });
              }}
            >
              Host on Wi-Fi
            </button>
            <button
              type="button"
              className="h-14 rounded-xl border border-border bg-surface font-display text-base font-bold tracking-wide text-fg"
              onClick={() => {
                unlockAudio();
                setScreen({ kind: "lan", role: "guest" });
              }}
            >
              Join on Wi-Fi
            </button>
            <button
              type="button"
              className="h-12 rounded-xl text-sm font-semibold text-muted"
              onClick={() => {
                unlockAudio();
                setScreen({ kind: "practice" });
              }}
            >
              Start practice
            </button>
            {installed ? null : (
              <div className="flex gap-2">
                <button
                  type="button"
                  className="h-11 flex-1 rounded-xl text-sm text-muted"
                  onClick={() => {
                    unlockAudio();
                    setScreen({ kind: "net", role: "host", code: makeCode() });
                  }}
                >
                  Host online
                </button>
                <button
                  type="button"
                  className="h-11 flex-1 rounded-xl text-sm text-muted"
                  onClick={() => {
                    unlockAudio();
                    setScreen({ kind: "join" });
                  }}
                >
                  Join with code
                </button>
              </div>
            )}
          </div>
        )}

        <p className="text-pretty text-center text-sm text-muted">
          {installed
            ? "This copy stays on your phone. Practice and same-Wi-Fi matches work with the internet off."
            : "Open Ribbon on each phone. One phone hosts, the others tap Join on Wi-Fi and pick that game — internet off, same network, up to 6. An online code needs signal on every phone."}
        </p>
      </div>
    </div>
  );
}
