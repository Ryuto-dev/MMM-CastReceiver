"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { WebSocket } = require("ws");

const HELPER_PATH = path.resolve(__dirname, "..", "node_helper.js");

function loadHelper() {
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "node_helper") {
      return {
        create(spec) {
          return spec;
        }
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  delete require.cache[HELPER_PATH];
  let def;
  try {
    def = require(HELPER_PATH);
  } finally {
    Module._load = originalLoad;
  }

  const notifications = [];
  const instance = Object.create(def);
  instance.sendSocketNotification = (notification, payload) => {
    notifications.push({ notification, payload });
  };
  instance.start();
  return { instance, notifications };
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mmm-cast-helper-"));
}

async function waitForNotification(notifications, predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = notifications.find(predicate);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for socket notification");
}

test("node_helper emits CAST_ERROR for numeric or invalid PIN without unhandled rejection", async () => {
  const dir = makeTempDir();
  const { instance, notifications } = loadHelper();
  try {
    instance.socketNotificationReceived("CAST_INIT", {
      port: 0,
      bind: "127.0.0.1",
      allowedSubnets: ["127.0.0.0/8"],
      runtimeDir: dir,
      pin: 1234
    });
    const err = await waitForNotification(notifications, (n) => n.notification === "CAST_ERROR");
    assert.match(err.payload.message, /Invalid configuration/);
    assert.match(err.payload.message, /must be a string/);
    assert.equal(instance.server, null);
  } finally {
    instance.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("node_helper initializes server, relays offer/answer/ice-restart/stop, and stops cleanly", async () => {
  const dir = makeTempDir();
  const { instance, notifications } = loadHelper();
  let ws;
  try {
    // Pass an out-of-range port and verify fallback uses a valid port or starts cleanly.
    const ret = instance.socketNotificationReceived("CAST_INIT", {
      port: 70000,
      bind: "127.0.0.1",
      allowedSubnets: ["127.0.0.0/8"],
      allowedHosts: ["mirror.local.test"],
      runtimeDir: dir,
      pin: "",
      receiverName: "TestMirror"
    });
    // Synchronous handler should not return a floating promise.
    assert.equal(ret, undefined);

    const status = await waitForNotification(
      notifications,
      (n) => n.notification === "CAST_STATUS" && Array.isArray(n.payload.urls)
    );
    assert.equal(status.payload.port, 8090);
    assert.ok(status.payload.urls.some((u) => u.includes("https://localhost:8090/")));
    assert.deepEqual(instance.server.allowedHosts, ["mirror.local.test"]);

    ws = new WebSocket(`wss://127.0.0.1:${instance.server.port}/ws`, {
      rejectUnauthorized: false
    });
    const msgs = [];
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });

    const offerSdp = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";
    ws.send(JSON.stringify({ type: "offer", sdp: offerSdp, audio: false }));
    const offerNote = await waitForNotification(
      notifications,
      (n) => n.notification === "CAST_SIGNAL" && n.payload.type === "offer"
    );
    assert.equal(offerNote.payload.sdp, offerSdp);

    ws.send(JSON.stringify({ type: "rotate", angle: 90 }));
    const rotateNote = await waitForNotification(
      notifications,
      (n) => n.notification === "CAST_SIGNAL" && n.payload.type === "rotate"
    );
    assert.equal(rotateNote.payload.angle, 90);

    instance.socketNotificationReceived("CAST_SIGNAL", { type: "ice-restart" });
    instance.socketNotificationReceived("CAST_SIGNAL", { type: "answer", sdp: offerSdp });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.ok(msgs.some((m) => m.type === "ice-restart"));
    assert.ok(msgs.some((m) => m.type === "answer"));

    // Calling CAST_INIT again simulates a frontend reload while negotiating.
    const offerCountBefore = notifications.filter(
      (n) => n.notification === "CAST_SIGNAL" && n.payload.type === "offer"
    ).length;
    instance.socketNotificationReceived("CAST_INIT", { port: 8090 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const offerCountAfter = notifications.filter(
      (n) => n.notification === "CAST_SIGNAL" && n.payload.type === "offer"
    ).length;
    assert.equal(offerCountAfter, offerCountBefore + 1);

    instance.socketNotificationReceived("CAST_SIGNAL", {
      type: "stop",
      reason: "connection-timeout"
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.ok(msgs.some((m) => m.type === "stop" && m.reason === "connection-timeout"));
  } finally {
    if (ws) ws.close();
    instance.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
