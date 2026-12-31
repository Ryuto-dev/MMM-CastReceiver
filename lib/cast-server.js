"use strict";

/**
 * MMM-CastReceiver signaling server.
 *
 * Serves the sender web page over HTTPS and relays WebRTC SDP between the
 * sender browser (WebSocket on this server) and the MagicMirror frontend
 * (via node_helper socket notifications -> relayFromFrontend()).
 *
 * Events:
 *   "offer"  { type:"offer", sdp, audio }  forwarded to the frontend
 *   "stop"   { type:"stop", reason }       forwarded to the frontend
 *   "status" status object                 state changed
 */

const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { WebSocketServer, WebSocket } = require("ws");
const { isIpAllowed } = require("./network");
const pkg = require("../package.json");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

const MAX_SDP_LENGTH = 200 * 1024;
const PIN_MAX_ATTEMPTS = 5;
const HEARTBEAT_INTERVAL_MS = 15000;

function safeStringEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ha = crypto.createHash("sha256").update(a, "utf8").digest();
  const hb = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

function isValidSdp(sdp) {
  return typeof sdp === "string" && sdp.length > 0 && sdp.length <= MAX_SDP_LENGTH && sdp.startsWith("v=0");
}

class CastServer extends EventEmitter {
  /**
   * @param {object} options
   * @param {number} [options.port=8090]
   * @param {string} [options.host="0.0.0.0"]
   * @param {string[]} [options.allowedSubnets]
   * @param {string} [options.pin=""]
   * @param {boolean} [options.audio=false]
   * @param {string} [options.receiverName="MagicMirror"]
   * @param {string} [options.publicDir]
   * @param {string|Buffer} options.cert
   * @param {string|Buffer} options.key
   * @param {(msg: string) => void} [options.log]
   */
  constructor(options) {
    super();
    this.port = Number.isInteger(options.port) ? options.port : 8090;
    this.host = options.host || "0.0.0.0";
    this.allowedSubnets = Array.isArray(options.allowedSubnets) ? options.allowedSubnets : [];
    this.pin = typeof options.pin === "string" ? options.pin : "";
    this.audio = Boolean(options.audio);
    this.receiverName = options.receiverName || "MagicMirror";
    this.publicDir = path.resolve(options.publicDir || path.join(__dirname, "..", "public"));
    this.cert = options.cert;
    this.key = options.key;
    this._log = typeof options.log === "function" ? options.log : () => {};

    this.httpServer = null;
    this.wss = null;
    this._heartbeatTimer = null;

    /** @type {import("ws").WebSocket|null} */
    this.senderWs = null;
    /** @type {"idle"|"pin"|"waiting"|"negotiating"|"streaming"} */
    this.senderState = "idle";
    this.senderPinAttempts = 0;
    this.pendingOffer = null;
  }

  _isActive() {
    return this.senderState === "negotiating" || this.senderState === "streaming";
  }

  _logInfo(message) {
    this._log(message);
  }

