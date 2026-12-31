"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const https = require("node:https");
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

function connectWs(port) {
  const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { rejectUnauthorized: false });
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

function httpRequest(port, requestPath, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: "127.0.0.1", port, path: requestPath, method, rejectUnauthorized: false },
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

    const info = await httpGet(server.port, "/api/info");
    assert.equal(info.status, 200);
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

test("validates digits-only PIN option in CastServer constructor", async () => {
  for (const invalid of ["abc", "12a", -1, 12.5]) {
    assert.throws(
      () => new CastServer({ cert, key, pin: invalid }),
      /digits \(0-9\) only/
    );
  }
  const leadingZero = await startServer({ pin: "0482" });
  leadingZero.stop();
  const numericInt = await startServer({ pin: 4821 });
  numericInt.stop();
  const zeroPin = await startServer({ pin: 0 });
  try {
    assert.equal(zeroPin.getStatus().pinRequired, true);
  } finally {
    zeroPin.stop();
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
    assert.equal("attemptsLeft" in failed, false);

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

test("PIN allows unlimited retries and rejects non-numeric input without closing", async () => {
  const server = await startServer({ pin: "0999" });
  const client = connectWs(server.port);
  try {
    await client.opened;
    await client.waitFor((m) => m.type === "hello");

    for (let i = 0; i < 10; i += 1) {
      const attempt = i === 0 ? "abcd" : String(i).padStart(4, "0");
      client.ws.send(JSON.stringify({ type: "auth", pin: attempt }));
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const failures = client.messages.filter((m) => m.type === "auth-failed");
    assert.equal(failures.length, 10);
    assert.equal(failures.every((m) => !("attemptsLeft" in m)), true);
    assert.equal(client.ws.readyState, WebSocket.OPEN);

    client.ws.send(JSON.stringify({ type: "auth", pin: "0999" }));
    await client.waitFor((m) => m.type === "ready");
    assert.equal(server.getStatus().state, "waiting");
  } finally {
    client.ws.close();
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
