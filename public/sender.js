(() => {
  "use strict";

  const ICE_TIMEOUT_MS = 2500;
  const RECONNECT_DELAY_MS = 3000;
  const BUSY_RETRY_DELAY_MS = 5000;

  const LANG = (navigator.language || "ja").toLowerCase().startsWith("ja") ? "ja" : "en";

  const STRINGS = {
    ja: {
      pageTitle: "MagicMirror Cast",
      titleSuffix: " に画面を送る",
      receiverPrefix: "送信先: ",
      statusConnecting: "接続中…",
      statusPin: "PINを入力してください",
      statusReady: "待機中 — 「画面を共有」を押してください",
      statusReceiverConnecting: "MagicMirror に映像を送っています…",
      statusLive: "表示中 — 終了するときは「共有を停止」を押してください",
      statusReconnecting: "再接続しています…",
      statusOffline: "サーバーから切断されました",
      statusBusy: "別の端末が画面を共有中です（空いたら自動で接続します）",
      share: "画面を共有",
      stop: "共有を停止",
      pinLabel: "PIN",
      pinOk: "OK",
      audioLabel: "音声も送る",
      hint:
        "「画面を共有」を押すと、共有する画面・ウィンドウ・タブを選ぶ画面が出ます。終了するときは「共有を停止」を押してください。",
      hintMobile: "画面共有には HTTPS と対応ブラウザ（iOS 27 以降の Safari など）が必要です。",
      footer: "WebRTC · LAN内通信 · HTTPS/WSS",
      errUnsupported:
        "このブラウザは画面共有に対応していません。HTTPSで開き、Chrome / Edge / Safari の最新版を使ってください。",
      errInsecure: "HTTPSで開いていないため画面共有を使えません。https:// で始まるURLを開いてください。",
      errCancelled: "画面共有がキャンセルされました。",
      errShare: "画面共有を開始できませんでした:",
      pinWrong: "PINが違います。",
      pinWrongLeft: "PINが違います（残り {n} 回）。",
      pinLocked: "PINの連続失敗が多すぎます。{s} 秒後にお試しください。",
      pinDigitsOnly: "PINは数字のみで入力してください。",
      errBusy: "別の端末がすでに画面を共有しています。終了すると自動で接続します。",
      errReplaced: "別の接続に切り替わりました。",
      errForbidden: "この端末からは接続できません（許可されたネットワーク外です）。",
      errWsError: "サーバーに接続できませんでした。",
      errWsClosed: "サーバーとの接続が切れました。",
      errConnectionFailed: "MagicMirror との映像接続に失敗しました。",
      errReceiverTimeout: "MagicMirror との接続がタイムアウトしました。",
      errReceiverNegotiation: "MagicMirror 側で接続処理に失敗しました。",
      errReceiverReconnected: "MagicMirror が再読み込みされたため共有を終了しました。",
      errNegotiation: "接続処理でエラーが発生しました:",
      errUnknown: "エラーが発生しました。"
    },
    en: {
      pageTitle: "MagicMirror Cast",
      titleSuffix: " — share your screen",
      receiverPrefix: "Receiver: ",
      statusConnecting: "Connecting…",
      statusPin: "Enter the PIN",
      statusReady: "Ready — press “Share screen”",
      statusReceiverConnecting: "Sending video to MagicMirror…",
      statusLive: "Casting — press “Stop sharing” to finish",
      statusReconnecting: "Reconnecting…",
      statusOffline: "Disconnected from the server",
      statusBusy: "Another device is casting (will connect when it finishes)",
      share: "Share screen",
      stop: "Stop sharing",
      pinLabel: "PIN",
      pinOk: "OK",
      audioLabel: "Share audio too",
      hint:
        "When you press “Share screen”, the browser asks which screen, window or tab to share. Press “Stop sharing” when you are done.",
      hintMobile: "Screen sharing requires HTTPS and a supported browser (e.g. Safari on iOS 27+).",
      footer: "WebRTC · LAN only · HTTPS/WSS",
      errUnsupported:
        "This browser does not support screen sharing. Open this page over HTTPS with a recent Chrome, Edge or Safari.",
      errInsecure: "Screen sharing requires HTTPS. Please open the https:// URL.",
      errCancelled: "Screen sharing was cancelled.",
      errShare: "Could not start screen sharing:",
      pinWrong: "Incorrect PIN.",
      pinWrongLeft: "Incorrect PIN ({n} attempts left).",
      pinLocked: "Too many incorrect PIN attempts. Try again in {s} s.",
      pinDigitsOnly: "Enter digits (0-9) only.",
      errBusy: "Another device is already casting. This page will connect automatically when it finishes.",
      errReplaced: "Replaced by another connection.",
      errForbidden: "This device is not allowed to connect (outside the allowed network).",
      errWsError: "Could not connect to the server.",
      errWsClosed: "The connection to the server was closed.",
      errConnectionFailed: "Failed to establish the video connection to MagicMirror.",
      errReceiverTimeout: "Connection to MagicMirror timed out.",
      errReceiverNegotiation: "MagicMirror failed to negotiate the connection.",
      errReceiverReconnected: "Sharing stopped because MagicMirror reloaded.",
      errNegotiation: "Connection error:",
      errUnknown: "An error occurred."
    }
  };

  const t = STRINGS[LANG];

  const els = {
    title: document.getElementById("title"),
    receiver: document.getElementById("receiver"),
    statusBox: document.getElementById("statusBox"),
    statusText: document.getElementById("statusText"),
    pinRow: document.getElementById("pinRow"),
    pinLabel: document.getElementById("pinLabel"),
    pinInput: document.getElementById("pinInput"),
    pinBtn: document.getElementById("pinBtn"),
    audioRow: document.getElementById("audioRow"),
    audioCheck: document.getElementById("audioCheck"),
    audioLabel: document.getElementById("audioLabel"),
    shareBtn: document.getElementById("shareBtn"),
    shareLabel: document.getElementById("shareLabel"),
    stopBtn: document.getElementById("stopBtn"),
    hint: document.getElementById("hint"),
    error: document.getElementById("error"),
    footerNote: document.getElementById("footerNote")
  };

  // Static labels
  document.documentElement.lang = LANG;
  document.title = t.pageTitle;
  els.title.textContent = "MagicMirror" + t.titleSuffix;
  els.pinLabel.textContent = t.pinLabel;
  els.pinBtn.textContent = t.pinOk;
  els.audioLabel.textContent = t.audioLabel;
  els.shareLabel.textContent = t.share;
  els.stopBtn.textContent = t.stop;
  els.hint.textContent = /iPhone|iPad|iPod/i.test(navigator.userAgent) ? `${t.hint} ${t.hintMobile}` : t.hint;
  els.footerNote.textContent = t.footer;

  /** @type {WebSocket|null} */
  let ws = null;
  /** @type {RTCPeerConnection|null} */
  let pc = null;
  /** @type {MediaStream|null} */
  let stream = null;

  let ready = false;
  let pinRequired = false;
  let serverAudio = false;
  let receiverName = "MagicMirror";
  let fatalClose = false;
  let retryQuietly = false;
  let reconnectTimer = null;
  let pageUnloading = false;

  function wsIsOpen() {
    return Boolean(ws && ws.readyState === WebSocket.OPEN);
  }

  function sendJson(obj) {
    if (!wsIsOpen()) return false;
    try {
      ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  function setStatus(state, text) {
    if (!els.statusBox) return;
    els.statusBox.dataset.state = state;
    els.statusText.textContent = text;
  }

  function setError(message) {
    if (!els.error) return;
    els.error.textContent = message;
    els.error.hidden = false;
  }

  function clearError() {
    if (!els.error) return;
    els.error.textContent = "";
    els.error.hidden = true;
  }

  function updateButtons() {
    const connected = wsIsOpen();
    const sharing = Boolean(stream || pc);

    els.shareBtn.disabled = !(ready && connected && !sharing);
    els.shareBtn.hidden = sharing;
    els.stopBtn.hidden = !sharing;

    els.pinRow.hidden = !(pinRequired && !ready);
    els.audioRow.hidden = !(serverAudio && ready && !sharing);
  }

  // ── WebSocket connection ───────────────────────────────────

  function scheduleReconnect(delay) {
    if (reconnectTimer || pageUnloading) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!pageUnloading) connect();
    }, delay);
  }

  function connect() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    fatalClose = false;
    if (!retryQuietly) setStatus("connecting", t.statusConnecting);

    let socket;
    try {
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(`${proto}//${location.host}/ws`);
    } catch {
      setError(t.errWsError);
      scheduleReconnect(RECONNECT_DELAY_MS);
      return;
    }
    ws = socket;

    socket.addEventListener("open", () => {
      if (ws !== socket) return;
      clearError();
    });

    socket.addEventListener("message", (event) => {
      if (ws !== socket) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg && typeof msg === "object") handleServerMessage(msg);
    });

    socket.addEventListener("close", () => {
      if (ws !== socket) return;
      ws = null;
      ready = false;
      pinRequired = false;
      stopLocal(false);
      updateButtons();

      if (fatalClose) return;
      if (!retryQuietly) setStatus("offline", t.statusOffline);
      scheduleReconnect(retryQuietly ? BUSY_RETRY_DELAY_MS : RECONNECT_DELAY_MS);
    });

    socket.addEventListener("error", () => {
      // The close event that follows handles UI/reconnect.
    });
  }

  function handleServerMessage(msg) {
    switch (msg.type) {
      case "hello": {
        pinRequired = Boolean(msg.pinRequired);
        serverAudio = Boolean(msg.audioEnabled);
        if (typeof msg.receiverName === "string" && msg.receiverName.trim()) {
          receiverName = msg.receiverName.trim();
          els.title.textContent = receiverName + t.titleSuffix;
          els.receiver.textContent = t.receiverPrefix + receiverName;
        }
        els.pinRow.hidden = !pinRequired;
        els.audioRow.hidden = !serverAudio;
        if (pinRequired) {
          setStatus("connecting", t.statusPin);
          setTimeout(() => els.pinInput.focus(), 50);
        }
        updateButtons();
        break;
      }

      case "ready": {
        ready = true;
        pinRequired = false;
        retryQuietly = false;
        els.pinRow.hidden = true;
        els.pinInput.value = "";
        clearError();
        setStatus("ready", t.statusReady);
        updateButtons();
        break;
      }

      case "auth-failed": {
        if (msg.locked) {
          const seconds =
            typeof msg.retryAfterSeconds === "number"
              ? msg.retryAfterSeconds
              : Math.ceil((Number(msg.retryAfterMs) || 0) / 1000);
          setError(t.pinLocked.replace("{s}", String(seconds)));
        } else if (typeof msg.attemptsLeft === "number" && msg.attemptsLeft > 0) {
          setError(t.pinWrongLeft.replace("{n}", String(msg.attemptsLeft)));
        } else {
          setError(t.pinWrong);
        }
        els.pinInput.focus();
        els.pinInput.select();
        break;
      }

      case "answer": {
        applyAnswer(msg).catch(() => {});
        break;
      }

      case "stop": {
        if (pc || stream) {
          stopLocal(false);
          if (ready) setStatus("ready", t.statusReady);
          updateButtons();
        }
        const reason = typeof msg.reason === "string" ? msg.reason : "";
        if (reason === "connection-timeout") {
          setError(t.errReceiverTimeout);
        } else if (reason === "connection-failed" || reason === "connection-lost") {
          setError(t.errConnectionFailed);
        } else if (reason === "negotiation-failed") {
          setError(t.errReceiverNegotiation);
        } else if (reason === "receiver-reconnected") {
          setError(t.errReceiverReconnected);
        }
        break;
      }

      case "error": {
        handleServerError(msg);
        break;
      }

      default:
        break;
    }
  }

  function handleServerError(msg) {
    const code = typeof msg.code === "string" ? msg.code : "";
    switch (code) {
      case "busy":
        retryQuietly = true;
        setStatus("busy", t.statusBusy);
        setError(t.errBusy);
        break;
      case "replaced":
        // Do not reconnect: this tab was superseded by a newer connection.
        fatalClose = true;
        retryQuietly = false;
        setStatus("offline", t.errReplaced);
        setError(t.errReplaced);
        break;
      case "forbidden":
        fatalClose = true;
        setStatus("offline", t.errForbidden);
        setError(t.errForbidden);
        break;
      default:
        setError(msg.message || code || t.errUnknown);
        break;
    }
  }

  // ── PIN ────────────────────────────────────────────────────

  function submitPin() {
    if (!pinRequired || !wsIsOpen()) return;
    const value = els.pinInput.value;
    if (!/^\d+$/.test(value)) {
      setError(t.pinDigitsOnly);
      els.pinInput.focus();
      return;
    }
    clearError();
    sendJson({ type: "auth", pin: value });
  }

  els.pinInput.addEventListener("input", () => {
    const cleaned = els.pinInput.value.replace(/\D+/g, "");
    if (els.pinInput.value !== cleaned) els.pinInput.value = cleaned;
  });
  els.pinBtn.addEventListener("click", submitPin);
  els.pinInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submitPin();
    }
  });

  // ── WebRTC (sender) ────────────────────────────────────────

  function waitForIceGathering(conn, timeoutMs) {
    if (conn.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        conn.removeEventListener("icegatheringstatechange", onChange);
        resolve();
      };
      const onChange = () => {
        if (conn.iceGatheringState === "complete") finish();
      };
      const timer = setTimeout(finish, timeoutMs);
      conn.addEventListener("icegatheringstatechange", onChange);
    });
  }

  async function applyAnswer(msg) {
    if (!pc || pc.signalingState !== "have-local-offer") return;
    if (typeof msg.sdp !== "string" || !msg.sdp.startsWith("v=0")) return;
    try {
      await pc.setRemoteDescription({ type: "answer", sdp: msg.sdp });
    } catch (err) {
      setError(`${t.errNegotiation} ${(err && err.message) || err}`);
      stopLocal(true);
      if (ready) setStatus("ready", t.statusReady);
    }
  }

  function stopLocal(notifyServer) {
    const conn = pc;
    pc = null;
    if (conn) {
      conn.onconnectionstatechange = null;
      try {
        conn.close();
      } catch {
        /* ignore */
      }
    }

    const captured = stream;
    stream = null;
    if (captured) {
      for (const track of captured.getTracks()) {
        track.onended = null;
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
    }

    if (notifyServer && (conn || captured)) sendJson({ type: "stop" });
    updateButtons();
  }

  async function startPeer(captured) {
    if (!wsIsOpen()) throw new Error(t.errWsClosed);

    const conn = new RTCPeerConnection({ iceServers: [] });
    pc = conn;

    for (const track of captured.getTracks()) conn.addTrack(track, captured);

    conn.onconnectionstatechange = () => {
      if (pc !== conn) return;
      const state = conn.connectionState;
      if (state === "connected") {
        clearError();
        setStatus("live", t.statusLive);
        sendJson({ type: "streaming" });
      } else if (state === "failed") {
        setError(t.errConnectionFailed);
        stopLocal(true);
        if (ready) setStatus("ready", t.statusReady);
      } else if (state === "disconnected") {
        setStatus("reconnecting", t.statusReconnecting);
      }
    };

    const offer = await conn.createOffer();
    await conn.setLocalDescription(offer);
    await waitForIceGathering(conn, ICE_TIMEOUT_MS);
    if (pc !== conn) return;

    const local = conn.localDescription;
    if (!local || !local.sdp) throw new Error("Failed to create a local SDP offer.");

    sendJson({
      type: "offer",
      sdp: local.sdp,
      audio: captured.getAudioTracks().length > 0
    });
  }

  async function onShareClick() {
    if (!ready || stream || pc || !wsIsOpen()) return;
    clearError();

    if (!window.isSecureContext) {
      setError(t.errInsecure);
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== "function") {
      setError(t.errUnsupported);
      return;
    }

    const wantAudio = serverAudio && Boolean(els.audioCheck && els.audioCheck.checked);

    let captured;
    try {
      captured = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: wantAudio });
    } catch (err) {
      const name = err && err.name ? err.name : "";
      if (name === "NotAllowedError" || name === "AbortError") {
        setError(t.errCancelled);
      } else {
        setError(`${t.errShare} ${(err && (err.message || name)) || ""}`);
      }
      if (ready) setStatus("ready", t.statusReady);
      updateButtons();
      return;
    }

    const stopCaptured = () => {
      for (const track of captured.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
    };

    if (!wsIsOpen()) {
      stopCaptured();
      setError(t.errWsClosed);
      return;
    }
    if (captured.getVideoTracks().length === 0) {
      stopCaptured();
      setError(t.errUnsupported);
      if (ready) setStatus("ready", t.statusReady);
      updateButtons();
      return;
    }

    stream = captured;

    const videoTrack = captured.getVideoTracks()[0];
    if (videoTrack) {
      try {
        await videoTrack.applyConstraints({ frameRate: { ideal: 30, max: 30 } });
      } catch {
        /* optional: not supported on every browser */
      }
    }

    for (const track of captured.getVideoTracks()) {
      track.onended = () => {
        if (stream === captured) {
          stopLocal(true);
          if (ready) setStatus("ready", t.statusReady);
        }
      };
    }

    setStatus("connecting", t.statusReceiverConnecting);
    updateButtons();

    try {
      await startPeer(captured);
    } catch (err) {
      setError(`${t.errNegotiation} ${(err && err.message) || err}`);
      stopLocal(true);
      if (ready) setStatus("ready", t.statusReady);
    }
  }

  els.shareBtn.addEventListener("click", () => {
    onShareClick().catch((err) => {
      setError(`${t.errUnknown} ${(err && err.message) || ""}`);
      stopLocal(true);
      if (ready) setStatus("ready", t.statusReady);
    });
  });

  els.stopBtn.addEventListener("click", () => {
    stopLocal(true);
    if (ready) setStatus("ready", t.statusReady);
  });

  // ── Unload ─────────────────────────────────────────────────

  function shutdown() {
    pageUnloading = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pc || stream) {
      if (wsIsOpen()) sendJson({ type: "stop" });
      stopLocal(false);
    } else if (wsIsOpen()) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    ws = null;
  }

  window.addEventListener("pagehide", shutdown);
  window.addEventListener("beforeunload", shutdown);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      pageUnloading = false;
      if (!ws) connect();
    }
  });

  // ── Start ──────────────────────────────────────────────────

  updateButtons();
  connect();
})();
