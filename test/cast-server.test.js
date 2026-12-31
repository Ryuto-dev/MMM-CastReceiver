"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { WebSocket } = require("ws");
const { CastServer } = require("../lib/cast-server");
const { generateSelfSignedCertificate } = require("../lib/certs");

const OFFER_SDP = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n";
const ANSWER_SDP = "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n";

let cert;
let key;

test.before(async () => {
  const pems = await generateSelfSignedCertificate({ log: () => {} });
  cert = pems.cert;
  key = pems.key;
});

function connectWs(port, options = {}) {
  const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { rejectUnauthorized: false, ...options });
  const messages = [];
  const waiters = [];

  ws.on("message", (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    messages.push(msg);
    for (const waiter of [...waiters]) {
      if (waiter.pred(msg)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(msg);
      }
    }
  });

  const opened = new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });

  const closed = new Promise((resolve) => {
    ws.once("close", (code) => resolve(code));
  });

  function waitFor(pred, timeoutMs = 3000) {
    const existing = messages.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const waiter = { pred, resolve };
      waiters.push(waiter);
      setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error("Timed out waiting for WebSocket message"));
      }, timeoutMs).unref();
    });
  }

  return { ws, messages, opened, closed, waitFor };
}

async function startServer(overrides = {}) {
  const server = new CastServer({
    port: 0,
    host: "127.0.0.1",
    allowedSubnets: ["127.0.0.0/8"],
    publicDir: path.join(__dirname, "..", "public"),
    cert,
    key,
    log: () => {},
    ...overrides
  });
  await server.start();
  return server;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Resolve with the status code of a WebSocket handshake that was rejected. */
function connectWsRejected(port, options = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, {
      rejectUnauthorized: false,
      ...options
    });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("Timed out waiting for the handshake to be rejected"));
    }, 3000);
    ws.once("open", () => {
      clearTimeout(timer);
      ws.close();
      reject(new Error("Expected the WebSocket handshake to be rejected"));
    });
    ws.once("unexpected-response", (req, res) => {
      clearTimeout(timer);
      const code = res.statusCode;
      res.resume();
      resolve(code);
    });
    ws.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function waitForCount(client, pred, count, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (client.messages.filter(pred).length < count) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${count} matching WebSocket messages`);
    }
    await sleep(5);
  }
}

function httpRequest(port, requestPath, method = "GET", headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: "127.0.0.1", port, path: requestPath, method, rejectUnauthorized: false, headers },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8")
          });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

function httpGet(port, requestPath) {
  return httpRequest(port, requestPath, "GET");
}

async function waitForState(server, expected, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (server.getStatus().state !== expected) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for state "${expected}" (is "${server.getStatus().state}")`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function nextEvent(emitter, name, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${name}`)), timeoutMs);
    emitter.once(name, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

test("serves the sender page and /api/info over HTTPS", async () => {
  const server = await startServer({ receiverName: "HomeMonitor", audio: false, pin: "1234" });
  try {
    const page = await httpGet(server.port, "/");
    assert.equal(page.status, 200);
    assert.match(page.headers["content-type"], /text\/html/);
    assert.match(page.body, /MagicMirror Cast/);
    assert.equal(page.headers["x-content-type-options"], "nosniff");
    assert.equal(page.headers["x-frame-options"], "DENY");
    assert.match(page.headers["content-security-policy"], /default-src 'none'/);
    assert.match(page.headers["content-security-policy"], /frame-ancestors 'none'/);

    const info = await httpGet(server.port, "/api/info");
    assert.equal(info.status, 200);
    assert.equal(info.headers["x-frame-options"], "DENY");
    assert.match(info.headers["content-security-policy"], /script-src 'self'/);
    const json = JSON.parse(info.body);
    assert.equal(json.receiverName, "HomeMonitor");
    assert.equal(json.audioEnabled, false);
    assert.equal(json.pinRequired, true);
    assert.equal(typeof json.version, "string");
  } finally {
    server.stop();
  }
});

test("supports HEAD / and rejects POST / with 405", async () => {
  const server = await startServer();
  try {
    const head = await httpRequest(server.port, "/", "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.body, "");

    const post = await httpRequest(server.port, "/", "POST");
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, "GET, HEAD");
  } finally {
    server.stop();
  }
});

test("rejects HTTP requests from outside allowedSubnets and blocks path traversal", async () => {
  const blocked = await startServer({ allowedSubnets: ["10.0.0.0/8"] });
  try {
    const res = await httpGet(blocked.port, "/");
    assert.equal(res.status, 403);
  } finally {
    blocked.stop();
  }

  const server = await startServer();
  try {
    const traversal = await httpGet(server.port, "/..%2f..%2fpackage.json");
    assert.equal(traversal.status, 404);
    const missing = await httpGet(server.port, "/does-not-exist.js");
    assert.equal(missing.status, 404);
  } finally {
    server.stop();
  }
});

test("rejects HTTP requests whose Host header is not this server", async () => {
  const server = await startServer();
  try {
    const attacker = await httpRequest(server.port, "/api/info", "GET", {
      Host: "attacker.example"
    });
    assert.equal(attacker.status, 403);
    assert.equal(attacker.body, "Forbidden");

    const wrongPort = await httpRequest(server.port, "/api/info", "GET", {
      Host: `127.0.0.1:${server.port + 1}`
    });
    assert.equal(wrongPort.status, 403);

    const wrongPortLocalhost = await httpRequest(server.port, "/api/info", "GET", {
      Host: `localhost:${server.port + 1}`
    });
    assert.equal(wrongPortLocalhost.status, 403);

    const spoofed = await httpRequest(server.port, "/api/info", "GET", {
      Host: `evil-localhost:${server.port}`
    });
    assert.equal(spoofed.status, 403);

    for (const host of [
      `127.0.0.1:${server.port}`,
      `localhost:${server.port}`,
      `[::1]:${server.port}`,
      `${os.hostname()}:${server.port}`,
      `${os.hostname()}.local:${server.port}`
    ]) {
      const res = await httpRequest(server.port, "/api/info", "GET", { Host: host });
      assert.equal(res.status, 200, `expected Host ${host} to be accepted`);
    }
  } finally {
    server.stop();
  }
});

test("allowedHosts adds extra Host names (with the server port or an explicit port)", async () => {
  const server = await startServer({ allowedHosts: ["mirror.example.com", "proxy.example.com:443"] });
  try {
    const ownPort = await httpRequest(server.port, "/api/info", "GET", {
      Host: `mirror.example.com:${server.port}`
    });
    assert.equal(ownPort.status, 200);

    const noPort = await httpRequest(server.port, "/api/info", "GET", {
      Host: "mirror.example.com"
    });
    assert.equal(noPort.status, 403);

    const explicitPort = await httpRequest(server.port, "/api/info", "GET", {
      Host: "proxy.example.com"
    });
    assert.equal(explicitPort.status, 200);

    const notListed = await httpRequest(server.port, "/api/info", "GET", {
      Host: `other.example.com:${server.port}`
    });
    assert.equal(notListed.status, 403);
  } finally {
    server.stop();
  }
});

test("rejects WebSocket handshakes with a foreign Origin or Host", async () => {
  const server = await startServer();
  try {
    const evilOrigin = await connectWsRejected(server.port, {
      origin: "https://evil.example"
    });
    assert.equal(evilOrigin, 403);

    const nullOrigin = await connectWsRejected(server.port, { origin: "null" });
    assert.equal(nullOrigin, 403);

    const wrongPortOrigin = await connectWsRejected(server.port, {
      origin: `https://127.0.0.1:${server.port + 1}`
    });
    assert.equal(wrongPortOrigin, 403);

    const httpOrigin = await connectWsRejected(server.port, {
      origin: `http://127.0.0.1:${server.port}`
    });
    assert.equal(httpOrigin, 403);

    const evilHost = await connectWsRejected(server.port, {
      headers: { Host: "attacker.example" }
    });
    assert.equal(evilHost, 403);

    // Matching Origin is accepted.
    const good = connectWs(server.port, { origin: `https://127.0.0.1:${server.port}` });
    try {
      await good.opened;
      await good.waitFor((m) => m.type === "hello");
    } finally {
      good.ws.close();
    }

    // Handshake without an Origin header (non-browser client) is accepted.
    const noOrigin = connectWs(server.port);
    try {
      await noOrigin.opened;
      await noOrigin.waitFor((m) => m.type === "hello");
    } finally {
      noOrigin.ws.close();
    }
  } finally {
    server.stop();
  }
});

