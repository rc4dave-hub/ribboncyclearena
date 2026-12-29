"use strict";

const dgram = require("dgram");
const net = require("net");
const os = require("os");

const UDP_PORT = 47821;
const TCP_PORT = 47822;

function cleanName(name) {
  const text = String(name || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, 14);
  return text || "Rider";
}

function cleanId(id) {
  const text = String(id || "");
  return /^[A-Za-z0-9]{1,16}$/.test(text) ? text : "";
}

function broadcasts() {
  const targets = new Set(["255.255.255.255"]);
  const faces = os.networkInterfaces();
  for (const list of Object.values(faces)) {
    for (const info of list || []) {
      const v4 = info.family === "IPv4" || info.family === 4;
      if (!v4 || info.internal) continue;
      const ip = String(info.address || "").split(".").map(Number);
      const mask = String(info.netmask || "255.255.255.0").split(".").map(Number);
      if (ip.length !== 4 || mask.length !== 4 || ip.some(Number.isNaN) || mask.some(Number.isNaN)) continue;
      targets.add(ip.map((octet, i) => (octet | (~mask[i] & 255)) & 255).join("."));
    }
  }
  return [...targets];
}

function writeLine(socket, text) {
  if (!socket || socket.destroyed) return;
  const clean = String(text).replace(/[\r\n]/g, " ");
  if (!clean || clean.length > 800000) return;
  socket.write(clean + "\n");
}

class LanEngine {
  constructor(emit) {
    this.emit = emit;
    this.hosting = false;
    this.browsing = false;
    this.hostId = "";
    this.hostName = "Rider";
    this.hostColor = 0;
    this.listenPort = TCP_PORT;
    this.peers = new Map();
    this.peerSeq = 1;
    this.server = null;
    this.beaconSock = null;
    this.listenSock = null;
    this.beaconTimer = null;
    this.guest = null;
  }

  startHost(opts = {}) {
    this.stopHost();
    const id = cleanId(opts.id) || "h" + Math.floor(Math.random() * 0xfffffff).toString(16);
    const color = Number.isInteger(opts.color) && opts.color >= 0 && opts.color <= 5 ? opts.color : 0;
    this.hosting = true;
    this.hostId = id;
    this.hostName = cleanName(opts.name);
    this.hostColor = color;
    return new Promise((resolve, reject) => {
      this.bindServer()
        .then((bound) => {
          if (!this.hosting) {
            bound.close();
            resolve();
            return;
          }
          this.server = bound.server;
          this.listenPort = bound.port;
          this.beaconSock = dgram.createSocket("udp4");
          this.beaconSock.on("error", () => {});
          this.beaconSock.bind(() => {
            try {
              this.beaconSock.setBroadcast(true);
            } catch {
              /* still try directed broadcasts */
            }
            this.sendBeacon();
            this.beaconTimer = setInterval(() => this.sendBeacon(), 800);
          });
          resolve({ port: this.listenPort });
        })
        .catch((err) => {
          this.hosting = false;
          reject(err instanceof Error ? err : new Error("Couldn't broadcast on this Wi-Fi"));
        });
    });
  }

  stopHost() {
    this.hosting = false;
    if (this.beaconTimer) clearInterval(this.beaconTimer);
    this.beaconTimer = null;
    if (this.beaconSock) {
      try {
        this.beaconSock.close();
      } catch {
        /* already closed */
      }
    }
    this.beaconSock = null;
    if (this.server) this.server.close();
    this.server = null;
    for (const socket of this.peers.values()) socket.destroy();
    this.peers.clear();
  }

  startBrowse() {
    this.stopBrowse();
    this.browsing = true;
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    this.listenSock = sock;
    let opened = false;
    sock.on("error", () => {
      if (!opened) return;
    });
    sock.on("message", (msg, rinfo) => this.onBeacon(msg, rinfo));
    return new Promise((resolve, reject) => {
      sock.once("error", () => {
        if (opened) return;
        this.browsing = false;
        reject(new Error("Couldn't listen for games"));
      });
      sock.bind(UDP_PORT, () => {
        opened = true;
        try {
          sock.setBroadcast(true);
        } catch {
          /* receive still works on most stacks */
        }
        resolve();
      });
    });
  }

  stopBrowse() {
    this.browsing = false;
    if (this.listenSock) {
      try {
        this.listenSock.close();
      } catch {
        /* already closed */
      }
    }
    this.listenSock = null;
  }

