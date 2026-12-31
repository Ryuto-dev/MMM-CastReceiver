"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SENDER_PATH = path.resolve(__dirname, "..", "public", "sender.js");
const SENDER_SRC = fs.readFileSync(SENDER_PATH, "utf8");

function createTimers() {
  let nextId = 1;
  const tasks = new Map();
  return {
    setTimeout(fn, ms) {
      const id = nextId++;
      tasks.set(id, { id, fn, ms });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
    list() {
      return [...tasks.values()];
    },
    fireByMs(ms) {
      const matches = [...tasks.values()].filter((t) => t.ms === ms);
      for (const task of matches) {
        if (tasks.has(task.id)) {
          tasks.delete(task.id);
          task.fn();
        }
      }
      return matches.length;
    }
  };
}

function makeEl(id) {
  const listeners = new Map();
  return {
    id,
    textContent: "",
    value: "",
    disabled: false,
    hidden: false,
    checked: false,
    dataset: {},
    focused: false,
    selected: false,
    focus() {
      this.focused = true;
    },
    select() {
      this.selected = true;
    },
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    trigger(name, event = {}) {
      for (const fn of listeners.get(name) || []) fn(event);
    }
  };
}

function createSenderHarness(options = {}) {
  const timers = createTimers();
  const els = {
    title: makeEl("title"),
    receiver: makeEl("receiver"),
    statusBox: makeEl("statusBox"),
    statusText: makeEl("statusText"),
    pinRow: makeEl("pinRow"),
    pinLabel: makeEl("pinLabel"),
    pinInput: makeEl("pinInput"),
    pinBtn: makeEl("pinBtn"),
    audioRow: makeEl("audioRow"),
    audioCheck: makeEl("audioCheck"),
    audioLabel: makeEl("audioLabel"),
    shareBtn: makeEl("shareBtn"),
    shareLabel: makeEl("shareLabel"),
    rotateBtn: makeEl("rotateBtn"),
    stopBtn: makeEl("stopBtn"),
    hint: makeEl("hint"),
    error: makeEl("error"),
    footerNote: makeEl("footerNote")
  };

  const windowListeners = new Map();
  const sockets = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 1; // OPEN
      this.sent = [];
      this.listeners = new Map();
      sockets.push(this);
    }
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(fn);
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.readyState = 3;
      this.emit("close", {});
    }
    emit(name, event) {
      for (const fn of this.listeners.get(name) || []) fn(event);
    }
    receive(obj) {
      this.emit("message", { data: JSON.stringify(obj) });
    }
  }
  FakeWebSocket.OPEN = 1;

  const peers = [];
  const appliedParams = [];
  class FakeRTCPeerConnection {
    constructor() {
      this.signalingState = "stable";
      this.iceGatheringState = "complete";
      this.connectionState = "new";
      this.localDescription = null;
      this.onconnectionstatechange = null;
      this.closed = false;
      this.tracks = [];
      this.offerOptions = [];
      peers.push(this);
    }
    addTrack(track) {
      this.tracks.push(track);
    }
    getSenders() {
      return this.tracks.map((track) => ({
        track,
        getParameters: () => ({ encodings: [{}] }),
        setParameters: async (params) => {
          appliedParams.push(params);
        }
      }));
    }
    async createOffer(opts) {
      this.offerOptions.push(opts || {});
      return { type: "offer", sdp: `v=0\r\noffer-${this.offerOptions.length}\r\n` };
    }
    async setLocalDescription(desc) {
      this.localDescription = desc;
      this.signalingState = "have-local-offer";
    }
    async setRemoteDescription() {
      this.signalingState = "stable";
    }
    addEventListener() {}
    removeEventListener() {}
    close() {
      this.closed = true;
      this.connectionState = "closed";
    }
  }

  const getDisplayMediaCalls = [];
  const navigator = {
    language: options.lang || "en-US",
    userAgent: "Mozilla/5.0 Chrome/130",
    mediaDevices: {
      getDisplayMedia(constraints) {
        getDisplayMediaCalls.push(constraints);
        if (options.getDisplayMedia) return options.getDisplayMedia(constraints);
        const videoTrack = {
          kind: "video",
          onended: null,
          stopped: false,
          stop() {
            this.stopped = true;
          },
          applyConstraints: async () => {}
        };
        const audioTrack = {
          kind: "audio",
          onended: null,
          stopped: false,
          stop() {
            this.stopped = true;
          }
        };
        return Promise.resolve({
          getTracks: () => [videoTrack, audioTrack],
          getVideoTracks: () => [videoTrack],
          getAudioTracks: () => [audioTrack]
        });
      }
    }
  };

  const context = {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    Promise,
    JSON,
    Number,
    Boolean,
    String,
    Array,
    Error,
    location: { protocol: "https:", host: "127.0.0.1:8090" },
    navigator,
    document: {
      documentElement: { lang: "en" },
      title: "",
      getElementById: (id) => els[id] || null
    },
    window: {
      isSecureContext: true,
      addEventListener(name, fn) {
        if (!windowListeners.has(name)) windowListeners.set(name, []);
        windowListeners.get(name).push(fn);
      },
      emit(name, event = {}) {
        for (const fn of windowListeners.get(name) || []) fn(event);
      }
    },
    WebSocket: FakeWebSocket,
    RTCPeerConnection: FakeRTCPeerConnection
  };

  vm.runInNewContext(SENDER_SRC, context, { filename: "public/sender.js" });

  return {
    els,
    timers,
    sockets,
    peers,
    appliedParams,
    getDisplayMediaCalls,
    window: context.window
  };
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test("sender locks Share button while getDisplayMedia picker is open and caps resolution/bitrate", async () => {
  let resolvePicker;
  const h = createSenderHarness({
    getDisplayMedia() {
      return new Promise((resolve) => {
        resolvePicker = resolve;
      });
    }
  });
  const ws = h.sockets[0];
  ws.receive({ type: "hello", receiverName: "HomeMonitor", pinRequired: false, audioEnabled: false });
  ws.receive({ type: "ready" });
  assert.equal(h.els.shareBtn.disabled, false);

  h.els.shareBtn.trigger("click");
  // While picker is open, Share button must be disabled.
  assert.equal(h.els.shareBtn.disabled, true);
  h.els.shareBtn.trigger("click");
  assert.equal(h.getDisplayMediaCalls.length, 1);

  // Verify orientation-neutral max dimensions and fps constraints requested.
  assert.equal(h.getDisplayMediaCalls[0].video.width.max, 1920);
  assert.equal(h.getDisplayMediaCalls[0].video.width.ideal, undefined);
  assert.equal(h.getDisplayMediaCalls[0].video.height.max, 1920);
  assert.equal(h.getDisplayMediaCalls[0].video.height.ideal, undefined);
  assert.equal(h.getDisplayMediaCalls[0].video.frameRate.max, 30);

  const videoTrack = {
    kind: "video",
    onended: null,
    stop() {},
    applyConstraints: async () => {}
  };
  const audioTrack = {
    kind: "audio",
    onended: null,
    stop() {}
  };
  resolvePicker({
    getTracks: () => [videoTrack, audioTrack],
    getVideoTracks: () => [videoTrack],
    getAudioTracks: () => [audioTrack]
  });
  await flush();

  // Bitrate cap and sharpness preference applied on video sender.
  assert.equal(h.appliedParams.length, 1);
  assert.equal(h.appliedParams[0].encodings[0].maxBitrate, 4_000_000);
  assert.equal(h.appliedParams[0].encodings[0].maxFramerate, 30);
  assert.equal(h.appliedParams[0].degradationPreference, "maintain-resolution");

  // Audio track ending must not stop the video share.
  assert.equal(audioTrack.onended, null);
  assert.equal(typeof videoTrack.onended, "function");

  // Rotate button cycles 90 -> 180 -> 270 -> 0 while sharing.
  assert.equal(h.els.rotateBtn.hidden, false);
  h.els.rotateBtn.trigger("click");
  assert.match(h.els.rotateBtn.textContent, /90°/);
  assert.ok(ws.sent.some((m) => m.type === "rotate" && m.angle === 90));
  h.els.rotateBtn.trigger("click");
  assert.ok(ws.sent.some((m) => m.type === "rotate" && m.angle === 180));

  // Answer timeout fires when receiver does not reply (M-2).
  assert.equal(h.timers.fireByMs(15000), 1);
  assert.match(h.els.error.textContent, /No response from MagicMirror/);
  assert.equal(h.els.rotateBtn.hidden, true);
  assert.ok(ws.sent.some((m) => m.type === "stop"));
});