test("rejects WebSocket connections from outside allowedSubnets", async () => {
  const blocked = await startServer({ allowedSubnets: ["10.0.0.0/8"] });
  const client = connectWs(blocked.port);
  try {
    await client.opened;
    const err = await client.waitFor((m) => m.type === "error");
    assert.equal(err.code, "forbidden");
    assert.equal(await client.closed, 1008);
  } finally {
    client.ws.close();
    blocked.stop();
  }
});

test("relays offer to the frontend and answer back to the sender", async () => {
  const server = await startServer({ receiverName: "HomeMonitor" });
  const client = connectWs(server.port);
  try {
    await client.opened;
    const hello = await client.waitFor((m) => m.type === "hello");
    assert.equal(hello.receiverName, "HomeMonitor");
    assert.equal(hello.pinRequired, false);
    await client.waitFor((m) => m.type === "ready");

    const offerPromise = nextEvent(server, "offer");
    client.ws.send(JSON.stringify({ type: "offer", sdp: OFFER_SDP, audio: false }));
    const offer = await offerPromise;
    assert.equal(offer.type, "offer");
    assert.equal(offer.sdp, OFFER_SDP);
    assert.equal(offer.audio, false);
    assert.equal(server.getStatus().state, "negotiating");

    server.relayFromFrontend({ type: "answer", sdp: ANSWER_SDP });
    const answer = await client.waitFor((m) => m.type === "answer");
    assert.equal(answer.sdp, ANSWER_SDP);

    client.ws.send(JSON.stringify({ type: "streaming" }));
    await waitForState(server, "streaming");

    const stopPromise = nextEvent(server, "stop");
    client.ws.send(JSON.stringify({ type: "stop" }));
    const stop = await stopPromise;
    assert.equal(stop.reason, "sender-stopped");
    await client.waitFor((m) => m.type === "stopped");
    assert.equal(server.getStatus().state, "waiting");
  } finally {
    client.ws.close();
    server.stop();
  }
});

