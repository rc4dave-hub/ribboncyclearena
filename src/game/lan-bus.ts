/** Local game transport. Phones use the native Wi-Fi beacon; a browser falls back to same-device tabs. */

export type LanServerEvent = { id: string; name: string; host: string; port: number; players: number; color: number };
export type LanMessageEvent = { peerId: string; text: string };
export type LanGoneEvent = { peerId: string };

type Handler = {
  server: (data: LanServerEvent) => void;
  message: (data: LanMessageEvent) => void;
  peerGone: (data: LanGoneEvent) => void;
};

export interface LanBus {
  readonly native: boolean;
  startHost(opts: { id: string; name: string; color?: number }): Promise<void>;
  stopHost(): Promise<void>;
  startBrowse(opts?: { id?: string }): Promise<void>;
  stopBrowse(): Promise<void>;
  connect(opts: { id: string; host: string; port: number }): Promise<void>;
  send(opts: { peerId: string; text: string }): Promise<void>;
  disconnect(opts: { peerId: string }): Promise<void>;
  close(): void;
  on<K extends keyof Handler>(event: K, fn: Handler[K]): () => void;
}

type CapBridge = {
  isNativePlatform?: () => boolean;
  isPluginAvailable?: (name: string) => boolean;
  nativePromise?: (plugin: string, method: string, options?: Record<string, unknown>) => Promise<unknown>;
  addListener?: (
    plugin: string,
    event: string,
    cb: (data: unknown) => void,
  ) => Promise<{ remove: () => Promise<void> } | void> | { remove: () => Promise<void> } | void;
};

function bridge(): CapBridge | null {
  if (typeof window === "undefined") return null;
  const cap = (window as unknown as { Capacitor?: CapBridge }).Capacitor;
  if (!cap?.isNativePlatform?.() || !cap.nativePromise) return null;
  return cap;
}

export function lanOnDevice(): boolean {
  return bridge() != null;
}

type Wire =
  | { t: "b"; id: string; name: string; players: number; color: number }
  | { t: "m"; to: string; from: string; text: string };

export function createBrowserBus(): LanBus {
  const listeners: { [K in keyof Handler]: Set<Handler[K]> } = {
    server: new Set(),
    message: new Set(),
    peerGone: new Set(),
  };
  let channel: BroadcastChannel | null = null;
  let beacon: number | null = null;
  let hostId = "";
  let hostName = "";
  let hostColor = 0;
  let guestId = "";
  let linkedHost = "";
  const peers = new Set<string>();

  const emit = <K extends keyof Handler>(event: K, data: Parameters<Handler[K]>[0]) => {
    for (const fn of listeners[event]) (fn as (row: typeof data) => void)(data);
  };

  const ensure = () => {
    if (channel || typeof BroadcastChannel === "undefined") return;
    channel = new BroadcastChannel("ribbon-lan-v1");
    channel.onmessage = (ev: MessageEvent<Wire>) => {
      const wire = ev.data;
      if (!wire || typeof wire !== "object") return;
      if (wire.t === "b" && guestId && wire.id !== guestId) {
        emit("server", {
          id: wire.id,
          name: wire.name,
          host: "local",
          port: 1,
          players: wire.players > 0 ? wire.players : 1,
          color: wire.color >= 0 && wire.color <= 5 ? wire.color : 0,
        });
        return;
      }
      if (wire.t !== "m") return;
      if (hostId && wire.to === hostId && wire.from !== hostId) {
        peers.add(wire.from);
        emit("message", { peerId: wire.from, text: wire.text });
        return;
      }
      if (linkedHost && wire.from === linkedHost && (wire.to === guestId || wire.to === "*")) {
        emit("message", { peerId: "host", text: wire.text });
      }
    };
  };

  return {
    native: false,
    async startHost(opts) {
      hostId = opts.id;
      hostName = opts.name;
      hostColor = opts.color ?? 0;
      ensure();
      if (beacon != null) clearInterval(beacon);
      const ping = () =>
        channel?.postMessage({
          t: "b",
          id: hostId,
          name: hostName,
          players: peers.size + 1,
          color: hostColor,
        } satisfies Wire);
      ping();
      beacon = setInterval(ping, 800) as unknown as number;
    },
    async stopHost() {
      if (beacon != null) clearInterval(beacon);
      beacon = null;
      hostId = "";
      peers.clear();
    },
    async startBrowse(opts?: { id?: string }) {
      if (opts?.id) guestId = opts.id;
      else if (!guestId) guestId = `g${Math.random().toString(36).slice(2, 8)}`;
      ensure();
    },
    async stopBrowse() {
      guestId = linkedHost ? guestId : "";
    },
    async connect(opts) {
      ensure();
      linkedHost = opts.id;
    },
    async send(opts) {
      if (!channel) return;
      if (hostId) {
        const targets = opts.peerId === "*" ? ["*"] : [opts.peerId];
        for (const to of targets) channel.postMessage({ t: "m", to, from: hostId, text: opts.text } satisfies Wire);
        return;
      }
      if (linkedHost && guestId) {
        channel.postMessage({ t: "m", to: linkedHost, from: guestId, text: opts.text } satisfies Wire);
      }
    },
    async disconnect(opts) {
      peers.delete(opts.peerId);
      emit("peerGone", { peerId: opts.peerId });
    },
    close() {
      if (beacon != null) clearInterval(beacon);
      beacon = null;
      channel?.close();
      channel = null;
      hostId = "";
      guestId = "";
      linkedHost = "";
      peers.clear();
    },
    on(event, fn) {
      listeners[event].add(fn);
      return () => listeners[event].delete(fn);
    },
  };
}

