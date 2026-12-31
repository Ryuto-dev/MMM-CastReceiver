# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-31

### Added

- Initial release of `MMM-CastReceiver` for MagicMirror².
- Bundled HTTPS + WebSocket signaling server with automatic self-signed TLS certificate generation (SANs, 24 h backdated `notBefore`, integrity/expiry checks with auto-regeneration) and custom `tlsCert` / `tlsKey` support.
- Responsive English/Japanese sender web page using `getDisplayMedia` and WebRTC with resolution/frame-rate/bitrate caps (up to 1080p, 30 fps, 4 Mbps).
- Fullscreen overlay in MagicMirror² that hides other modules via `MM.getModules()` (`hide()`/`show()` with `lockString`), pauses/mutes other page media (including re-play/unmute capture and `speechSynthesis.speak` blocking), and emits `SCREENCAST_STARTED` / `SCREENCAST_STOPPED`.
- Answer timeout handling, ICE restart / reconnect grace timers on both sender and receiver, picker double-click lock, and `pageshow` (`bfcache`) recovery.
- Unit and integration test suites using `node:test` covering network filtering, certificate validation, signaling server, `node_helper`, MagicMirror² frontend, and sender script.
- GitHub Actions CI workflow (Node 22 & 24), English-first documentation (`README.md`, `README.ja.md`, `CONTRIBUTING.md`, `SECURITY.md`), and issue/PR templates.
- Screenshots in `docs/`.

### Security

- Validate `Host` headers on HTTP requests and WebSocket handshakes against the server's own non-virtual addresses and `allowedHosts` (DNS rebinding protection).
- Reject WebSocket handshakes whose `Origin` header does not exactly match `https://<Host>` (cross-site WebSocket hijacking protection); Origin-less non-browser clients remain accepted.
- Add `Content-Security-Policy` and `X-Frame-Options: DENY` headers alongside `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy`.
- Enforce IPv4 CIDR allowlisting (`allowedSubnets`, fail-closed when empty) on both HTTP and WebSocket.
- Enforce digits-only **string** PINs (`"0-9"`, rejecting numeric literals so leading zeros are preserved), compare via SHA-256 + `crypto.timingSafeEqual`, and apply per-IP exponential lockout (5 failures → 30 s, doubling up to 5 min).
- Exclude virtual/container network adapters and link-local `169.254.x.x` addresses from generated certificate SANs and printed URLs.
- Remove the debug `window.__mmmCastReceiver` global and handle `CAST_INIT` errors safely without unhandled rejections.