test("receiver-initiated stop forwards reason or defaults to receiver-stopped", async () => {
  const server = await startServer();
  const client = connectWs(server.port);
  try {
    await client.opened;
    await client.waitFor((m) => m.type === "ready");
    let offerPromise = nextEvent(server, "offer");
    client.ws.send(JSON.stringify({ type: "offer", sdp: OFFER_SDP }));
    await offerPromise;

    server.relayFromFrontend({ type: "stop", reason: "connection-timeout" });
    const firstStop = await client.waitFor(
      (m) => m.type === "stop" && m.reason === "connection-timeout"
    );
    assert.equal(firstStop.reason, "connection-timeout");
    assert.equal(server.getStatus().state, "waiting");

    offerPromise = nextEvent(server, "offer");
    client.ws.send(JSON.stringify({ type: "offer", sdp: OFFER_SDP }));
    await offerPromise;

    server.relayFromFrontend({ type: "stop" });
    const defaultStop = await client.waitFor(
      (m) => m.type === "stop" && m.reason === "receiver-stopped"
    );
    assert.equal(defaultStop.reason, "receiver-stopped");
    assert.equal(server.getStatus().state, "waiting");
  } finally {
    client.ws.close();
    server.stop();
  }
});

test("ignores invalid SDP and answers in the wrong state", async () => {
  const server = await startServer();
  const client = connectWs(server.port);
  try {
    await client.opened;
    await client.waitFor((m) => m.type === "ready");

    client.ws.send(JSON.stringify({ type: "offer", sdp: "not-sdp" }));
    const err = await client.waitFor((m) => m.type === "error");
    assert.equal(err.code, "bad-offer");
    assert.equal(server.getStatus().state, "waiting");

    // No offer yet -> answer must be ignored.
    server.relayFromFrontend({ type: "answer", sdp: ANSWER_SDP });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(client.messages.some((m) => m.type === "answer"), false);
  } finally {
    client.ws.close();
    server.stop();
  }
});

