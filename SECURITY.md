# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` | Yes |

## Security Model

MMM-CastReceiver is designed for **trusted local networks (LAN) only**.

- Signaling uses HTTPS / WSS, and media streams are encrypted with WebRTC (DTLS-SRTP).
- `allowedSubnets` enforces an IPv4 CIDR allowlist on both HTTP requests and WebSocket handshakes (an empty array denies everything). Native IPv6 addresses are not matched by `allowedSubnets` (`::1` and IPv4-mapped `::ffff:x.x.x.x` are normalized to IPv4).
- Every HTTP request and WebSocket handshake must carry a `Host` header matching one of the server's own names (`localhost`, `127.0.0.1`, `[::1]`, its non-virtual LAN IPv4 addresses, the bound address, hostname / `.local`, or entries in `allowedHosts`) with the server's port. Other hosts are rejected with `403` (DNS rebinding protection).
- WebSocket handshakes that include an `Origin` header must match `https://<Host>` exactly (cross-site WebSocket hijacking protection). Non-browser clients without an `Origin` header are accepted.
- Optional PINs are digits-only strings (`"0-9"`) compared via SHA-256 hash + `crypto.timingSafeEqual`. Failed attempts are counted per client IP: 5 consecutive failures lock PIN entry for 30 s, doubling on each further failure up to 5 min. While locked, even the correct PIN is refused. A successful PIN resets the counter. Lockout state is stored in memory only and is cleared on restart.
- Responses include `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Permissions-Policy: display-capture=(self)`.
- **Do not expose this port to the internet.** For remote access, use a VPN such as Tailscale and add only the required subnet to `allowedSubnets`.

## Reporting a Vulnerability

If you discover a security vulnerability, **do not open a public issue or pull request**. Instead, report it privately via GitHub Security Advisories:

- https://github.com/Ryuto-dev/MMM-CastReceiver/security/advisories/new

Please include:

- A concise description of the issue and its potential impact
- Steps to reproduce (minimal setup if possible)
- Your environment (OS, Node.js version, MagicMirror² version, browser)

We will review your report and respond as promptly as possible.
