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
const os = require("node:os");
const path = require("node:path");
const https = require("node:https");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { WebSocketServer, WebSocket } = require("ws");
const { isIpAllowed, getLocalIPv4Addresses, normalizeIp } = require("./network");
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
const WS_MAX_PAYLOAD = 256 * 1024;
const HEARTBEAT_INTERVAL_MS = 15000;

const DEFAULT_HTTPS_PORT = 443;

const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCKOUT_BASE_MS = 30 * 1000;
const PIN_LOCKOUT_MAX_MS = 5 * 60 * 1000;
const PIN_FAILURE_TTL_MS = 15 * 60 * 1000;
const PIN_FAILURE_MAX_ENTRIES = 1024;

/**
 * Parse a Host header ("host" or "host:port", IPv6 literals in brackets).
 * Returns null for anything malformed. A missing port means the HTTPS default.
 *
 * @param {unknown} raw
 * @returns {{hostname: string, port: number, explicitPort: boolean}|null}
 */
function parseHostHeader(raw) {
  if (typeof raw !== "string") return null;
  let value = raw.trim().toLowerCase();
  if (!value || value.length > 255) return null;
  if (value.endsWith(".")) value = value.slice(0, -1);

  let hostname;
  let portPart;
  if (value.startsWith("[")) {
    const m = /^\[([0-9a-f:.]+)\](?::(\d+))?$/.exec(value);
    if (!m) return null;
    hostname = `[${m[1]}]`;
    portPart = m[2];
  } else {
    const m = /^([a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)(?::(\d+))?$/.exec(value);
    if (!m) return null;
    hostname = m[1];
    portPart = m[2];
  }

  let port = DEFAULT_HTTPS_PORT;
  let explicitPort = false;
  if (portPart !== undefined) {
    if (!/^\d{1,5}$/.test(portPart)) return null;
    port = Number(portPart);
    if (port < 1 || port > 65535) return null;
    explicitPort = true;
  }
  return { hostname, port, explicitPort };
}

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
   * @param {string[]} [options.allowedHosts] Extra Host header hostnames ("host" or "host:port") to accept
   * @param {string} [options.pin=""]
   * @param {number} [options.pinMaxAttempts=5] Consecutive failed PIN attempts before a lockout
   * @param {number} [options.pinLockoutMs=30000] Base lockout duration; doubles on each further failure
   * @param {number} [options.pinLockoutMaxMs=300000] Upper bound for the exponential backoff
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
    this.allowedHosts = Array.isArray(options.allowedHosts)
      ? options.allowedHosts
          .filter((entry) => typeof entry === "string")
          .map((entry) => entry.trim().toLowerCase())
          .filter((entry) => entry.length > 0)
      : [];
    if (options.pin === undefined || options.pin === null || options.pin === "") {
      this.pin = "";
    } else if (typeof options.pin !== "string") {
      throw new Error('PIN must be a string of digits (e.g. "0482"), not a number.');
    } else if (!/^\d+$/.test(options.pin)) {
      throw new Error("PIN must contain digits (0-9) only.");
    } else {
      this.pin = options.pin;
    }
    this.pinMaxAttempts =
      Number.isInteger(options.pinMaxAttempts) && options.pinMaxAttempts >= 1
        ? options.pinMaxAttempts
        : PIN_MAX_ATTEMPTS;
    this.pinLockoutMs =
      Number.isFinite(options.pinLockoutMs) && options.pinLockoutMs >= 0
        ? options.pinLockoutMs
        : PIN_LOCKOUT_BASE_MS;
    this.pinLockoutMaxMs = Math.max(
      this.pinLockoutMs,
      Number.isFinite(options.pinLockoutMaxMs) && options.pinLockoutMaxMs >= 0
        ? options.pinLockoutMaxMs
        : PIN_LOCKOUT_MAX_MS
    );
    this.pinFailureTtlMs =
      Number.isFinite(options.pinFailureTtlMs) && options.pinFailureTtlMs > 0
        ? options.pinFailureTtlMs
        : PIN_FAILURE_TTL_MS;
    this.pinFailureMaxEntries =
      Number.isInteger(options.pinFailureMaxEntries) && options.pinFailureMaxEntries >= 1
        ? options.pinFailureMaxEntries
        : PIN_FAILURE_MAX_ENTRIES;
    this.audio = Boolean(options.audio);
    this.receiverName = options.receiverName || "MagicMirror";
    this.publicDir = path.resolve(options.publicDir || path.join(__dirname, "..", "public"));
    this.cert = options.cert;
    this.key = options.key;
    this._log = typeof options.log === "function" ? options.log : () => {};

    /** @type {Map<string, {failures: number, lockedUntil: number, lastFailureAt: number}>} */
    this._pinFailures = new Map();

    this.httpServer = null;
    this.wss = null;
    this._heartbeatTimer = null;

    /** @type {import("ws").WebSocket|null} */
    this.senderWs = null;
    /** @type {"idle"|"pin"|"waiting"|"negotiating"|"streaming"} */
    this.senderState = "idle";
    this.pendingOffer = null;
    this.pendingRotation = 0;
  }

  _isActive() {
    return this.senderState === "negotiating" || this.senderState === "streaming";
  }

  _logInfo(message) {
    this._log(message);
  }

  /**
   * Hostnames accepted in the Host header with the server's own port:
   * loopback names, every LAN IPv4 address of this machine, the bound address
   * (when not a wildcard) and the machine hostname (with and without .local).
   * The list is computed on demand so address changes are picked up.
   *
   * @returns {Set<string>}
   */
  _builtinHostnames() {
    const names = new Set(["localhost", "127.0.0.1", "[::1]"]);
    for (const ip of getLocalIPv4Addresses()) names.add(ip.toLowerCase());
    const bound = typeof this.host === "string" ? this.host.trim().toLowerCase() : "";
    if (bound && bound !== "0.0.0.0" && bound !== "::" && bound !== "[::]") {
      names.add(bound.startsWith("[") || !bound.includes(":") ? bound : `[${bound}]`);
    }
    const hostname = os.hostname().toLowerCase();
    if (hostname) {
      names.add(hostname);
      if (hostname.endsWith(".local")) names.add(hostname.slice(0, -".local".length));
      else names.add(`${hostname}.local`);
    }
    return names;
  }

  /**
   * Check a Host header against this server's own addresses (fail-closed).
   * An entry in allowedHosts without a port matches the server's own port;
   * an entry with a port matches exactly that host:port.
   *
   * @param {unknown} rawHost
   * @returns {boolean}
   */
  _isHostAllowed(rawHost) {
    const parsed = parseHostHeader(rawHost);
    if (!parsed) return false;

    for (const entry of this.allowedHosts) {
      const allowed = parseHostHeader(entry);
      if (!allowed || allowed.hostname !== parsed.hostname) continue;
      if (allowed.explicitPort ? allowed.port === parsed.port : parsed.port === this.port) return true;
    }

    if (parsed.port !== this.port) return false;
    return this._builtinHostnames().has(parsed.hostname);
  }

  /**
   * A browser Origin must be exactly https://<Host> (Host already validated).
   *
   * @param {unknown} origin
   * @param {unknown} rawHost
   * @returns {boolean}
   */
  _isOriginAllowed(origin, rawHost) {
    if (typeof origin !== "string" || typeof rawHost !== "string") return false;
    const normalizedOrigin = origin.trim().toLowerCase();
    const normalizedHost = rawHost.trim().toLowerCase();
    if (!normalizedOrigin || !normalizedHost) return false;
    return normalizedOrigin === `https://${normalizedHost}`;
  }

  /**
   * Record a failed PIN attempt for a client IP and compute any lockout.
   * The lockout starts at pinLockoutMs on the pinMaxAttempts-th consecutive
   * failure and doubles on each further failure, capped at pinLockoutMaxMs.
   *
   * @param {string} clientKey
   * @param {number} [now]
   * @returns {{failures: number, lockedUntil: number, lastFailureAt: number}}
   */
  _recordPinFailure(clientKey, now = Date.now()) {
    this._prunePinFailures(now, clientKey);
    let entry = this._pinFailures.get(clientKey);
    if (!entry || now - entry.lastFailureAt > this.pinFailureTtlMs) {
      entry = { failures: 0, lockedUntil: 0, lastFailureAt: now };
    }
    entry.failures += 1;
    entry.lastFailureAt = now;
    if (entry.failures >= this.pinMaxAttempts) {
      const exponent = entry.failures - this.pinMaxAttempts;
      const lockMs = Math.min(this.pinLockoutMs * 2 ** exponent, this.pinLockoutMaxMs);
      entry.lockedUntil = now + lockMs;
    }
    this._pinFailures.set(clientKey, entry);
    return entry;
  }

  /**
   * Drop expired PIN failure entries and keep the map bounded.
   * An entry is expired once its lockout is over and its last failure is older
   * than pinFailureTtlMs. If the map is still too large, the oldest entries
   * (by last failure) are removed first.
   *
   * @param {number} [now]
   * @param {string} [incomingKey]
   */
  _prunePinFailures(now = Date.now(), incomingKey) {
    for (const [key, entry] of this._pinFailures) {
      if (entry.lockedUntil <= now && now - entry.lastFailureAt >= this.pinFailureTtlMs) {
        this._pinFailures.delete(key);
      }
    }
    if (
      this._pinFailures.size >= this.pinFailureMaxEntries &&
      (incomingKey === undefined || !this._pinFailures.has(incomingKey))
    ) {
      const oldest = [...this._pinFailures.entries()].sort(
        (a, b) => a[1].lastFailureAt - b[1].lastFailureAt
      );
      const excess = this._pinFailures.size - this.pinFailureMaxEntries + 1;
      for (let i = 0; i < excess && i < oldest.length; i += 1) {
        this._pinFailures.delete(oldest[i][0]);
      }
    }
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

      const wss = new WebSocketServer({
        server,
        path: "/ws",
        maxPayload: WS_MAX_PAYLOAD,
        verifyClient: (info, callback) => {
          const req = info.req || {};
          const headers = req.headers || {};
          const hostHeader = headers.host;
          if (!this._isHostAllowed(hostHeader)) {
            this._logInfo(
              `Rejected WebSocket handshake with disallowed Host header: ${hostHeader || "(missing)"}`
            );
            callback(false, 403, "Forbidden");
            return;
          }
          // Browsers always send Origin on WebSocket handshakes. When it is
          // present it must be exactly https://<Host>; a missing Origin is
          // accepted for non-browser clients (CLI tools, tests).
          const origin = headers.origin;
          if (origin !== undefined && !this._isOriginAllowed(origin, hostHeader)) {
            this._logInfo(`Rejected WebSocket handshake from disallowed Origin: ${String(origin)}`);
            callback(false, 403, "Forbidden");
            return;
          }
          callback(true);
        }
      });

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
        if (typeof this.httpServer.closeAllConnections === "function") {
          this.httpServer.closeAllConnections();
        }
      } catch {
        /* ignore */
      }
      this.httpServer = null;
    }
    this.senderWs = null;
    this.senderState = "idle";
    this.pendingOffer = null;
    this.pendingRotation = 0;
    this._pinFailures.clear();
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
      if (this.pendingRotation) {
        this.emit("rotate", { type: "rotate", angle: this.pendingRotation });
      }
    } else if (this.senderState === "streaming") {
      this.senderState = "waiting";
      this.pendingOffer = null;
      this.pendingRotation = 0;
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
      const reason =
        typeof msg.reason === "string" && /^[a-z0-9-]{1,40}$/.test(msg.reason)
          ? msg.reason
          : "receiver-stopped";
      this.senderState = "waiting";
      this.pendingOffer = null;
      this.pendingRotation = 0;
      this._sendJson(ws, { type: "stop", reason });
      this._emitStatus();
      return;
    }

    if (msg.type === "ice-restart") {
      if (!this._isActive()) return;
      this._sendJson(ws, { type: "ice-restart" });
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
    this._prunePinFailures();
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

    const hostHeader = req.headers ? req.headers.host : undefined;
    if (!this._isHostAllowed(hostHeader)) {
      this._logInfo(`Rejected HTTP request with disallowed Host header: ${hostHeader || "(missing)"}`);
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
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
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

    ws.castClientKey = normalizeIp(remote) || remote || "unknown";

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
        const now = Date.now();
        const clientKey = ws.castClientKey || "unknown";
        const existing = this._pinFailures.get(clientKey);
        const remainingMs = existing && existing.lockedUntil > now ? existing.lockedUntil - now : 0;
        if (remainingMs > 0) {
          const retryAfterSeconds = Math.ceil(remainingMs / 1000);
          this._sendJson(ws, {
            type: "auth-failed",
            locked: true,
            retryAfterMs: remainingMs,
            retryAfterSeconds,
            message: `Too many incorrect PIN attempts. Try again in ${retryAfterSeconds} s.`
          });
          break;
        }
        const ok =
          typeof msg.pin === "string" && /^\d+$/.test(msg.pin) && safeStringEqual(msg.pin, this.pin);
        if (!ok) {
          const entry = this._recordPinFailure(clientKey, now);
          const payload = {
            type: "auth-failed",
            attemptsLeft: Math.max(0, this.pinMaxAttempts - entry.failures)
          };
          if (entry.lockedUntil > now) {
            const retryAfterMs = entry.lockedUntil - now;
            const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
            payload.locked = true;
            payload.retryAfterMs = retryAfterMs;
            payload.retryAfterSeconds = retryAfterSeconds;
            payload.message = `Too many incorrect PIN attempts. Try again in ${retryAfterSeconds} s.`;
          }
          this._sendJson(ws, payload);
          break;
        }
        this._pinFailures.delete(clientKey);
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
        this.pendingOffer = {
          type: "offer",
          sdp: msg.sdp,
          audio: Boolean(msg.audio),
          iceRestart: Boolean(msg.iceRestart)
        };
        if (!msg.iceRestart) this.pendingRotation = 0;
        this.senderState = "negotiating";
        this.emit("offer", { ...this.pendingOffer });
        this._emitStatus();
        break;
      }

      case "rotate": {
        if (!this._isActive()) break;
        const angle = msg.angle;
        if (angle !== 0 && angle !== 90 && angle !== 180 && angle !== 270) break;
        this.pendingRotation = angle;
        this.emit("rotate", { type: "rotate", angle });
        break;
      }

      case "stop": {
        if (this._isActive()) {
          this.senderState = "waiting";
          this.pendingOffer = null;
          this.pendingRotation = 0;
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
    this.pendingRotation = 0;
    if (notifyStop && wasActive) this.emit("stop", { reason: "sender-disconnected" });
    this._emitStatus();
  }
}

module.exports = { CastServer };