test("rejects oversized SDP offers with bad-offer without disconnecting", async () => {
  const server = await startServer();
  const client = connectWs(server.port);
  try {
    await client.opened;
    await client.waitFor((m) => m.type === "ready");

    const oversized = `v=0\r\n${"a".repeat(205 * 1024)}`;
    client.ws.send(JSON.stringify({ type: "offer", sdp: oversized }));
    const err = await client.waitFor((m) => m.type === "error");
    assert.equal(err.code, "bad-offer");
    assert.equal(server.getStatus().state, "waiting");
    assert.equal(client.ws.readyState, WebSocket.OPEN);
  } finally {
    client.ws.close();
    server.stop();
  }
});

test("relays ice-restart signal and preserves iceRestart flag on offer", async () => {
  const server = await startServer();
  const client = connectWs(server.port);
  try {
    await client.opened;
    await client.waitFor((m) => m.type === "ready");
    let offerPromise = nextEvent(server, "offer");
    client.ws.send(JSON.stringify({ type: "offer", sdp: OFFER_SDP, audio: false }));
    const initial = await offerPromise;
    assert.equal(initial.iceRestart, false);

    server.relayFromFrontend({ type: "ice-restart" });
    const restartMsg = await client.waitFor((m) => m.type === "ice-restart");
    assert.equal(restartMsg.type, "ice-restart");

    offerPromise = nextEvent(server, "offer");
    client.ws.send(
      JSON.stringify({ type: "offer", sdp: OFFER_SDP, audio: false, iceRestart: true })
    );
    const restarted = await offerPromise;
    assert.equal(restarted.iceRestart, true);
  } finally {
    client.ws.close();
    server.stop();
  }
});

test("relays valid rotate messages while active and ignores invalid angles or idle state", async () => {
  const server = await startServer();
  const client = connectWs(server.port);
  const rotations = [];
  server.on("rotate", (payload) => rotations.push(payload));
  try {
    await client.opened;
    await client.waitFor((m) => m.type === "ready");

    // Ignored when idle/waiting.
    client.ws.send(JSON.stringify({ type: "rotate", angle: 90 }));
    await sleep(40);
    assert.equal(rotations.length, 0);

    const offerPromise = nextEvent(server, "offer");
    client.ws.send(JSON.stringify({ type: "offer", sdp: OFFER_SDP, audio: false }));
    await offerPromise;

    // Invalid angles ignored.
    client.ws.send(JSON.stringify({ type: "rotate", angle: 45 }));
    client.ws.send(JSON.stringify({ type: "rotate", angle: "90" }));
    await sleep(40);
    assert.equal(rotations.length, 0);

    const rotPromise = nextEvent(server, "rotate");
    client.ws.send(JSON.stringify({ type: "rotate", angle: 90 }));
    assert.deepEqual(await rotPromise, { type: "rotate", angle: 90 });

    // Re-registering frontend while negotiating replays offer + pending rotation.
    const replayOffer = nextEvent(server, "offer");
    const replayRotate = nextEvent(server, "rotate");
    server.registerFrontend();
    await replayOffer;
    assert.deepEqual(await replayRotate, { type: "rotate", angle: 90 });

    // A new non-ICE-restart offer clears pendingRotation.
    const nextOffer = nextEvent(server, "offer");
    client.ws.send(JSON.stringify({ type: "offer", sdp: OFFER_SDP, audio: false }));
    await nextOffer;
    assert.equal(server.pendingRotation, 0);
  } finally {
    client.ws.close();
    server.stop();
  }
});

test("validates digits-only string PIN option in CastServer constructor", async () => {
  for (const invalid of ["abc", "12a", "-1"]) {
    assert.throws(
      () => new CastServer({ cert, key, pin: invalid }),
      /digits \(0-9\) only/
    );
  }
  for (const nonString of [4821, 0, -1, 12.5, true]) {
    assert.throws(
      () => new CastServer({ cert, key, pin: nonString }),
      /must be a string/
    );
  }
  const leadingZero = await startServer({ pin: "0482" });
  try {
    assert.equal(leadingZero.getStatus().pinRequired, true);
  } finally {
    leadingZero.stop();
  }
  const allZeros = await startServer({ pin: "0000" });
  try {
    assert.equal(allZeros.getStatus().pinRequired, true);
  } finally {
    allZeros.stop();
  }
});

