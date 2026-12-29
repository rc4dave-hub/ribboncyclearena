"use strict";

const { app, BrowserWindow, ipcMain } = require("electron");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { LanEngine } = require("./lan");

if (process.env.RIBBON_NO_SANDBOX === "1") app.commandLine.appendSwitch("no-sandbox");

const ROOT = path.join(__dirname, "www");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let win = null;
let engine = null;

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let rel = "/index.html";
      try {
        rel = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
      } catch {
        res.writeHead(400);
        res.end();
        return;
      }
      if (rel === "/") rel = "/index.html";
      const file = path.resolve(ROOT, "." + rel);
      if (!file.startsWith(ROOT + path.sep) && file !== ROOT) {
        res.writeHead(403);
        res.end();
        return;
      }
      fs.readFile(file, (err, buf) => {
        if (err) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
        res.end(buf);
      });
    });
    const port = Number(process.env.RIBBON_PORT) || 0;
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: typeof addr === "object" && addr ? addr.port : port });
    });
  });
}

function emit(event, data) {
  if (win && !win.isDestroyed()) win.webContents.send("lan:" + event, data);
}

const CALLS = new Set(["startHost", "stopHost", "startBrowse", "stopBrowse", "connect", "send", "disconnect", "stopAll"]);

ipcMain.handle("ribbon-lan", (_evt, method, options) => {
  if (!engine || !CALLS.has(method)) throw new Error("Wi-Fi bridge missing");
  return engine[method](options || {});
});

async function open() {
  engine = new LanEngine(emit);
  const { port } = await serve();
  win = new BrowserWindow({
    width: 480,
    height: 900,
    minWidth: 360,
    minHeight: 640,
    title: "Ribbon",
    backgroundColor: "#07090E",
    autoHideMenuBar: true,
    icon: path.join(__dirname, "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.webContents.on("dom-ready", () => {
    win.webContents.insertCSS(
      ".ribbon-turns,.ribbon-tap{display:none!important}.ribbon-keys{display:inline!important}",
    );
  });
  await win.loadURL("http://127.0.0.1:" + port + "/");
}

app.on("second-instance", () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(open);

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  if (engine) engine.stopAll();
});