test("sender handles ICE restart, PIN lockout messages, stop reasons, and bfcache pageshow", async () => {
  const h = createSenderHarness();
  const ws = h.sockets[0];
  ws.receive({ type: "hello", receiverName: "HomeMonitor", pinRequired: true, audioEnabled: false });

  // Non-digit stripping on input and validation on submit.
  h.els.pinInput.value = "12a3b4";
  h.els.pinInput.trigger("input");
  assert.equal(h.els.pinInput.value, "1234");
  h.els.pinInput.value = "";
  h.els.pinBtn.trigger("click");
  assert.match(h.els.error.textContent, /digits/i);

  ws.receive({ type: "auth-failed", attemptsLeft: 3 });
  assert.match(h.els.error.textContent, /3 attempts left/);
  ws.receive({ type: "auth-failed", locked: true, retryAfterSeconds: 30 });
  assert.match(h.els.error.textContent, /30 s/);

  ws.receive({ type: "ready" });
  h.els.shareBtn.trigger("click");
  await flush();

  ws.receive({ type: "answer", sdp: "v=0\r\nanswer\r\n" });
  await flush();

  // Receiver requests ICE restart.
  ws.receive({ type: "ice-restart" });
  await flush();
  assert.equal(h.peers[0].offerOptions.length, 2);
  assert.equal(h.peers[0].offerOptions[1].iceRestart, true);
  assert.ok(ws.sent.some((m) => m.type === "offer" && m.iceRestart === true));

  // Receiver stop reason is surfaced in UI.
  ws.receive({ type: "stop", reason: "connection-timeout" });
  assert.match(h.els.error.textContent, /timed out/i);

  // Unload & bfcache restore triggers a new WebSocket connection.
  h.window.emit("pagehide");
  assert.equal(h.sockets.length, 1);
  h.window.emit("pageshow", { persisted: true });
  assert.equal(h.sockets.length, 2);
});