test("PIN authentication gates offers", async () => {
  const server = await startServer({ pin: "4821" });
  const client = connectWs(server.port);
  try {
    await client.opened;
    const hello = await client.waitFor((m) => m.type === "hello");
    assert.equal(hello.pinRequired, true);
    assert.equal(server.getStatus().state, "pin");

    client.ws.send(JSON.stringify({ type: "offer", sdp: OFFER_SDP }));
    const unauth = await client.waitFor((m) => m.type === "error");
    assert.equal(unauth.code, "unauthorized");

    client.ws.send(JSON.stringify({ type: "auth", pin: "0000" }));
    const failed = await client.waitFor((m) => m.type === "auth-failed");
    assert.equal(failed.attemptsLeft, 4);
    assert.equal("locked" in failed, false);

    client.ws.send(JSON.stringify({ type: "auth", pin: "4821" }));
    await client.waitFor((m) => m.type === "ready");

    const offerPromise = nextEvent(server, "offer");
    client.ws.send(JSON.stringify({ type: "offer", sdp: OFFER_SDP }));
    await offerPromise;
  } finally {
    client.ws.close();
    server.stop();
  }
});

test("rejects non-numeric PIN input and locks the client after repeated failures", async () => {
  const server = await startServer({ pin: "0999", pinMaxAttempts: 5, pinLockoutMs: 10000 });
  const client = connectWs(server.port);
  try {
    await client.opened;
    await client.waitFor((m) => m.type === "hello");

    for (let i = 0; i < 5; i += 1) {
      const attempt = i === 0 ? "abcd" : String(i).padStart(4, "0");
      client.ws.send(JSON.stringify({ type: "auth", pin: attempt }));
    }
    await waitForCount(client, (m) => m.type === "auth-failed", 5);
    const failures = client.messages.filter((m) => m.type === "auth-failed");
    assert.equal(failures[0].locked, undefined);
    assert.equal(failures[0].attemptsLeft, 4);
    assert.equal(failures[3].attemptsLeft, 1);
    assert.equal(failures[4].locked, true);
    assert.equal(failures[4].attemptsLeft, 0);
    assert.ok(failures[4].retryAfterMs > 0);
    assert.equal(failures[4].retryAfterSeconds, 10);
    assert.match(failures[4].message, /Try again in 10 s/);
    assert.equal(client.ws.readyState, WebSocket.OPEN);

    // Even the correct PIN is refused while the client is locked.
    client.ws.send(JSON.stringify({ type: "auth", pin: "0999" }));
    await waitForCount(client, (m) => m.type === "auth-failed", 6);
    const locked = client.messages.filter((m) => m.type === "auth-failed")[5];
    assert.equal(locked.locked, true);
    assert.ok(locked.retryAfterMs > 0);
    assert.equal(server.getStatus().state, "pin");
  } finally {
    client.ws.close();
    server.stop();
  }
});

test("PIN lockout expires and a successful PIN resets the failure counter", async () => {
  const server = await startServer({
    pin: "0999",
    pinMaxAttempts: 5,
    pinLockoutMs: 120,
    pinLockoutMaxMs: 120
  });
  const client = connectWs(server.port);
  try {
    await client.opened;
    await client.waitFor((m) => m.type === "hello");

    for (let i = 0; i < 5; i += 1) {
      client.ws.send(JSON.stringify({ type: "auth", pin: String(i).padStart(4, "0") }));
    }
    await waitForCount(client, (m) => m.type === "auth-failed", 5);
    const locked = client.messages.filter((m) => m.type === "auth-failed")[4];
    assert.equal(locked.locked, true);

    client.ws.send(JSON.stringify({ type: "auth", pin: "0999" }));
    await waitForCount(client, (m) => m.type === "auth-failed", 6);
    assert.equal(server.getStatus().state, "pin");

    await sleep(200);
    client.ws.send(JSON.stringify({ type: "auth", pin: "0999" }));
    await client.waitFor((m) => m.type === "ready");
    assert.equal(server.getStatus().state, "waiting");

    // The success cleared the failures for this IP: reconnect and fail 4 times
    // again without being locked.
    client.ws.close();
    await client.closed;
    const again = connectWs(server.port);
    try {
      await again.opened;
      await again.waitFor((m) => m.type === "hello");
      for (let i = 0; i < 4; i += 1) {
        again.ws.send(JSON.stringify({ type: "auth", pin: String(i).padStart(4, "0") }));
      }
      await waitForCount(again, (m) => m.type === "auth-failed", 4);
      const failures = again.messages.filter((m) => m.type === "auth-failed");
      assert.equal(failures.every((m) => m.locked === undefined), true);
      assert.equal(failures[3].attemptsLeft, 1);
      again.ws.send(JSON.stringify({ type: "auth", pin: "0999" }));
      await again.waitFor((m) => m.type === "ready");
      assert.equal(server.getStatus().state, "waiting");
    } finally {
      again.ws.close();
    }
  } finally {
    client.ws.close();
    server.stop();
  }
});

