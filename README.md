# MMM-CastReceiver

**English** | [日本語](README.ja.md)

[![CI](https://github.com/Ryuto-dev/MMM-CastReceiver/actions/workflows/ci.yml/badge.svg)](https://github.com/Ryuto-dev/MMM-CastReceiver/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-339933.svg)](https://nodejs.org/)

A [MagicMirror²](https://magicmirror.builders/) module that receives the screen of a PC, Mac or iPhone over **WebRTC** and shows it fullscreen. While a cast is being received, the module hides the other MagicMirror modules and silences other audio, so only the shared screen is shown. When the sender stops, the original screen comes back automatically.

- **Self-contained** — the HTTPS/WSS signaling server, the sender web page and automatic self-signed certificate generation all live inside `modules/MMM-CastReceiver/`.
- **No extra apps** — receiving happens inside MagicMirror (Electron/Chromium). No external processes such as `ffmpeg` or `uxplay` are used.
- **Only two direct dependencies**: `ws` and `selfsigned` (both pure JavaScript, no native addons or apt packages; transitive dependencies are pure-JS PKI packages from `selfsigned`).
- **MIT licensed**.

## Screenshots

| Sender web page | MagicMirror² fullscreen receiver |
| --- | --- |
| ![Sender web page](docs/sender-page.png) | ![MagicMirror fullscreen receiver](docs/receiver-fullscreen.png) |

## Supported environments

| Sender | Support | Notes |
| --- | --- | --- |
| Windows PC | ◎ | Chrome / Edge (`getDisplayMedia`) |
| Mac | ◎ | Chrome / Edge / Safari (Safari 13+ supports `getDisplayMedia`). "Screen Recording" permission is required on first use |
| iPhone / iPad | ○ | Uses the **Safari screen sharing API on iOS / iPadOS 27 or later** (testing on a real device is recommended) |
| iPhone (iOS 26 and earlier) | ✕ | Not possible over WebRTC. AirPlay requires the external `uxplay`, which is not included in this module |

- The sender page is served over HTTPS (`getDisplayMedia` requires a secure context). On each device, accept the self-signed certificate warning once.
- The receiver (MagicMirror) uses Electron's built-in Chromium, so no additional browser or codecs are needed.

## Installation

```bash
cd ~/MagicMirror/modules
git clone https://github.com/Ryuto-dev/MMM-CastReceiver.git
cd MMM-CastReceiver
npm install --omit=dev
```

Add the module to the `modules: []` array in `config/config.js`.

```js
{
  module: "MMM-CastReceiver",
  position: "top_left", // The overlay is rendered directly under <body>, so the position has no effect
  config: {
    port: 8090,
    receiverName: "HomeMonitor"
  }
},
```

Restart MagicMirror. `node_helper` starts the HTTPS server and prints the sender page URLs in the log.

```
[MMM-CastReceiver] Sender page ready: https://192.168.1.107:8090/  https://localhost:8090/
```

## Usage

1. On the device you want to share (PC / Mac / iPhone), open `https://<MagicMirror IP>:8090/` in a browser
2. The first time only, accept the self-signed certificate warning ("Advanced → Proceed to …" or similar)
3. (If `pin` is set) Enter the PIN
4. Press "**Share screen**" and pick the screen, window or tab to share
5. To finish, press "**Stop sharing**" (or use the browser's own "Stop sharing" bar, or close the tab / put the device to sleep)

While casting, MagicMirror does the following:

- Shows the video fullscreen (keeps aspect ratio with `object-fit: contain`, black background, cursor hidden)
- Hides other MagicMirror modules via `MM.getModules()` (`hide()`/`show()` with `lockString`) and hides regions (`.region`) as a fallback, reducing Pi CPU usage while casting
- Pauses and mutes other `<audio>` / `<video>` elements in the page, intercepts `play`/`volumechange` attempts and `speechSynthesis.speak()` calls, and watches for lazily added media with a `MutationObserver` (when `muteOthers: true`)
- Restores modules and media when the cast ends (connected media that was playing is resumed)

### Inter-module notifications (optional)

The module sends MagicMirror notifications when a cast starts and stops, so other modules can react.

- Start: `SCREENCAST_STARTED`
- Stop: `SCREENCAST_STOPPED`

## Configuration

| Key | Default | Description |
| --- | --- | --- |
| `port` | `8090` | Port of the HTTPS / WSS server |
| `bind` | `"0.0.0.0"` | Address to listen on. To restrict to one NIC, set e.g. `"192.168.1.107"` |
| `allowedSubnets` | `["192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12", "127.0.0.0/8"]` | Array of **IPv4** CIDRs allowed to connect. **An empty array denies everything.** Applied to both HTTP (sender page) and WebSocket (`::1` and `::ffff:x.x.x.x` are normalized; native IPv6 is not matched) |
| `allowedHosts` | `[]` | Extra host names accepted in the `Host` header, as `host` (matches this server's port) or `host:port` (matches that exact port, e.g. behind a reverse proxy). The server's own names are always accepted: `localhost`, `127.0.0.1`, `[::1]`, its non-virtual LAN IPv4 addresses, the bound address and the machine hostname / `<hostname>.local` |
| `pin` | `""` | Digits-only **string** PIN (`"0-9"`, e.g. `"0482"` — numeric literals are rejected so leading zeros are preserved). Empty = not required. After 5 consecutive failed attempts from one IP, PIN entry is locked for 30 s, doubling on further failures (up to 5 min); a correct PIN resets the counter |
| `audio` | `false` | `true` plays audio from the sender. Audio is only sent if "Share audio too" is checked on the sender page |
| `rotation` | `0` | Optional base video rotation in degrees (`0`, `90`, `180`, or `270`). Adds to any manual rotation sent from the sender page |
| `muteOthers` | `true` | Pause and mute other media in the page while casting |
| `receiverName` | `"MagicMirror"` | Receiver name shown on the sender page |
| `runtimeDir` | `"runtime"` | Where the generated certificate is stored (relative to the module) |
| `tlsCert` / `tlsKey` | `""` | Paths to your own certificate and key (set both). If not set, a self-signed certificate is generated automatically |

> `muteOthers` only covers audio **inside the MagicMirror page**. It does not mute the OS audio output. For processes outside the page (for example MPD playing directly), use `SCREENCAST_STARTED` / `SCREENCAST_STOPPED` in those modules to stop them.

## About the certificate

- On first start, `runtime/cert.pem` and `runtime/key.pem` (private key mode 0600) are generated automatically. They are valid for 10 years (with `notBefore` backdated by 24 h to tolerate clock skew) and include `localhost`, the hostname, `<hostname>.local` and the machine's non-virtual LAN IPv4 addresses in their SANs.
- Existing runtime certificates are validated on startup and automatically regenerated if corrupted, mismatched, expired, or expiring within 30 days.
- To avoid the warning on each device, supply a certificate made with `mkcert` etc. via `tlsCert` / `tlsKey`, or add `runtime/cert.pem` to the device's trusted root store.
- If the IP address changes, the certificate SANs no longer match; regenerate the certificate or set `tlsCert` / `tlsKey` if you want to keep the warning away.
- `runtime/` is in `.gitignore`. Never commit certificates to the repository.

## Security

- The listener defaults to all interfaces, but `allowedSubnets` restricts the source **IPv4** addresses for both HTTP and WebSocket (native IPv6 is not matched; `::1` and `::ffff:x.x.x.x` are normalized to IPv4). By default only private IPs and loopback are allowed.
- Responses include `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Permissions-Policy: display-capture=(self)`.
- Every HTTP request and WebSocket handshake must carry a `Host` header that is one of the server's own names (`localhost`, `127.0.0.1`, `[::1]`, its LAN IPv4 addresses, hostname / `.local`, or an entry in `allowedHosts`) with the server's port. Anything else is rejected with `403` (DNS rebinding protection).
- WebSocket handshakes that send an `Origin` header are accepted only when it is exactly `https://<host>` of the validated `Host` (cross-site WebSocket hijacking protection). Handshakes without an `Origin` header — non-browser clients such as CLI tools — are accepted.
- Signaling uses WSS (TLS), and video/audio are encrypted with WebRTC DTLS-SRTP. No STUN/TURN is used; P2P connections use LAN host candidates only.
- The PIN is digits only (`0-9`) and compared via hash comparison (`timingSafeEqual`) rather than plain comparison. Failed PIN attempts are counted per client IP: 5 consecutive failures lock PIN entry for 30 s, and each further failure doubles the lockout (30 s → 60 s → … up to 5 min). While locked, even the correct PIN is refused and the remaining time is returned. A successful PIN resets the counter. Lockout state is kept in memory only and is cleared when the server restarts.
- The PIN is optional, but if you enable it, use at least 6 digits: the lockout slows guessing down, it does not make a short PIN strong.
- Only one sender can cast at a time. Connections from another device while casting are rejected with `busy`, and the next device can connect automatically once the cast is free.
- Do not expose the port to the internet. When using Tailscale, add `100.64.0.0/10` to `allowedSubnets`.

## How it works

```
Sender browser (https://<pi>:8090/)
  │  WSS /ws (hello, auth, offer, stop)
  ▼
node_helper.js ── lib/cast-server.js (HTTPS + WebSocket, static file serving)
  │  socketNotification (CAST_SIGNAL: offer / answer / stop)
  ▼
MMM-CastReceiver.js (MagicMirror frontend)
  │  Creates the answer with RTCPeerConnection, sets <video> srcObject
  ▼
Fullscreen overlay <div id="mmm-cast-overlay"> + <video id="mmm-cast-video">
```

### File layout

```
MMM-CastReceiver/
├─ MMM-CastReceiver.js     Frontend (overlay, WebRTC receiver, mute control)
├─ MMM-CastReceiver.css    Fullscreen overlay styles
├─ node_helper.js          Starts the HTTPS server, certificate generation, signaling relay
├─ lib/
│  ├─ cast-server.js       HTTPS + WebSocket signaling server
│  ├─ certs.js             Self-signed certificate generation / loading
│  └─ network.js           IPv4 / CIDR checks
├─ public/
│  ├─ index.html           Sender page
│  ├─ sender.js            getDisplayMedia → WebRTC sender
│  └─ sender.css
├─ test/                   Unit tests with node:test
├─ example/config.snippet.js
├─ runtime/                Created at runtime (certificates etc., gitignored)
├─ package.json
├─ LICENSE
├─ README.md               This file (English)
└─ README.ja.md            Japanese README
```

### State transitions (server side)

`idle` → `pin` (when a PIN is set) → `waiting` → `negotiating` (offer received) → `streaming` → `waiting`

- Sender tab closed or network lost → the receiver stops with `sender-disconnected`
- Receiver (MagicMirror) reloaded → the offer is re-sent while negotiating; while streaming, the sender is asked to stop
- A second device connects to the same receiver → `busy` while casting; while waiting, the old waiting connection is replaced

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The sender page does not open | Are you using `https://`? Does the MagicMirror log show `Sender page ready`? Is port 8090 used by another process? Is the device inside `allowedSubnets`? |
| The "Share screen" button cannot be pressed | Is the HTTPS page open after accepting the self-signed warning? Does the browser support `getDisplayMedia`? |
| The button cannot be pressed on iPhone | Is it open in Safari on iOS 27 or later? Not in a home-screen app, but in Safari? |
| Casting works but MagicMirror stays black | Are the device and the Pi on the same LAN? (Watch out for AP isolation, guest Wi-Fi, VLAN separation.) Check the Mac firewall and Chrome mDNS resolution. Does the MagicMirror log show `WebRTC negotiation error`? |
| Video appears but no audio / the other way round | Both the `audio` setting and the "Share audio too" checkbox on the sender page are required |
| No audio | Electron's autoplay policy may have fallen back to muted. Look for `video.play() failed` in the MagicMirror log |
| Video is sideways after rotating a phone | The receiver strips `urn:3gpp:video-orientation` so senders rotate frames upright before encoding, and keeps capture constraints orientation-neutral. If your phone OS/browser still sends a sideways buffer, tap "**Rotate 90°**" on the sender page while casting (or set `rotation: 90` / `270` in `config`) |
| Mac asks for Screen Recording permission | Enable the browser in use under System Settings → Privacy & Security → Screen Recording |
| Do not want the certificate warning every time | Supply a certificate made with `mkcert` etc. via `tlsCert` / `tlsKey` and add the CA to the device's trusted store |

## Limitations and roadmap

- AirPlay (the standard iPhone screen mirroring) is not supported. For iPhones on iOS 26 or earlier, or if you want AirPlay, the separate `uxplay` process is required. The module is structured so optional integration can be added later without affecting the core, but v0.1 does not include it.
- `audio: true` capture support differs by browser / OS (Chrome/Edge support tab audio and system audio sharing; Safari has limits).
- Only one sender can cast at a time. Multiple simultaneous shares are not possible.
- Access control (`allowedSubnets`) is **IPv4 only**. `::1` and IPv4-mapped `::ffff:x.x.x.x` are normalized to IPv4, while native IPv6 addresses are rejected unless explicitly handled by a reverse proxy.
- If the MagicMirror frontend is open in several browsers at once, each client receives the `offer` and answers may conflict (normally a single MagicMirror display is assumed).
- Resolution and frame rate depend on the sender browser's screen sharing (the sender page requests up to 1920×1080, 30 fps, and a 4 Mbps bitrate cap).

## Development

```bash
npm install
npm run check
npm test
```

`npm run check` syntax-checks all JS files, and `npm test` (`node --test`) runs the network, certificate and signaling server tests.

## Contributing, security and changelog

- Contributing guide: [CONTRIBUTING.md](CONTRIBUTING.md)
- Security policy: [SECURITY.md](SECURITY.md)
- Changelog: [CHANGELOG.md](CHANGELOG.md)

## License

[MIT](LICENSE) © 2026 Ryuto-dev