function asRecord(data: unknown): Record<string, unknown> | null {
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
}

export function createNativeBus(cap: CapBridge): LanBus {
  const listeners: { [K in keyof Handler]: Set<Handler[K]> } = {
    server: new Set(),
    message: new Set(),
    peerGone: new Set(),
  };
  const handles: Array<{ remove: () => Promise<void> }> = [];

  const emit = <K extends keyof Handler>(event: K, data: Parameters<Handler[K]>[0]) => {
    for (const fn of listeners[event]) (fn as (row: typeof data) => void)(data);
  };

  const call = async (method: string, options?: Record<string, unknown>) => {
    if (!cap.nativePromise) throw new Error("Wi-Fi bridge missing");
    await cap.nativePromise("RibbonLan", method, options ?? {});
  };

  const listen = async () => {
    if (handles.length > 0 || !cap.addListener) return;
    const pairs: Array<[keyof Handler, (data: unknown) => void]> = [
      [
        "server",
        (data) => {
          const row = asRecord(data);
          if (!row || typeof row.id !== "string" || typeof row.name !== "string") return;
          const host = typeof row.host === "string" ? row.host : "";
          const port = typeof row.port === "number" ? row.port : 0;
          const players = typeof row.players === "number" && row.players > 0 ? Math.floor(row.players) : 1;
          const color = typeof row.color === "number" ? Math.max(0, Math.min(5, Math.floor(row.color))) : 0;
          if (!host || port <= 0) return;
          emit("server", { id: row.id, name: row.name, host, port, players, color });
        },
      ],
      [
        "message",
        (data) => {
          const row = asRecord(data);
          if (!row || typeof row.peerId !== "string" || typeof row.text !== "string") return;
          emit("message", { peerId: row.peerId, text: row.text });
        },
      ],
      [
        "peerGone",
        (data) => {
          const row = asRecord(data);
          if (!row || typeof row.peerId !== "string") return;
          emit("peerGone", { peerId: row.peerId });
        },
      ],
    ];
    for (const [event, fn] of pairs) {
      const handle = await cap.addListener("RibbonLan", event, fn);
      if (handle && typeof handle === "object" && "remove" in handle) handles.push(handle);
    }
  };

  return {
    native: true,
    async startHost(opts) {
      await listen();
      await call("startHost", { id: opts.id, name: opts.name, color: opts.color ?? 0 });
    },
    async stopHost() {
      await call("stopHost");
    },
    async startBrowse() {
      await listen();
      await call("startBrowse");
    },
    async stopBrowse() {
      await call("stopBrowse");
    },
    async connect(opts) {
      await listen();
      await call("connect", { host: opts.host, port: opts.port });
    },
    async send(opts) {
      await call("send", { peerId: opts.peerId, text: opts.text });
    },
    async disconnect(opts) {
      await call("disconnect", { peerId: opts.peerId });
    },
    close() {
      void call("stopAll").catch(() => {});
      for (const handle of handles) void handle.remove().catch(() => {});
      handles.length = 0;
    },
    on(event, fn) {
      listeners[event].add(fn);
      return () => listeners[event].delete(fn);
    },
  };
}

export async function openLanBus(): Promise<LanBus> {
  const cap = bridge();
  if (cap?.nativePromise) return createNativeBus(cap);
  return createBrowserBus();
}
