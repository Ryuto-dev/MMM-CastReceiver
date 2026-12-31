/* global Module, Log, MM */

/*
 * MMM-CastReceiver
 *
 * Receives WebRTC screen shares via the bundled signaling server (node_helper)
 * and shows them as a fullscreen overlay above MagicMirror². While casting,
 * other modules are hidden and other media in the page is paused/muted.
 */

const CONNECT_TIMEOUT_MS = 15000;
const ICE_GATHERING_TIMEOUT_MS = 2500;
const ICE_RESTART_DELAY_MS = 2500;
const DISCONNECT_GRACE_MS = 8000;
const ICE_RESTART_GRACE_MS = 8000;

const VALID_ROTATIONS = new Set([0, 90, 180, 270]);

function normalizeRotation(value) {
  const n = Number(value);
  return VALID_ROTATIONS.has(n) ? n : 0;
}

/**
 * Strip the urn:3gpp:video-orientation RTP header extension from a remote offer
 * SDP so mobile WebRTC senders rotate frames upright before encoding instead
 * of relying on Raspberry Pi / Electron to honor the CVO metadata header.
 */
function stripVideoOrientationExtmap(sdp) {
  if (typeof sdp !== "string") return sdp;
  const eol = sdp.includes("\r\n") ? "\r\n" : "\n";
  return sdp
    .split(/\r?\n/)
    .filter((line) => !/^a=extmap:\d+(?:\/[a-z]+)?\s+urn:3gpp:video-orientation(?:\s|$)/i.test(line))
    .join(eol);
}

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

    // Extra Host header values to accept (e.g. behind a reverse proxy).
    allowedHosts: [],

    // Optional digits-only string PIN required on the sender page (e.g. "0482"). Empty = no PIN.
    pin: "",

    // Optional base video rotation in degrees (0, 90, 180, or 270).
    rotation: 0,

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
    this._onMediaEvent = null;
    this._speechPatched = false;
    this._origSpeechSpeak = null;
    this._speechHadOwnSpeak = false;
    this._hiddenModules = null;
    this._connectTimer = null;
    this._disconnectTimer = null;
    this._iceRestartTimer = null;
    this._iceRestartAttempted = false;
    this._offerSeq = 0;
    this._castConnected = false;
    this._senderRotation = 0;
    this._lastStatus = null;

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
      this._handleOffer(payload);
    } else if (payload.type === "rotate") {
      this._senderRotation = normalizeRotation(payload.angle);
      this._applyRotation();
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
    text.textContent = "Connecting…";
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
    this._applyRotation();
  },

  _applyRotation() {
    if (!this._video) return;
    const total = (normalizeRotation(this.config.rotation) + this._senderRotation) % 360;
    this._video.classList.remove("rot-90", "rot-180", "rot-270");
    if (total === 90 || total === 180 || total === 270) {
      this._video.classList.add(`rot-${total}`);
    }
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
      this._hideOtherModules();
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
    this._senderRotation = 0;
    this._applyRotation();
    this._restoreOtherMedia();
    this._showOtherModules();
    document.body.classList.remove("mmm-cast-active");
    if (this._inCastMode) {
      this._inCastMode = false;
      this.sendNotification("SCREENCAST_STOPPED");
    }
  },

  _hideOtherModules() {
    if (typeof MM === "undefined" || typeof MM.getModules !== "function") return;
    if (!this._hiddenModules) this._hiddenModules = [];
    const lockString = this.identifier || "MMM-CastReceiver";
    try {
      const modules = MM.getModules();
      for (const mod of modules) {
        if (!mod || mod === this) continue;
        if (this.identifier && mod.identifier === this.identifier) continue;
        if (typeof mod.hide !== "function") continue;
        try {
          mod.hide(0, () => {}, { lockString });
          this._hiddenModules.push(mod);
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  },

  _showOtherModules() {
    if (!this._hiddenModules) return;
    const lockString = this.identifier || "MMM-CastReceiver";
    for (const mod of this._hiddenModules) {
      try {
        if (typeof mod.show === "function") {
          mod.show(0, () => {}, { lockString });
        }
      } catch {
        /* ignore */
      }
    }
    this._hiddenModules = null;
  },

  _silenceMediaElement(el) {
    if (!el || el === this._video) return;
    if (!this._savedMedia) {
      this._savedMedia = [];
      this._mutedElements = new WeakSet();
    }
    if (!this._mutedElements.has(el)) {
      this._mutedElements.add(el);
      this._savedMedia.push({ el, muted: el.muted, paused: el.paused });
    }
    try {
      if (!el.paused) el.pause();
      el.muted = true;
    } catch {
      /* ignore */
    }
  },

  _muteOtherMedia() {
    if (!this._savedMedia) {
      this._savedMedia = [];
      this._mutedElements = new WeakSet();
    }

    document.querySelectorAll("audio, video").forEach((el) => this._silenceMediaElement(el));

    // Re-silence media elements that modules try to play or unmute during a cast.
    if (!this._onMediaEvent) {
      this._onMediaEvent = (event) => {
        if (!this._inCastMode) return;
        const target = event && event.target;
        if (!target || target === this._video) return;
        if (target.matches && target.matches("audio, video")) {
          if (!target.paused || !target.muted) {
            this._silenceMediaElement(target);
          }
        }
      };
      document.addEventListener("play", this._onMediaEvent, true);
      document.addEventListener("volumechange", this._onMediaEvent, true);
    }

    // Cancel ongoing speech and block new speechSynthesis.speak() calls while casting.
    try {
      if (window.speechSynthesis) {
        if (typeof window.speechSynthesis.cancel === "function") {
          window.speechSynthesis.cancel();
        }
        if (!this._speechPatched && typeof window.speechSynthesis.speak === "function") {
          this._speechHadOwnSpeak = Object.prototype.hasOwnProperty.call(window.speechSynthesis, "speak");
          this._origSpeechSpeak = window.speechSynthesis.speak;
          window.speechSynthesis.speak = () => {};
          this._speechPatched = true;
        }
      }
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
            if (node.matches && node.matches("audio, video")) this._silenceMediaElement(node);
            if (node.querySelectorAll) {
              node.querySelectorAll("audio, video").forEach((el) => this._silenceMediaElement(el));
            }
          }
        }
      });
      this._mediaObserver.observe(document.body, { childList: true, subtree: true });
    }
  },

  _restoreOtherMedia() {
    if (this._onMediaEvent) {
      document.removeEventListener("play", this._onMediaEvent, true);
      document.removeEventListener("volumechange", this._onMediaEvent, true);
      this._onMediaEvent = null;
    }
    if (this._speechPatched) {
      try {
        if (window.speechSynthesis) {
          if (this._speechHadOwnSpeak) {
            window.speechSynthesis.speak = this._origSpeechSpeak;
          } else {
            delete window.speechSynthesis.speak;
          }
        }
      } catch {
        /* ignore */
      }
      this._speechPatched = false;
      this._origSpeechSpeak = null;
      this._speechHadOwnSpeak = false;
    }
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
    this._offerSeq += 1;
    const seq = this._offerSeq;
    const isIceRestart = Boolean(msg && msg.iceRestart);
    const shouldUnmute = Boolean(this.config.audio && msg && msg.audio);
    const sanitizedSdp = stripVideoOrientationExtmap(msg.sdp);

    this._enterCastMode();

    // Try in-place ICE restart on the existing peer when stable.
    if (isIceRestart && this._pc && this._pc.signalingState === "stable") {
      const existingPc = this._pc;
      this._shouldUnmute = shouldUnmute;
      try {
        await existingPc.setRemoteDescription({ type: "offer", sdp: sanitizedSdp });
        if (this._offerSeq !== seq || this._pc !== existingPc) return;
        const answer = await existingPc.createAnswer();
        if (this._offerSeq !== seq || this._pc !== existingPc) return;
        await existingPc.setLocalDescription(answer);
        if (this._offerSeq !== seq || this._pc !== existingPc) return;
        await waitForIceGathering(existingPc, ICE_GATHERING_TIMEOUT_MS);
        if (this._offerSeq !== seq || this._pc !== existingPc) return;
        this.sendSocketNotification("CAST_SIGNAL", {
          type: "answer",
          sdp: existingPc.localDescription.sdp
        });
        this._armConnectTimer(existingPc);
        return;
      } catch (err) {
        if (this._offerSeq !== seq || this._pc !== existingPc) return;
        Log.warn(
          `[MMM-CastReceiver] In-place ICE restart failed, recreating peer: ${err && err.message ? err.message : err}`
        );
      }
    }

    // Tear down any previous peer, but keep cast mode active.
    this._closePeer();
    if (this._overlay) this._overlay.classList.remove("playing");
    if (this._video) this._video.srcObject = null;
    this._castConnected = false;
    this._iceRestartAttempted = isIceRestart;
    this._shouldUnmute = shouldUnmute;
    if (!isIceRestart) {
      this._senderRotation = 0;
    }
    this._applyRotation();

    const pc = new RTCPeerConnection({ iceServers: [] });
    const fallbackStream = new MediaStream();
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
        this._video.muted = !this._shouldUnmute;
        const p = this._video.play();
        if (p && typeof p.catch === "function") {
          p.catch((err) => {
            if (this._pc !== pc) return;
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
        this._iceRestartAttempted = false;
        this._clearConnectTimer();
        this._clearDisconnectTimer();
        this._clearIceRestartTimer();
      } else if (state === "failed") {
        this._clearIceRestartTimer();
        this._clearDisconnectTimer();
        if (!this._iceRestartAttempted) {
          this._iceRestartAttempted = true;
          this.sendSocketNotification("CAST_SIGNAL", { type: "ice-restart" });
          this._disconnectTimer = setTimeout(() => {
            if (this._pc === pc && pc.connectionState !== "connected") {
              this._stopLocal("connection-failed");
            }
          }, ICE_RESTART_GRACE_MS);
        } else {
          this._stopLocal("connection-failed");
        }
      } else if (state === "disconnected") {
        this._clearDisconnectTimer();
        this._clearIceRestartTimer();
        this._iceRestartTimer = setTimeout(() => {
          if (this._pc === pc && pc.connectionState === "disconnected" && !this._iceRestartAttempted) {
            this._iceRestartAttempted = true;
            this.sendSocketNotification("CAST_SIGNAL", { type: "ice-restart" });
          }
        }, ICE_RESTART_DELAY_MS);
        this._disconnectTimer = setTimeout(() => {
          if (this._pc === pc && pc.connectionState !== "connected") {
            this._stopLocal("connection-lost");
          }
        }, DISCONNECT_GRACE_MS);
      }
    };

    try {
      await pc.setRemoteDescription({ type: "offer", sdp: sanitizedSdp });
      if (this._offerSeq !== seq || this._pc !== pc) return;
      const answer = await pc.createAnswer();
      if (this._offerSeq !== seq || this._pc !== pc) return;
      await pc.setLocalDescription(answer);
      if (this._offerSeq !== seq || this._pc !== pc) return;
      await waitForIceGathering(pc, ICE_GATHERING_TIMEOUT_MS);
      if (this._offerSeq !== seq || this._pc !== pc) return;
      this.sendSocketNotification("CAST_SIGNAL", {
        type: "answer",
        sdp: pc.localDescription.sdp
      });
      this._armConnectTimer(pc);
    } catch (err) {
      if (this._offerSeq !== seq || this._pc !== pc) return;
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

  _clearIceRestartTimer() {
    if (this._iceRestartTimer) {
      clearTimeout(this._iceRestartTimer);
      this._iceRestartTimer = null;
    }
  },

  _closePeer() {
    this._clearConnectTimer();
    this._clearDisconnectTimer();
    this._clearIceRestartTimer();
    this._castConnected = false;
    this._iceRestartAttempted = false;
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
