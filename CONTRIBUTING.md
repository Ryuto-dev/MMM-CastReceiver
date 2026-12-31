# Contributing to MMM-CastReceiver

Thank you for your interest in contributing! Bug reports, feature ideas, documentation improvements, and pull requests are all welcome.

## Development Setup

```bash
git clone https://github.com/Ryuto-dev/MMM-CastReceiver.git
cd MMM-CastReceiver
npm install
```

- Required Node.js version: `>= 22` (matches current MagicMirror² LTS recommendations)
- Direct runtime dependencies: `ws` and `selfsigned` (both pure JavaScript, no native build tools or system packages)

## Checks and Tests

Before committing changes, make sure both commands pass:

```bash
npm run check
npm test
```

## Pull Request Guidelines

- Keep changes focused and small; split unrelated work into separate PRs.
- Follow the existing code style (CommonJS, 2-space indentation, semicolons).
- Add or update unit tests under `test/` for new features and bug fixes.
- Update `README.md`, `README.ja.md`, and `example/config.snippet.js` when behavior or configuration options change.
- **Never commit runtime artifacts or secrets:**
  - `runtime/` (generated self-signed certificate and private key)
  - `.env` / `.env.*`
  - Logs containing personal IP addresses or PINs

## Reporting Issues

Use the GitHub Issue templates for bugs and feature requests.
For security vulnerabilities, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
