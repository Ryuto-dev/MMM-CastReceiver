"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND_PATH = path.resolve(__dirname, "..", "MMM-CastReceiver.js");
const FRONTEND_SRC = fs.readFileSync(FRONTEND_PATH, "utf8");

function makeFakeElement(tag) {
  const classes = new Set();
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    id: "",
    className: "",
    textContent: "",
    style: {},
    attrs: {},
    children: [],
    isConnected: true,
    muted: false,
    paused: true,
    srcObject: null,
    playCalls: 0,
    pauseCalls: 0,
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      contains: (name) => classes.has(name)
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    removeEventListener(name, fn) {
      const list = listeners.get(name);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(name, event = {}) {
      for (const fn of listeners.get(name) || []) fn(event);
    },
    matches(selector) {
      return selector
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .includes(this.tagName.toLowerCase());
    },
    querySelectorAll() {
      return [];
    },
    play() {
      this.playCalls += 1;
      this.paused = false;
      return Promise.resolve();
    },
    pause() {
      this.pauseCalls += 1;
      this.paused = true;
    }
  };
  return el;
}

function createHarness(options = {}) {
  const mediaElements = options.mediaElements || [];
  const docListeners = new Map();
  const body = makeFakeElement("body");
  body.querySelectorAll = (sel) => (sel.includes("audio") ? mediaElements : []);

  const document = {
    body,
    createElement: (tag) => makeFakeElement(tag),
    querySelectorAll: (sel) => (sel.includes("audio") ? mediaElements : []),
    addEventListener(name, fn, capture) {
      if (!docListeners.has(name)) docListeners.set(name, []);
      docListeners.get(name).push({ fn, capture: Boolean(capture) });
    },
    removeEventListener(name, fn) {
      const list = docListeners.get(name);
      if (!list) return;
      const idx = list.findIndex((entry) => entry.fn === fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    emit(name, event) {
      for (const { fn } of [...(docListeners.get(name) || [])]) fn(event);
    }
  };

  let origSpeakCalls = 0;
  const speechSynthesis = {
    cancelCalls: 0,
    cancel() {
      this.cancelCalls += 1;
    },
    speak() {
      origSpeakCalls += 1;
    }
  };

  const window = {
    speechSynthesis,
    addEventListener() {}
  };

  const peers = [];
  const remoteDescriptions = [];
  class FakeMediaStream {
    constructor(tracks = []) {
      this.tracks = [...tracks];
    }
    addTrack(track) {
      this.tracks.push(track);
    }
    getTracks() {
      return this.tracks;
    }
  }

  class FakeRTCPeerConnection {
    constructor() {
      this.signalingState = "stable";
      this.iceGatheringState = "complete";
      this.connectionState = "new";
      this.localDescription = null;
      this.ontrack = null;
      this.onconnectionstatechange = null;
      this.closed = false;
      this.index = peers.length;
      peers.push(this);
      if (options.onPeerCreated) options.onPeerCreated(this);
    }
    async setRemoteDescription(desc) {
      remoteDescriptions.push(desc);
      if (options.setRemoteDescription) {
        return options.setRemoteDescription(this, desc);
      }
      this.signalingState = "have-remote-offer";
    }
    async createAnswer() {
      if (options.createAnswer) return options.createAnswer(this);
      return { type: "answer", sdp: `v=0\r\nanswer-${this.index}\r\n` };
    }
    async setLocalDescription(desc) {
      this.localDescription = desc;
      this.signalingState = "stable";
    }
    addEventListener() {}
    removeEventListener() {}
    close() {
      this.closed = true;
      this.connectionState = "closed";
    }
  }

  const observers = [];
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  }

  const makeModule = (identifier) => {
    const calls = [];
    return {
      identifier,
      calls,
      hide(speed, cb, opts) {
        calls.push({ action: "hide", opts });
        if (cb) cb();
      },
      show(speed, cb, opts) {
        calls.push({ action: "show", opts });
        if (cb) cb();
      }
    };
  };

  const otherModules = [makeModule("module_1_clock"), makeModule("module_2_weather")];
  let registered = null;
  const socketNotifications = [];
  const notifications = [];

  const context = {
    console,
    setTimeout,
    clearTimeout,
    Promise,
    WeakSet,
    Set,
    Map,
    Object,
    document,
    window,
    MediaStream: FakeMediaStream,
    RTCPeerConnection: FakeRTCPeerConnection,
    MutationObserver: FakeMutationObserver,
    Log: { log() {}, warn() {}, error() {} },
    MM: {
      getModules: () => [instance, ...otherModules]
    },
    Module: {
      register(name, def) {
        registered = { name, def };
      }
    }
  };

  vm.runInNewContext(FRONTEND_SRC, context, { filename: "MMM-CastReceiver.js" });

  const instance = Object.create(registered.def);
  instance.identifier = "module_3_cast";
  instance.config = { ...registered.def.defaults, ...(options.config || {}) };
  instance.sendSocketNotification = (n, p) => socketNotifications.push({ notification: n, payload: p });
  instance.sendNotification = (n, p) => notifications.push({ notification: n, payload: p });
  instance.start();

  return {
    instance,
    window,
    document,
    speechSynthesis,
    getOrigSpeakCalls: () => origSpeakCalls,
    otherModules,
    peers,
    remoteDescriptions,
    observers,
    socketNotifications,
    notifications
  };
}

test("frontend does not expose window.__mmmCastReceiver and hides/shows other modules with lockString", async () => {
  const h = createHarness();
  assert.equal("__mmmCastReceiver" in h.window, false);

  h.instance.socketNotificationReceived("CAST_SIGNAL", {
    type: "offer",
    sdp: "v=0\r\noffer-1\r\n",
    audio: false
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  for (const mod of h.otherModules) {
    assert.equal(mod.calls.length, 1);
    assert.equal(mod.calls[0].action, "hide");
    assert.equal(mod.calls[0].opts.lockString, "module_3_cast");
  }
  assert.ok(h.notifications.some((n) => n.notification === "SCREENCAST_STARTED"));

  h.instance.socketNotificationReceived("CAST_SIGNAL", { type: "stop", reason: "sender-stopped" });
  for (const mod of h.otherModules) {
    assert.equal(mod.calls.length, 2);
    assert.equal(mod.calls[1].action, "show");
    assert.equal(mod.calls[1].opts.lockString, "module_3_cast");
  }
  assert.ok(h.notifications.some((n) => n.notification === "SCREENCAST_STOPPED"));
});

test("stale offer failure does not tear down a newer peer connection (M-1)", async () => {
  let rejectFirst;
  const h = createHarness({
    setRemoteDescription(pc) {
      if (pc.index === 0) {
        return new Promise((resolve, reject) => {
          rejectFirst = reject;
        });
      }
      pc.signalingState = "have-remote-offer";
      return Promise.resolve();
    }
  });

  h.instance.socketNotificationReceived("CAST_SIGNAL", {
    type: "offer",
    sdp: "v=0\r\noffer-stale\r\n",
    audio: false
  });
  h.instance.socketNotificationReceived("CAST_SIGNAL", {
    type: "offer",
    sdp: "v=0\r\noffer-new\r\n",
    audio: false
  });

  rejectFirst(new Error("stale failure"));
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(h.peers.length, 2);
  assert.equal(h.peers[0].closed, true);
  assert.equal(h.peers[1].closed, false);
  assert.equal(h.instance._pc, h.peers[1]);
  assert.equal(
    h.socketNotifications.some((n) => n.notification === "CAST_SIGNAL" && n.payload.type === "stop"),
    false
  );
  assert.ok(
    h.socketNotifications.some((n) => n.notification === "CAST_SIGNAL" && n.payload.type === "answer")
  );
  h.instance._closePeer();
});

test("muteOthers intercepts re-play/unmute, blocks speechSynthesis.speak, and skips detached elements", async () => {
  const activeAudio = makeFakeElement("audio");
  activeAudio.paused = false;
  activeAudio.muted = false;

  const detachedAudio = makeFakeElement("audio");
  detachedAudio.paused = false;
  detachedAudio.muted = false;

  const h = createHarness({ mediaElements: [activeAudio, detachedAudio] });
  h.instance._enterCastMode();

  assert.equal(activeAudio.paused, true);
  assert.equal(activeAudio.muted, true);
  assert.equal(h.speechSynthesis.cancelCalls, 1);

  // Module tries to resume and unmute during cast.
  activeAudio.paused = false;
  activeAudio.muted = false;
  h.document.emit("play", { target: activeAudio });
  assert.equal(activeAudio.paused, true);
  assert.equal(activeAudio.muted, true);

  // Module tries to speak during cast.
  h.speechSynthesis.speak({ text: "hello" });
  assert.equal(h.getOrigSpeakCalls(), 0);

  // Detached element should not be resumed on exit.
  detachedAudio.isConnected = false;
  const activePlaysBefore = activeAudio.playCalls;
  const detachedPlaysBefore = detachedAudio.playCalls;

  h.instance._exitCastMode();
  assert.equal(activeAudio.muted, false);
  assert.equal(activeAudio.playCalls, activePlaysBefore + 1);
  assert.equal(detachedAudio.playCalls, detachedPlaysBefore);

  // speechSynthesis.speak is restored.
  h.speechSynthesis.speak({ text: "after" });
  assert.equal(h.getOrigSpeakCalls(), 1);
});

test("receiver handles streamless ontrack, respects msg.audio, and triggers ICE restart on failure", async () => {
  const h = createHarness({ config: { audio: true } });
  h.instance.socketNotificationReceived("CAST_SIGNAL", {
    type: "offer",
    sdp: "v=0\r\noffer-video-only\r\n",
    audio: false
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  const pc = h.peers[0];
  pc.ontrack({ track: { kind: "video" }, streams: [] });
  assert.equal(h.instance._video.muted, true);
  assert.equal(h.instance._video.srcObject.getTracks().length, 1);

  pc.ontrack({ track: { kind: "audio" }, streams: [] });
  assert.equal(h.instance._video.srcObject.getTracks().length, 2);

  // Connection failed -> should request ice-restart once instead of stopping immediately.
  pc.connectionState = "failed";
  pc.onconnectionstatechange();
  assert.ok(
    h.socketNotifications.some(
      (n) => n.notification === "CAST_SIGNAL" && n.payload.type === "ice-restart"
    )
  );
  assert.equal(
    h.socketNotifications.some((n) => n.notification === "CAST_SIGNAL" && n.payload.type === "stop"),
    false
  );

  // A second failure after ice-restart stops cleanly.
  pc.onconnectionstatechange();
  assert.ok(
    h.socketNotifications.some(
      (n) =>
        n.notification === "CAST_SIGNAL" &&
        n.payload.type === "stop" &&
        n.payload.reason === "connection-failed"
    )
  );
});

test("receiver strips urn:3gpp:video-orientation from offer SDP and applies rotation classes", async () => {
  const h = createHarness({ config: { rotation: 90 } });
  assert.equal(h.instance._video.classList.contains("rot-90"), true);

  const offerWithCvo = [
    "v=0",
    "o=- 1 1 IN IP4 127.0.0.1",
    "s=-",
    "m=video 9 UDP/TLS/RTP/SAVPF 96",
    "a=extmap:4 urn:3gpp:video-orientation",
    "a=extmap:5 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01",
    "a=extmap:6/sendonly urn:3gpp:video-orientation"
  ].join("\r\n");

  h.instance.socketNotificationReceived("CAST_SIGNAL", {
    type: "offer",
    sdp: offerWithCvo,
    audio: false
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(h.remoteDescriptions.length, 1);
  assert.doesNotMatch(h.remoteDescriptions[0].sdp, /urn:3gpp:video-orientation/);
  assert.match(h.remoteDescriptions[0].sdp, /transport-wide-cc-extensions-01/);

  // Sender rotates 90° -> combined with config.rotation 90° => 180°.
  h.instance.socketNotificationReceived("CAST_SIGNAL", { type: "rotate", angle: 90 });
  assert.equal(h.instance._video.classList.contains("rot-180"), true);
  assert.equal(h.instance._video.classList.contains("rot-90"), false);

  h.instance.socketNotificationReceived("CAST_SIGNAL", { type: "rotate", angle: 180 });
  assert.equal(h.instance._video.classList.contains("rot-270"), true);

  // Stop resets sender rotation while preserving base config.rotation (90°).
  h.instance.socketNotificationReceived("CAST_SIGNAL", { type: "stop", reason: "sender-stopped" });
  assert.equal(h.instance._video.classList.contains("rot-90"), true);
  assert.equal(h.instance._video.classList.contains("rot-270"), false);
});
