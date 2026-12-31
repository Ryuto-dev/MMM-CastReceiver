/* global Module, Log */

/*
 * MMM-CastReceiver
 *
 * Receives WebRTC screen shares via the bundled signaling server (node_helper)
 * and shows them as a fullscreen overlay above MagicMirror². While casting,
 * other modules are hidden and other media in the page is paused/muted.
 */

const CONNECT_TIMEOUT_MS = 15000;
const ICE_GATHERING_TIMEOUT_MS = 2500;
const DISCONNECT_GRACE_MS = 8000;

function waitForIceGathering(pc, timeoutMs) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

Module.register("MMM-CastReceiver", {
  defaults: {
    // HTTPS / WebSocket signaling server port (sender page: https://<pi-ip>:<port>/)
    port: 8090,
    bind: "0.0.0.0",

    // Only devices in these IPv4 CIDR ranges may connect. Empty = deny all.
    allowedSubnets: ["192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12", "127.0.0.0/8"],

    // Optional PIN required on the sender page. Empty = no PIN.
    pin: "",

    // Receive audio from the sender (default false = video only, muted).
    audio: false,

    // Pause / mute other media elements in the MagicMirror page while casting.
    muteOthers: true,

    // Name shown on the sender page.
    receiverName: "MagicMirror",

    // Where generated self-signed certificate files are stored (relative to module dir).
    runtimeDir: "runtime",

    // Optional custom certificate files (absolute, or relative to the module dir).
    tlsCert: "",
    tlsKey: ""
  },

  getStyles() {
    return ["MMM-CastReceiver.css"];
  },

  getDom() {
    const wrapper = document.createElement("div");
    wrapper.className = "mmm-cast-receiver-placeholder";
    wrapper.style.display = "none";
    return wrapper;
  },

  start() {
    Log.log("[MMM-CastReceiver] Starting module");
    this._pc = null;
    this._overlay = null;
    this._video = null;
    this._inCastMode = false;
    this._savedMedia = null;
    this._mutedElements = null;
    this._mediaObserver = null;
    this._connectTimer = null;
    this._disconnectTimer = null;
    this._castConnected = false;
    this._lastStatus = null;

    // Remember our own instance on window for easier debugging in DevTools.
    window.__mmmCastReceiver = this;

    this._buildOverlay();
    this.sendSocketNotification("CAST_INIT", { ...this.config });
  },

  socketNotificationReceived(notification, payload) {
    if (notification === "CAST_STATUS") {
      this._lastStatus = payload || null;
      return;
    }
    if (notification === "CAST_ERROR") {
      Log.error(`[MMM-CastReceiver] Server error: ${payload && payload.message ? payload.message : payload}`);
      return;
    }
    if (notification !== "CAST_SIGNAL" || !payload || typeof payload !== "object") return;

    if (payload.type === "offer") {
      this._handleOffer(payload).catch((err) => {
        Log.error(`[MMM-CastReceiver] Failed to handle offer: ${err && err.message ? err.message : err}`);
        this._stopLocal("negotiation-failed");
      });
    } else if (payload.type === "stop") {
      this._handleRemoteStop(payload.reason);
    }
  },

  // ── Overlay DOM ────────────────────────────────────────────

  _buildOverlay() {
    if (this._overlay) return;
    if (!document.body) {
      window.addEventListener("DOMContentLoaded", () => this._buildOverlay(), { once: true });
      return;
    }

    const overlay = document.createElement("div");
    overlay.id = "mmm-cast-overlay";
    overlay.className = "mmm-cast-overlay";
    overlay.setAttribute("aria-hidden", "true");

    const video = document.createElement("video");
    video.id = "mmm-cast-video";
    video.className = "mmm-cast-video";
    video.autoplay = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.muted = !this.config.audio;

    const spinner = document.createElement("div");
    spinner.className = "mmm-cast-spinner";
    const ring = document.createElement("div");
    ring.className = "mmm-cast-spinner-ring";
    const text = document.createElement("div");
    text.className = "mmm-cast-spinner-text";
    text.textContent = "接続中…";
    spinner.appendChild(ring);
    spinner.appendChild(text);

    overlay.appendChild(video);
    overlay.appendChild(spinner);
    document.body.appendChild(overlay);

    video.addEventListener("playing", () => {
      overlay.classList.add("playing");
    });
    video.addEventListener("waiting", () => {
      overlay.classList.remove("playing");
    });

    this._overlay = overlay;
    this._video = video;
  },

  // ── Cast mode (fullscreen / mute others) ───────────────────

  _enterCastMode() {
    this._buildOverlay();
    if (!this._overlay) return;
    if (!this._inCastMode) {
      this._inCastMode = true;
      document.body.classList.add("mmm-cast-active");
      this._overlay.classList.add("visible");
      this._overlay.setAttribute("aria-hidden", "false");
      if (this.config.muteOthers) this._muteOtherMedia();
      this.sendNotification("SCREENCAST_STARTED");
    }
  },

  _exitCastMode() {
    if (this._overlay) {
      this._overlay.classList.remove("visible", "playing");
      this._overlay.setAttribute("aria-hidden", "true");
    }
    if (this._video) {
      try {
        this._video.pause();
      } catch {
        /* ignore */
      }
      this._video.srcObject = null;
    }
    document.body.classList.remove("mmm-cast-active");
    this._restoreOtherMedia();
    if (this._inCastMode) {
      this._inCastMode = false;
      this.sendNotification("SCREENCAST_STOPPED");
    }
  },

  _muteOtherMedia() {
    if (!this._savedMedia) {
      this._savedMedia = [];
      this._mutedElements = new WeakSet();
    }
    const silence = (el) => {
      if (!el || el === this._video || this._mutedElements.has(el)) return;
      this._mutedElements.add(el);
      this._savedMedia.push({ el, muted: el.muted, paused: el.paused });
      try {
        if (!el.paused) el.pause();
        el.muted = true;
      } catch {
        /* ignore */
      }
    };

    document.querySelectorAll("audio, video").forEach(silence);
    try {
      if (window.speechSynthesis) window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }

    // Catch media elements that modules create lazily while casting.
    if (!this._mediaObserver && typeof MutationObserver === "function") {
      this._mediaObserver = new MutationObserver((mutations) => {
        if (!this._inCastMode) return;
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (!node || node.nodeType !== 1) continue;
            if (node.matches && node.matches("audio, video")) silence(node);
            if (node.querySelectorAll) node.querySelectorAll("audio, video").forEach(silence);
          }
        }
      });
      this._mediaObserver.observe(document.body, { childList: true, subtree: true });
    }
  },

  _restoreOtherMedia() {
    if (this._mediaObserver) {
      this._mediaObserver.disconnect();
      this._mediaObserver = null;
    }
    if (!this._savedMedia) return;
    for (const { el, muted, paused } of this._savedMedia) {
      try {
        el.muted = muted;
        if (!paused && el.isConnected) {
          const p = el.play();
          if (p && typeof p.catch === "function") p.catch(() => {});
        }
      } catch {
        /* ignore */
      }
    }
    this._savedMedia = null;
    this._mutedElements = null;
  },

  // ── WebRTC signaling ───────────────────────────────────────

  async _handleOffer(msg) {
    // Tear down any previous peer, but keep cast mode active.
    this._closePeer();
    this._enterCastMode();
    if (this._overlay) this._overlay.classList.remove("playing");
    if (this._video) this._video.srcObject = null;
    this._castConnected = false;

    const pc = new RTCPeerConnection({ iceServers: [] });
    const fallbackStream = new MediaStream();
    const shouldUnmute = Boolean(this.config.audio && msg.audio);
    this._pc = pc;

    pc.ontrack = (event) => {
      if (this._pc !== pc) return;
      let stream = event.streams && event.streams[0];
      if (!stream) {
        fallbackStream.addTrack(event.track);
        stream = fallbackStream;
      }
      if (this._video.srcObject !== stream) {
        this._video.srcObject = stream;
      }
      if (event.track.kind === "video" || this._video.paused) {
        this._video.muted = !shouldUnmute;
        const p = this._video.play();
        if (p && typeof p.catch === "function") {
          p.catch((err) => {
            if (this._video && !this._video.muted) {
              // Autoplay policies may reject unmuted playback; fall back to muted video.
              Log.warn(
                `[MMM-CastReceiver] video.play() failed, retrying muted: ${err && err.message ? err.message : err}`
              );
              this._video.muted = true;
              const retry = this._video.play();
              if (retry && typeof retry.catch === "function") retry.catch(() => {});
            } else {
              Log.warn(`[MMM-CastReceiver] video.play() failed: ${err && err.message ? err.message : err}`);
            }
          });
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (this._pc !== pc) return;
      const state = pc.connectionState;
      if (state === "connected") {
        this._castConnected = true;
        this._clearConnectTimer();
        this._clearDisconnectTimer();
      } else if (state === "failed") {
        this._stopLocal("connection-failed");
      } else if (state === "disconnected") {
        this._clearDisconnectTimer();
        this._disconnectTimer = setTimeout(() => {
          if (this._pc === pc && pc.connectionState === "disconnected") {
            this._stopLocal("connection-lost");
          }
        }, DISCONNECT_GRACE_MS);
      }
    };

    try {
      await pc.setRemoteDescription({ type: "offer", sdp: msg.sdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitForIceGathering(pc, ICE_GATHERING_TIMEOUT_MS);
      if (this._pc !== pc) return;
      this.sendSocketNotification("CAST_SIGNAL", {
        type: "answer",
        sdp: pc.localDescription.sdp
      });
      this._armConnectTimer(pc);
    } catch (err) {
      Log.error(`[MMM-CastReceiver] WebRTC negotiation error: ${err && err.message ? err.message : err}`);
      this._stopLocal("negotiation-failed");
    }
  },

  _armConnectTimer(pc) {
    this._clearConnectTimer();
    this._connectTimer = setTimeout(() => {
      if (this._pc === pc && !this._castConnected) {
        this._stopLocal("connection-timeout");
      }
    }, CONNECT_TIMEOUT_MS);
  },

  _clearConnectTimer() {
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
  },

  _clearDisconnectTimer() {
    if (this._disconnectTimer) {
      clearTimeout(this._disconnectTimer);
      this._disconnectTimer = null;
    }
  },

  _closePeer() {
    this._clearConnectTimer();
    this._clearDisconnectTimer();
    this._castConnected = false;
    const pc = this._pc;
    this._pc = null;
    if (pc) {
      try {
        pc.ontrack = null;
        pc.onconnectionstatechange = null;
        pc.close();
      } catch {
        /* ignore */
      }
    }
  },

  _handleRemoteStop(reason) {
    Log.log(`[MMM-CastReceiver] Cast stopped (${reason || "unknown"})`);
    this._closePeer();
    this._exitCastMode();
  },

  /** Stop because of a local problem and tell node_helper so the sender is released. */
  _stopLocal(reason) {
    this._closePeer();
    this._exitCastMode();
    this.sendSocketNotification("CAST_SIGNAL", { type: "stop", reason });
  }
});