test("PIN lockout backs off exponentially per IP up to the cap", async () => {
  const server = await startServer({
    pin: "1234",
    pinMaxAttempts: 5,
    pinLockoutMs: 30000,
    pinLockoutMaxMs: 300000
  });
  try {
    const now = 1000;
    let entry = null;
    for (let i = 1; i <= 4; i += 1) {
      entry = server._recordPinFailure("10.0.0.9", now);
      assert.equal(entry.failures, i);
      assert.equal(entry.lockedUntil, 0);
    }
    entry = server._recordPinFailure("10.0.0.9", now);
    assert.equal(entry.lockedUntil, now + 30000);
    entry = server._recordPinFailure("10.0.0.9", now + 1);
    assert.equal(entry.lockedUntil, now + 1 + 60000);
    entry = server._recordPinFailure("10.0.0.9", now + 1);
    assert.equal(entry.lockedUntil, now + 1 + 120000);
    entry = server._recordPinFailure("10.0.0.9", now + 1);
    assert.equal(entry.lockedUntil, now + 1 + 240000);
    entry = server._recordPinFailure("10.0.0.9", now + 1);
    assert.equal(entry.lockedUntil, now + 1 + 300000);
    entry = server._recordPinFailure("10.0.0.9", now + 1);
    assert.equal(entry.lockedUntil, now + 1 + 300000);

    // A different IP has its own counter.
    const other = server._recordPinFailure("10.0.0.10", now + 1);
    assert.equal(other.failures, 1);
    assert.equal(other.lockedUntil, 0);
  } finally {
    server.stop();
  }
});

test("PIN failure entries expire, stay bounded and are isolated per IP", async () => {
  const server = await startServer({
    pin: "1234",
    pinMaxAttempts: 2,
    pinLockoutMs: 1000,
    pinLockoutMaxMs: 4000,
    pinFailureTtlMs: 1000,
    pinFailureMaxEntries: 3
  });
  try {
    server._recordPinFailure("10.0.0.1", 1000);
    assert.equal(server._pinFailures.get("10.0.0.1").failures, 1);
    server._recordPinFailure("10.0.0.2", 1000);
    assert.equal(server._pinFailures.get("10.0.0.2").failures, 1);

    server._recordPinFailure("10.0.0.1", 1000);
    assert.equal(server._pinFailures.get("10.0.0.1").lockedUntil, 2000);

    // While the lockout is active the entry is kept even after the TTL.
    server._prunePinFailures(1900);
    assert.equal(server._pinFailures.has("10.0.0.1"), true);

    // Once unlocked and older than the TTL, entries are removed.
    server._prunePinFailures(2001);
    assert.equal(server._pinFailures.size, 0);

    // Size cap: adding a fourth fresh entry evicts the oldest one.
    server._recordPinFailure("10.1.0.1", 5000);
    server._recordPinFailure("10.1.0.2", 5000);
    server._recordPinFailure("10.1.0.3", 5000);
    assert.equal(server._pinFailures.size, 3);
    server._recordPinFailure("10.1.0.4", 5000);
    assert.equal(server._pinFailures.size, 3);
    assert.equal(server._pinFailures.has("10.1.0.1"), false);
    assert.equal(server._pinFailures.has("10.1.0.4"), true);
  } finally {
    server.stop();
  }
});
test("an active session rejects a second sender as busy", async () => {
  const server = await startServer();
  const first = connectWs(server.port);
  let second;
  try {
    await first.opened;
    await first.waitFor((m) => m.type === "ready");
    const offerPromise = nextEvent(server, "offer");
    first.ws.send(JSON.stringify({ type: "offer", sdp: OFFER_SDP }));
    await offerPromise;

    second = connectWs(server.port);
    await second.opened;
    const busy = await second.waitFor((m) => m.type === "error");
    assert.equal(busy.code, "busy");
    assert.equal(await second.closed, 4002);
    assert.equal(server.getStatus().state, "negotiating");
  } finally {
    first.ws.close();
    if (second) second.ws.close();
    server.stop();
  }
});