  connect(opts = {}) {
    const host = typeof opts.host === "string" ? opts.host : "";
    const port = Number(opts.port);
    if (!host || host === "local" || port < TCP_PORT || port > TCP_PORT + 7) {
      return Promise.reject(new Error("That game isn't on the network"));
    }
    this.closeGuest();
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host, port, family: 4 });
      let settled = false;
      const fail = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (this.guest === socket) this.guest = null;
        reject(new Error("Couldn't join that game"));
      };
      const timer = setTimeout(fail, 4000);
      socket.once("error", fail);
      socket.once("connect", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.setNoDelay(true);
        socket.setKeepAlive(true);
        this.guest = socket;
        this.readLoop(socket, "host", () => {
          if (this.guest === socket) this.guest = null;
          this.emit("peerGone", { peerId: "host" });
        });
        resolve();
      });
    });
  }

  send(opts = {}) {
    const text = typeof opts.text === "string" ? opts.text : "";
    const peerId = typeof opts.peerId === "string" ? opts.peerId : "*";
    if (this.guest) {
      writeLine(this.guest, text);
      return Promise.resolve();
    }
    if (peerId === "*") {
      for (const socket of this.peers.values()) writeLine(socket, text);
    } else {
      const socket = this.peers.get(peerId);
      if (socket) writeLine(socket, text);
    }
    return Promise.resolve();
  }

  disconnect(opts = {}) {
    const peerId = typeof opts.peerId === "string" ? opts.peerId : "";
    if (this.guest && (peerId === "host" || peerId === "" || !this.peers.has(peerId))) this.closeGuest();
    const socket = peerId ? this.peers.get(peerId) : null;
    if (socket) {
      this.peers.delete(peerId);
      socket.destroy();
    }
    return Promise.resolve();
  }

  stopAll() {
    this.stopHost();
    this.stopBrowse();
    this.closeGuest();
    return Promise.resolve();
  }

  bindServer() {
    const tryPort = (i) => {
      if (i >= 8) return Promise.reject(new Error("Couldn't broadcast on this Wi-Fi"));
      const port = TCP_PORT + i;
      return new Promise((resolve) => {
        const server = net.createServer((socket) => this.onClient(socket));
        const fail = () => {
          server.close();
          resolve(tryPort(i + 1));
        };
        server.once("error", fail);
        server.listen(port, "0.0.0.0", () => {
          server.removeListener("error", fail);
          server.on("error", () => {});
          resolve({ server, port });
        });
      });
    };
    return tryPort(0);
  }

  onClient(socket) {
    if (this.peers.size >= 5) {
      writeLine(socket, '{"k":"full"}');
      socket.end();
      return;
    }
    socket.setNoDelay(true);
    socket.setKeepAlive(true);
    const peerId = "p" + this.peerSeq++;
    this.peers.set(peerId, socket);
    this.readLoop(socket, peerId, () => {
      if (this.peers.get(peerId) === socket) this.peers.delete(peerId);
      this.emit("peerGone", { peerId });
    });
  }

  readLoop(socket, peerId, onClose) {
    let buf = "";
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      onClose();
    };
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (buf.length > 800000) {
        buf = "";
        socket.destroy();
        return;
      }
      let idx = buf.indexOf("\n");
      while (idx >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, "");
        buf = buf.slice(idx + 1);
        if (line) this.emit("message", { peerId, text: line });
        idx = buf.indexOf("\n");
      }
    });
    socket.on("close", finish);
    socket.on("error", () => socket.destroy());
  }

  sendBeacon() {
    if (!this.hosting || !this.beaconSock) return;
    const payload = Buffer.from(
      JSON.stringify({
        g: "ribbon",
        v: 1,
        id: this.hostId,
        name: this.hostName,
        port: this.listenPort,
        players: this.peers.size + 1,
        color: this.hostColor,
      }),
    );
    for (const target of broadcasts()) {
      try {
        this.beaconSock.send(payload, UDP_PORT, target);
      } catch {
        /* skip a dead interface */
      }
    }
  }

  onBeacon(msg, rinfo) {
    if (!this.browsing) return;
    let obj;
    try {
      obj = JSON.parse(msg.toString("utf8"));
    } catch {
      return;
    }
    if (!obj || obj.g !== "ribbon") return;
    const id = cleanId(obj.id);
    if (!id || id === this.hostId) return;
    const port = Number(obj.port);
    if (port < TCP_PORT || port > TCP_PORT + 7) return;
    if (!rinfo || rinfo.family !== "IPv4" || !rinfo.address) return;
    let players = Number(obj.players);
    let color = Number(obj.color);
    if (!Number.isFinite(players) || players < 1) players = 1;
    if (!Number.isInteger(color) || color < 0 || color > 5) color = 0;
    this.emit("server", {
      id,
      name: cleanName(obj.name),
      host: rinfo.address,
      port,
      players: Math.floor(players),
      color,
    });
  }

  closeGuest() {
    if (!this.guest) return;
    const socket = this.guest;
    this.guest = null;
    socket.destroy();
  }
}

module.exports = { LanEngine, UDP_PORT, TCP_PORT };
