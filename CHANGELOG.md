# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Enforce digits-only (`0-9`) PIN configuration and input validation, and remove the 5-attempt lockout so retries remain allowed.
- Align WebSocket `maxPayload` (256 KB) with `MAX_SDP_LENGTH` (200 KB).
- Forward valid receiver-side stop reasons (`connection-timeout`, `connection-failed`, `connection-lost`, `negotiation-failed`, `receiver-reconnected`) to the sender page and display localized messages.
- Attach `track.onended` only to video tracks on the sender side so stopping an audio track does not end video sharing.
- Validate `port` bounds (1–65535), preserve numeric `0` PIN values, and handle invalid `CastServer` config cleanly in `node_helper.js`.
- Improve WebRTC `ontrack` streamless fallback and mute handling when only video is sent.
- Guard `el.play()` with `el.isConnected` when restoring muted media elements.
- Add `pageshow` (`bfcache`) reconnection handling and timer cleanup in `public/sender.js`.
- Avoid duplicate `.local.local` entries in generated self-signed certificate SANs.
- Close keep-alive HTTP connections via `closeAllConnections()` during `CastServer.stop()`.
- Add GitHub OSS community files (CI workflow, issue/PR templates, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`) and `package.json` metadata (`engines`, `homepage`, `bugs`, `check` script).
- Fix typo `"HomeMoniter"` → `"HomeMonitor"` in docs and example config, and expand unit test coverage.

## [0.1.0] - 2026-12-31

### Added

- Initial release of `MMM-CastReceiver`.
- Bundled HTTPS + WebSocket signaling server with IPv4 CIDR allowlisting (`allowedSubnets`).
- Automatic self-signed TLS certificate generation with SANs and custom `tlsCert` / `tlsKey` support.
- Responsive Japanese/English sender web page using `getDisplayMedia` and WebRTC.
- Fullscreen overlay in MagicMirror² with automatic hiding of regions, muting/pausing other page media, and `SCREENCAST_STARTED` / `SCREENCAST_STOPPED` notifications.
- Unit tests using `node:test`.