  /**
   * Start listening.
   * @returns {Promise<{port: number, host: string}>}
   */
  start() {
    if (this.httpServer) throw new Error("CastServer is already running.");
    return new Promise((resolve, reject) => {
      const server = https.createServer({ key: this.key, cert: this.cert }, (req, res) => {
        this._handleHttpRequest(req, res).catch((err) => {
          this._logInfo(`HTTP handler error: ${err.message}`);
          if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Internal Server Error");
        });
      });

      const onStartupError = (err) => reject(err);
      server.once("error", onStartupError);

      const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 128 * 1024 });

      server.listen(this.port, this.host, () => {
        server.removeListener("error", onStartupError);
        server.on("error", (err) => this._logInfo(`HTTPS server error: ${err.message}`));
        this.httpServer = server;
        this.wss = wss;

        const address = server.address();
        if (address && typeof address === "object") this.port = address.port;

        wss.on("connection", (ws, req) => this._onSenderConnection(ws, req));
        wss.on("error", (err) => this._logInfo(`WebSocket server error: ${err.message}`));

        this._heartbeatTimer = setInterval(() => this._heartbeatTick(), HEARTBEAT_INTERVAL_MS);
        if (typeof this._heartbeatTimer.unref === "function") this._heartbeatTimer.unref();

        resolve({ port: this.port, host: this.host });
      });
    });
  }

  /** Stop the server and close all sender connections. */
  stop() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    if (this.wss) {
      for (const client of this.wss.clients) {
        try {
          client.terminate();
        } catch {
          /* ignore */
        }
      }
      try {
        this.wss.close();
      } catch {
        /* ignore */
      }
      this.wss = null;
    }
    if (this.httpServer) {
      try {
        this.httpServer.close();
      } catch {
        /* ignore */
      }
      this.httpServer = null;
    }
    this.senderWs = null;
    this.senderState = "idle";
    this.pendingOffer = null;
  }

  /**
   * Called by node_helper when the MagicMirror frontend (re)connects.
   * Re-sends a pending offer after a frontend reload, or cancels a stream that
   * was being shown by a previous frontend instance.
   */
  registerFrontend() {
    if (!this.senderWs) return;
    if (this.senderState === "negotiating" && this.pendingOffer) {
      this.emit("offer", { ...this.pendingOffer });
    } else if (this.senderState === "streaming") {
      this.senderState = "waiting";
      this.pendingOffer = null;
      this._sendJson(this.senderWs, { type: "stop", reason: "receiver-reconnected" });
      this.emit("stop", { reason: "receiver-reconnected" });
      this._emitStatus();
    }
  }

  /**
   * Relay a signaling message from the MagicMirror frontend to the sender.
   * @param {{type: string, sdp?: string}} msg
   */
  relayFromFrontend(msg) {
    if (!msg || typeof msg !== "object") return;
    const ws = this.senderWs;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    if (msg.type === "answer") {
      if (this.senderState !== "negotiating") return;
      if (!isValidSdp(msg.sdp)) {
        this._logInfo("Ignored invalid SDP answer from frontend.");
        return;
      }
      this._sendJson(ws, { type: "answer", sdp: msg.sdp });
      return;
    }

    if (msg.type === "stop") {
      if (!this._isActive()) return;
      this.senderState = "waiting";
      this.pendingOffer = null;
      this._sendJson(ws, { type: "stop", reason: "receiver-stopped" });
      this._emitStatus();
    }
  }

  getStatus() {
    return {
      state: this.senderState,
      senderConnected: Boolean(this.senderWs && this.senderWs.readyState === WebSocket.OPEN),
      port: this.port,
      receiverName: this.receiverName,
      audioEnabled: this.audio,
      pinRequired: Boolean(this.pin)
    };
  }

  _emitStatus() {
    this.emit("status", this.getStatus());
  }

  _sendJson(ws, payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch (err) {
      this._logInfo(`Failed to send WebSocket message: ${err.message}`);
    }
  }

  _heartbeatTick() {
    if (!this.wss) return;
    for (const ws of this.wss.clients) {
      if (ws.isAlive === false) {
        try {
          ws.terminate();
        } catch {
          /* ignore */
        }
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        /* ignore */
      }
    }
  }

  async _handleHttpRequest(req, res) {
    const remote = req && req.socket ? req.socket.remoteAddress : "";
    if (!isIpAllowed(remote, this.allowedSubnets)) {
      this._logInfo(`Rejected HTTP request from ${remote || "unknown"} (not in allowedSubnets).`);
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    const method = req.method || "GET";
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", Allow: "GET, HEAD" });
      res.end("Method Not Allowed");
      return;
    }

    let pathname = "/";
    try {
      pathname = decodeURIComponent(new URL(req.url, "https://localhost").pathname);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }

    if (pathname === "/api/info") {
      const body = JSON.stringify({
        receiverName: this.receiverName,
        audioEnabled: this.audio,
        pinRequired: Boolean(this.pin),
        version: pkg.version
      });
      this._writeResponse(res, 200, "application/json; charset=utf-8", body, method === "HEAD");
      return;
    }

    if (pathname === "/") pathname = "/index.html";

    const relative = pathname.replace(/^\/+/, "");
    const isSafe = relative.length > 0 && !relative.includes("..") && /^[A-Za-z0-9._\-/]+$/.test(relative);
    if (!isSafe) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    const filePath = path.resolve(this.publicDir, relative);
    const withinPublic = filePath === this.publicDir || filePath.startsWith(this.publicDir + path.sep);
    if (!withinPublic) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    let data;
    try {
      data = await fs.promises.readFile(filePath);
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "EISDIR")) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      throw err;
    }

    const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    this._writeResponse(res, 200, contentType, data, method === "HEAD");
  }

  _writeResponse(res, status, contentType, body, headOnly) {
    const payload = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
    res.writeHead(status, {
      "Content-Type": contentType,
      "Content-Length": payload.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "display-capture=(self)"
    });
    res.end(headOnly ? undefined : payload);
  }

  _onSenderConnection(ws, req) {
    const remote = req && req.socket ? req.socket.remoteAddress : "";
    if (!isIpAllowed(remote, this.allowedSubnets)) {
      this._logInfo(`Rejected sender from ${remote || "unknown"} (not in allowedSubnets).`);
      this._sendJson(ws, { type: "error", code: "forbidden", message: "This device is not allowed to cast." });
      try {
        ws.close(1008, "forbidden");
      } catch {
        /* ignore */
      }
      return;
    }

    // Only one active session at a time.
    if (this.senderWs && this.senderWs.readyState === WebSocket.OPEN) {
      if (this._isActive()) {
        this._sendJson(ws, { type: "error", code: "busy", message: "Another device is already casting." });
        try {
          ws.close(4002, "busy");
        } catch {
          /* ignore */
        }
        return;
      }
      // Replace an idle/waiting sender (e.g. a stale tab).
      const old = this.senderWs;
      this._clearSender(false);
      this._sendJson(old, { type: "error", code: "replaced", message: "Replaced by a new connection." });
      try {
        old.close(4001, "replaced");
      } catch {
        /* ignore */
      }
    }

    this.senderWs = ws;
    this.pendingOffer = null;
    this.senderPinAttempts = 0;
    this.senderState = this.pin ? "pin" : "waiting";

    ws.isAlive = true;
    ws.on("pong", () => {
      ws.isAlive = true;
    });

    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      this._onSenderMessage(ws, data.toString("utf8"));
    });
    ws.on("close", () => {
      if (this.senderWs !== ws) return;
      this._clearSender(true);
    });
    ws.on("error", (err) => {
      this._logInfo(`Sender WebSocket error: ${err.message}`);
    });

    this._sendJson(ws, {
      type: "hello",
      receiverName: this.receiverName,
      pinRequired: Boolean(this.pin),
      audioEnabled: this.audio
    });
    if (!this.pin) this._sendJson(ws, { type: "ready" });
    this._emitStatus();
  }

  _onSenderMessage(ws, text) {
    if (ws !== this.senderWs) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "auth": {
        if (this.senderState !== "pin") break;
        const ok = typeof msg.pin === "string" && safeStringEqual(msg.pin, this.pin);
        if (!ok) {
          this.senderPinAttempts += 1;
          if (this.senderPinAttempts >= PIN_MAX_ATTEMPTS) {
            this._sendJson(ws, { type: "error", code: "auth-failed", message: "Too many attempts." });
            try {
              ws.close(1008, "auth-failed");
            } catch {
              /* ignore */
            }
          } else {
            this._sendJson(ws, { type: "auth-failed", attemptsLeft: PIN_MAX_ATTEMPTS - this.senderPinAttempts });
          }
          break;
        }
        this.senderState = "waiting";
        this._sendJson(ws, { type: "ready" });
        this._emitStatus();
        break;
      }

      case "offer": {
        if (this.senderState === "pin" || !this.senderWs) {
          this._sendJson(ws, { type: "error", code: "unauthorized", message: "PIN required." });
          break;
        }
        if (!isValidSdp(msg.sdp)) {
          this._sendJson(ws, { type: "error", code: "bad-offer", message: "Invalid SDP offer." });
          break;
        }
        this.pendingOffer = { type: "offer", sdp: msg.sdp, audio: Boolean(msg.audio) };
        this.senderState = "negotiating";
        this.emit("offer", { ...this.pendingOffer });
        this._emitStatus();
        break;
      }

      case "stop": {
        if (this._isActive()) {
          this.senderState = "waiting";
          this.pendingOffer = null;
          this.emit("stop", { reason: "sender-stopped" });
          this._emitStatus();
        }
        this._sendJson(ws, { type: "stopped" });
        break;
      }

      case "streaming": {
        if (this.senderState === "negotiating" || this.senderState === "streaming") {
          this.senderState = "streaming";
          this._emitStatus();
        }
        break;
      }

      default:
        break;
    }
  }

  _clearSender(notifyStop) {
    const wasActive = this._isActive();
    this.senderWs = null;
    this.senderState = "idle";
    this.pendingOffer = null;
    this.senderPinAttempts = 0;
    if (notifyStop && wasActive) this.emit("stop", { reason: "sender-disconnected" });
    this._emitStatus();
  }
}

module.exports = { CastServer };
