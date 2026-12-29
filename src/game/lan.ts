import { clampColor, cleanName } from "./constants";
import { openLanBus, type LanBus, type LanServerEvent } from "./lan-bus";

/** Phone-to-phone on the same Wi-Fi. The host beacons; guests pick a game from the list. */

export type LanCard = {
  id: string;
  name: string;
  color: number;
  status: "linked";
};

export type LanServer = LanServerEvent & { seen: number };

type Rider = { id: string; name: string; color: number; seen: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export async function pack(value: unknown): Promise<string> {
  const json = JSON.stringify(value);
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("deflate"));
  const buf = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = "";
  for (let i = 0; i < buf.length; i += 0x8000) {
    binary += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export async function unpack(b64: string): Promise<unknown> {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return JSON.parse(await new Response(stream).text()) as unknown;
}

export function splitCode(payload: string): string[] {
  const size = 1400;
  const n = Math.max(1, Math.ceil(payload.length / size));
  const token = Math.random().toString(36).slice(2, 6);
  const parts: string[] = [];
  for (let i = 0; i < n; i += 1) {
    parts.push(`R1|${token}|${i}|${n}|${payload.slice(i * size, (i + 1) * size)}`);
  }
  return parts;
}

export function createAssembler(): (line: string) => string | null {
  let token = "";
  let parts: string[] = [];
  return (text: string) => {
    const match = /^R1\|([a-z0-9]+)\|(\d+)\|(\d+)\|([A-Za-z0-9+/=]+)$/.exec(text.trim());
    if (!match) return null;
    const tok = match[1] ?? "";
    const index = Number(match[2]);
    const count = Number(match[3]);
    const data = match[4] ?? "";
    if (!tok || count < 1 || index < 0 || index >= count) return null;
    if (tok !== token || parts.length !== count) {
      token = tok;
      parts = Array.from({ length: count }, () => "");
    }
    parts[index] = data;
    if (parts.some((part) => part.length === 0)) return null;
    return parts.join("");
  };
}

export function absorbText(push: (line: string) => string | null, text: string): string | null {
  const lines = text
    .split(/\s+/)
    .map((line) => line.trim())
    .filter(Boolean);
  let found: string | null = null;
  for (const line of lines) {
    const next = push(line);
    if (next) found = next;
  }
  return found;
}

export class LanHost {
  readonly selfId = `h${Math.random().toString(36).slice(2, 10)}`;
  onMessage: (from: string, data: unknown) => void = () => {};
  private readonly riders = new Map<string, Rider>();
  private readonly socketOf = new Map<string, string>();
  private readonly gameOf = new Map<string, string>();
  private readonly name: string;
  private readonly color: number;
  private readonly emit: () => void;
  private bus: LanBus | null = null;
  private unlisten: Array<() => void> = [];
  private timer = 0;
  private locked = false;
  private closed = false;

  constructor(name: string, color: number, emit: () => void) {
    this.name = cleanName(name);
    this.color = clampColor(color);
    this.emit = emit;
  }

  cards(): LanCard[] {
    return [...this.riders.values()].map((rider) => ({
      id: rider.id,
      name: rider.name,
      color: rider.color,
      status: "linked",
    }));
  }

  linked(): { id: string; name: string; color: number }[] {
    return [...this.riders.values()].map((rider) => ({ id: rider.id, name: rider.name, color: rider.color }));
  }

  async start(): Promise<void> {
    if (this.closed) return;
    const bus = await openLanBus();
    if (this.closed) {
      bus.close();
      return;
    }
    this.bus = bus;
    this.unlisten.push(
      bus.on("message", (row) => this.ingest(row.peerId, row.text)),
      bus.on("peerGone", (row) => this.drop(row.peerId)),
    );
    this.timer = window.setInterval(() => this.prune(), 1000);
    await bus.startHost({ id: this.selfId, name: this.name, color: this.color });
    if (this.closed) bus.close();
  }

  lock(): void {
    this.locked = true;
  }

  broadcast(data: unknown): void {
    const text = JSON.stringify(data);
    void this.bus?.send({ peerId: "*", text }).catch(() => {});
  }

  close(): void {
    this.closed = true;
    if (this.timer) window.clearInterval(this.timer);
    this.timer = 0;
    for (const off of this.unlisten) off();
    this.unlisten = [];
    this.bus?.close();
    this.bus = null;
    this.riders.clear();
  }

  private drop(transportId: string): void {
    const gameId = this.gameOf.get(transportId) ?? transportId;
    this.gameOf.delete(transportId);
    this.socketOf.delete(gameId);
    if (!this.riders.delete(gameId)) return;
    this.emit();
  }

  private prune(): void {
    const now = Date.now();
    let changed = false;
    for (const [id, rider] of this.riders) {
      if (now - rider.seen > 4500) {
        const transportId = this.socketOf.get(id) ?? id;
        this.riders.delete(id);
        this.socketOf.delete(id);
        this.gameOf.delete(transportId);
        void this.bus?.disconnect({ peerId: transportId }).catch(() => {});
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  private ingest(transportId: string, text: string): void {
    let data: unknown;
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      return;
    }
    if (!isRecord(data) || typeof data.k !== "string") return;
    if (data.k === "hello") {
      const gameId = typeof data.id === "string" && data.id.length > 0 ? data.id.slice(0, 24) : transportId;
      const known = this.riders.has(gameId);
      if ((this.locked || this.riders.size >= 5) && !known) {
        void this.bus?.send({ peerId: transportId, text: JSON.stringify({ k: this.locked ? "busy" : "full" }) }).catch(() => {});
        void this.bus?.disconnect({ peerId: transportId }).catch(() => {});
        return;
      }
      this.socketOf.set(gameId, transportId);
      this.gameOf.set(transportId, gameId);
      this.riders.set(gameId, {
        id: gameId,
        name: cleanName(typeof data.name === "string" ? data.name : "Rider"),
        color: clampColor(typeof data.color === "number" ? Math.floor(data.color) : 0),
        seen: Date.now(),
      });
      this.emit();
      return;
    }
    const gameId = this.gameOf.get(transportId);
    if (!gameId) return;
    const rider = this.riders.get(gameId);
    if (!rider) return;
    rider.seen = Date.now();
    if (data.k === "ping") {
      void this.bus?.send({ peerId: transportId, text: JSON.stringify({ k: "pong" }) }).catch(() => {});
      return;
    }
    this.onMessage(rider.id, data);
  }
}

export class LanGuest {
  readonly selfId = `g${Math.random().toString(36).slice(2, 10)}`;
  linked = false;
  failed = false;
  note = "";
  servers: LanServer[] = [];
  onMessage: (data: unknown) => void = () => {};
  private readonly name: string;
  private readonly color: number;
  private readonly emit: () => void;
  private bus: LanBus | null = null;
  private unlisten: Array<() => void> = [];
  private timer = 0;
  private ping = 0;
  private closed = false;
  private lastHeard = 0;
  private hostId = "";

  constructor(name: string, color: number, emit: () => void) {
    this.name = cleanName(name);
    this.color = clampColor(color);
    this.emit = emit;
  }

  async start(): Promise<void> {
    if (this.closed) return;
    const bus = await openLanBus();
    if (this.closed) {
      bus.close();
      return;
    }
    this.bus = bus;
    this.unlisten.push(
      bus.on("server", (row) => this.see(row)),
      bus.on("message", (row) => this.ingest(row.text)),
      bus.on("peerGone", () => this.lose("Lost the host. Look for the game again.")),
    );
    this.timer = window.setInterval(() => this.prune(), 1000);
    await bus.startBrowse({ id: this.selfId });
    if (this.closed) bus.close();
  }

  async connect(server: LanServer): Promise<string | null> {
    if (!this.bus) return "Still looking for games.";
    this.failed = false;
    this.note = "";
    try {
      await this.bus.connect({ id: server.id, host: server.host, port: server.port });
    } catch {
      this.failed = true;
      this.note = "Couldn't join that game. Stay on the same Wi-Fi and try again.";
      this.emit();
      return this.note;
    }
    this.hostId = server.id;
    this.linked = true;
    this.lastHeard = Date.now();
    this.bus.send({
      peerId: "host",
      text: JSON.stringify({ k: "hello", id: this.selfId, name: this.name, color: this.color }),
    });
    if (this.ping) window.clearInterval(this.ping);
    this.ping = window.setInterval(() => {
      if (this.linked) void this.bus?.send({ peerId: "host", text: JSON.stringify({ k: "ping" }) }).catch(() => {});
    }, 1000);
    this.emit();
    return null;
  }

  send(data: unknown): void {
    void this.bus?.send({ peerId: "host", text: JSON.stringify(data) }).catch(() => {});
  }

  close(): void {
    this.closed = true;
    if (this.timer) window.clearInterval(this.timer);
    if (this.ping) window.clearInterval(this.ping);
    this.timer = 0;
    this.ping = 0;
    for (const off of this.unlisten) off();
    this.unlisten = [];
    this.bus?.close();
    this.bus = null;
  }

  private see(row: LanServerEvent): void {
    const name = cleanName(row.name);
    const next = this.servers.filter((server) => server.id !== row.id);
    next.push({ ...row, name, seen: Date.now() });
    next.sort((a, b) => a.name.localeCompare(b.name));
    this.servers = next;
    if (this.linked && row.id === this.hostId) this.lastHeard = Date.now();
    this.emit();
  }

  private prune(): void {
    const now = Date.now();
    const next = this.servers.filter((server) => now - server.seen < 3500);
    if (next.length !== this.servers.length) {
      this.servers = next;
      this.emit();
    }
    if (this.linked && this.lastHeard && now - this.lastHeard > 5000) {
      this.lose("Lost the host. Look for the game again.");
    }
  }

  private lose(note: string): void {
    if (!this.linked && this.failed) return;
    this.linked = false;
    this.failed = true;
    this.note = note;
    this.hostId = "";
    this.emit();
  }

  private ingest(text: string): void {
    let data: unknown;
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      return;
    }
    this.lastHeard = Date.now();
    if (!isRecord(data) || typeof data.k !== "string") return;
    if (data.k === "pong" || data.k === "ping") return;
    if (data.k === "full") {
      this.lose("That game is full.");
      return;
    }
    if (data.k === "busy") {
      this.lose("That game already started.");
      return;
    }
    this.onMessage(data);
  }
}