test("a new idle connection replaces a stale idle connection", async () => {
  const server = await startServer();
  const first = connectWs(server.port);
  let second;
  try {
    await first.opened;
    await first.waitFor((m) => m.type === "ready");

    second = connectWs(server.port);
    await second.opened;
    const replaced = await first.waitFor((m) => m.type === "error");
    assert.equal(replaced.code, "replaced");
    assert.equal(await first.closed, 4001);
    await second.waitFor((m) => m.type === "ready");
  } finally {
    first.ws.close();
    if (second) second.ws.close();
    server.stop();
  }
});

test("sender disconnect while active notifies the frontend with a stop event", async () => {
  const server = await startServer();
  const client = connectWs(server.port);
  try {
    await client.opened;
    await client.waitFor((m) => m.type === "ready");
    const offerPromise = nextEvent(server, "offer");
    client.ws.send(JSON.stringify({ type: "offer", sdp: OFFER_SDP }));
    await offerPromise;

    const stopPromise = nextEvent(server, "stop");
    client.ws.close();
    const stop = await stopPromise;
    assert.equal(stop.reason, "sender-disconnected");
    assert.equal(server.getStatus().state, "idle");
  } finally {
    server.stop();
  }
});

test("frontend reload cancels an in-progress stream and asks the sender to stop", async () => {
  const server = await startServer();
  const client = connectWs(server.port);
  try {
    await client.opened;
    await client.waitFor((m) => m.type === "ready");
    const offerPromise = nextEvent(server, "offer");
    client.ws.send(JSON.stringify({ type: "offer", sdp: OFFER_SDP }));
    await offerPromise;
    server.relayFromFrontend({ type: "answer", sdp: ANSWER_SDP });
    await client.waitFor((m) => m.type === "answer");
    client.ws.send(JSON.stringify({ type: "streaming" }));
    await waitForState(server, "streaming");

    const stopPromise = nextEvent(server, "stop");
    server.registerFrontend();
    const stop = await stopPromise;
    assert.equal(stop.reason, "receiver-reconnected");
    const senderStop = await client.waitFor((m) => m.type === "stop");
    assert.equal(senderStop.reason, "receiver-reconnected");
    assert.equal(server.getStatus().state, "waiting");
  } finally {
    client.ws.close();
    server.stop();
  }
});

test("re-registering frontend while negotiating re-sends the offer", async () => {
  const server = await startServer();
  const client = connectWs(server.port);
  try {
    await client.opened;
    await client.waitFor((m) => m.type === "ready");
    const offerPromise = nextEvent(server, "offer");
    client.ws.send(JSON.stringify({ type: "offer", sdp: OFFER_SDP }));
    await offerPromise;

    const againPromise = nextEvent(server, "offer");
    server.registerFrontend();
    const again = await againPromise;
    assert.equal(again.sdp, OFFER_SDP);
    assert.equal(server.getStatus().state, "negotiating");
  } finally {
    client.ws.close();
    server.stop();
  }
});

test("each server gets an ephemeral port when port is 0", async () => {
  const a = await startServer();
  const b = await startServer();
  try {
    assert.notEqual(a.port, b.port);
    assert.ok(a.port > 0);
  } finally {
    a.stop();
    b.stop();
  }
});
