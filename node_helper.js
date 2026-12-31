/* global require, module, __dirname */

/*
 * MMM-CastReceiver / node_helper.js
 *
 * Starts an HTTPS + WebSocket signaling server inside the module folder and
 * relays WebRTC offers/answers between the sender page and the MagicMirror
 * frontend (MMM-CastReceiver.js).
 */

const path = require("node:path");
const NodeHelper = require("node_helper");
const { CastServer } = require("./lib/cast-server");
const { loadOrCreateCertificate } = require("./lib/certs");
const { getLocalIPv4Addresses } = require("./lib/network");

module.exports = NodeHelper.create({
  start() {
    this.server = null;
    this.config = null;
    this._starting = null;
    console.log(`[MMM-CastReceiver] node_helper started`);
  },

  stop() {
    if (this.server) {
      try {
        this.server.stop();
      } catch (err) {
        console.error(`[MMM-CastReceiver] Error while stopping server: ${err.message}`);
      }
      this.server = null;
    }
  },

  socketNotificationReceived(notification, payload) {
    if (notification === "CAST_INIT") {
      if (this.server) {
        // Frontend reloaded: keep the server (and a waiting sender) alive.
        this.server.registerFrontend();
        return;
      }
      if (this._starting) return;
      this._starting = this._init(payload || {})
        .catch((err) => {
          const message = err && err.message ? err.message : String(err);
          console.error(`[MMM-CastReceiver] Unexpected initialization error: ${message}`);
          this.sendSocketNotification("CAST_ERROR", { message: `Initialization failed: ${message}` });
        })
        .finally(() => {
          this._starting = null;
        });
      return;
    }

    if (notification === "CAST_SIGNAL") {
      if (this.server) this.server.relayFromFrontend(payload || {});
    }
  },

  _resolvePath(value, fallback) {
    const raw = value || fallback;
    if (!raw) return "";
    return path.isAbsolute(raw) ? raw : path.join(__dirname, raw);
  },

  async _init(rawConfig) {
    const config = { ...rawConfig };
    this.config = config;

    const runtimeDir = this._resolvePath(config.runtimeDir, "runtime");
    const tlsCert = config.tlsCert ? this._resolvePath(config.tlsCert) : "";
    const tlsKey = config.tlsKey ? this._resolvePath(config.tlsKey) : "";

    let credentials;
    const logger = { log: (msg) => console.log(msg) };
    try {
      credentials = await loadOrCreateCertificate({ runtimeDir, tlsCert, tlsKey, logger });
    } catch (err) {
      console.error(`[MMM-CastReceiver] Certificate setup failed: ${err.message}`);
      this.sendSocketNotification("CAST_ERROR", { message: `Certificate setup failed: ${err.message}` });
      return;
    }

    const parsedPort = Number(config.port);
    const port =
      Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 8090;
    const pin = config.pin === undefined || config.pin === null ? "" : config.pin;

    let server;
    try {
      server = new CastServer({
        port,
        host: config.bind || "0.0.0.0",
        allowedSubnets: Array.isArray(config.allowedSubnets) ? config.allowedSubnets : [],
        allowedHosts: Array.isArray(config.allowedHosts) ? config.allowedHosts : [],
        pin,
        audio: Boolean(config.audio),
        receiverName: config.receiverName || "MagicMirror",
        publicDir: path.join(__dirname, "public"),
        cert: credentials.cert,
        key: credentials.key,
        log: (msg) => console.log(`[MMM-CastReceiver] ${msg}`)
      });
    } catch (err) {
      console.error(`[MMM-CastReceiver] Invalid configuration: ${err.message}`);
      this.sendSocketNotification("CAST_ERROR", { message: `Invalid configuration: ${err.message}` });
      return;
    }

    server.on("offer", (payload) => {
      this.sendSocketNotification("CAST_SIGNAL", payload);
    });
    server.on("rotate", (payload) => {
      this.sendSocketNotification("CAST_SIGNAL", payload);
    });
    server.on("stop", (payload) => {
      this.sendSocketNotification("CAST_SIGNAL", { type: "stop", ...payload });
    });
    server.on("status", (status) => {
      this.sendSocketNotification("CAST_STATUS", status);
    });

    try {
      await server.start();
    } catch (err) {
      const hint = err && err.code === "EADDRINUSE" ? ` (port ${port} is already in use)` : "";
      console.error(`[MMM-CastReceiver] Failed to start HTTPS server: ${err.message}${hint}`);
      this.sendSocketNotification("CAST_ERROR", {
        message: `Failed to start HTTPS server: ${err.message}${hint}`
      });
      try {
        server.stop();
      } catch {
        /* ignore */
      }
      return;
    }

    this.server = server;

    const urls = getLocalIPv4Addresses().map((ip) => `https://${ip}:${server.port}/`);
    urls.push(`https://localhost:${server.port}/`);
    console.log(`[MMM-CastReceiver] Sender page ready: ${urls.join("  ")}`);
    if (credentials.generated) {
      console.log(
        `[MMM-CastReceiver] Self-signed certificate: ${credentials.certPath} (accept the browser warning once per device)`
      );
    }

    this.sendSocketNotification("CAST_STATUS", {
      ...server.getStatus(),
      urls
    });

    // The frontend that sent CAST_INIT is already connected.
    server.registerFrontend();
  }
});
