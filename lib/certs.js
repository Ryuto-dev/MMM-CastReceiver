"use strict";

/**
 * TLS certificate handling.
 *
 * - If tlsCert / tlsKey are configured, use those files.
 * - Otherwise load runtime/cert.pem + runtime/key.pem.
 * - If they do not exist yet, generate a self-signed certificate (valid 10 years)
 *   that includes localhost, the hostname and the machine's LAN IPv4 addresses.
 */

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { X509Certificate, createPrivateKey } = require("node:crypto");
const selfsigned = require("selfsigned");
const { getLocalIPv4Addresses } = require("./network");

const CERT_FILE = "cert.pem";
const KEY_FILE = "key.pem";
const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Validate a PEM certificate and private key pair.
 *
 * @param {string|Buffer} certPem
 * @param {string|Buffer} keyPem
 * @param {number} [now=Date.now()]
 * @returns {{ok: boolean, reason?: "invalid-pem"|"key-mismatch"|"not-yet-valid"|"expired", expiringSoon?: boolean, validFrom?: Date, validTo?: Date}}
 */
function validateCertificatePair(certPem, keyPem, now = Date.now()) {
  let x509;
  let priv;
  try {
    x509 = new X509Certificate(certPem);
    priv = createPrivateKey(keyPem);
  } catch {
    return { ok: false, reason: "invalid-pem" };
  }

  let matches = false;
  try {
    matches = x509.checkPrivateKey(priv);
  } catch {
    matches = false;
  }
  if (!matches) {
    return { ok: false, reason: "key-mismatch" };
  }

  const validFrom = new Date(x509.validFrom);
  const validTo = new Date(x509.validTo);
  const validFromMs = validFrom.getTime();
  const validToMs = validTo.getTime();
  if (!Number.isFinite(validFromMs) || !Number.isFinite(validToMs)) {
    return { ok: false, reason: "invalid-pem" };
  }
  if (validFromMs > now) {
    return { ok: false, reason: "not-yet-valid", validFrom, validTo };
  }
  if (validToMs <= now) {
    return { ok: false, reason: "expired", validFrom, validTo };
  }
  return {
    ok: true,
    expiringSoon: validToMs <= now + RENEW_BEFORE_MS,
    validFrom,
    validTo
  };
}

function readIfExists(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

async function generateSelfSignedCertificate(logger = console) {
  const hostname = os.hostname() || "mmm-castreceiver";
  const ips = new Set(["127.0.0.1", ...getLocalIPv4Addresses()]);
  const dnsNames = new Set(["localhost", hostname]);
  if (!hostname.toLowerCase().endsWith(".local")) {
    dnsNames.add(`${hostname}.local`);
  }

  const altNames = [
    ...[...dnsNames].map((value) => ({ type: 2, value })), // DNS
    ...[...ips].map((ip) => ({ type: 7, ip })) // IPv4
  ];

  const notBeforeDate = new Date();
  // Backdate by 24 hours so small clock skew (e.g. Raspberry Pi before NTP sync)
  // does not mark a freshly generated certificate as not yet valid.
  notBeforeDate.setDate(notBeforeDate.getDate() - 1);
  const notAfterDate = new Date(notBeforeDate);
  notAfterDate.setDate(notAfterDate.getDate() + 1);
  notAfterDate.setFullYear(notAfterDate.getFullYear() + 10);

  const attrs = [{ name: "commonName", value: hostname }];
  const pems = await selfsigned.generate(attrs, {
    keyType: "rsa",
    keySize: 2048,
    algorithm: "sha256",
    notBeforeDate,
    notAfterDate,
    extensions: [
      { name: "basicConstraints", cA: false, critical: true },
      { name: "keyUsage", digitalSignature: true, keyEncipherment: true, critical: true },
      { name: "extKeyUsage", serverAuth: true },
      { name: "subjectAltName", altNames }
    ]
  });

  logger.log(
    `[MMM-CastReceiver] Generated self-signed certificate for ${[...dnsNames].join(", ")} / ${[...ips].join(", ")}`
  );
  return { cert: pems.cert, key: pems.private };
}

/**
 * Load the configured certificate or create the runtime self-signed one.
 *
 * @param {object} options
 * @param {string} [options.runtimeDir] Directory for generated cert/key (resolved by caller)
 * @param {string} [options.tlsCert] Optional path to a custom certificate file
 * @param {string} [options.tlsKey] Optional path to a custom private key file
 * @param {Console} [options.logger]
 * @returns {Promise<{cert: string, key: string, generated: boolean, certPath: string|null}>}
 */
async function loadOrCreateCertificate(options = {}) {
  const { runtimeDir, tlsCert, tlsKey, logger = console } = options;

  if (tlsCert || tlsKey) {
    if (!tlsCert || !tlsKey) {
      throw new Error("tlsCert and tlsKey must both be specified together.");
    }
    const cert = readIfExists(path.resolve(tlsCert));
    const key = readIfExists(path.resolve(tlsKey));
    if (!cert || !key) {
      throw new Error(`Custom TLS files not found: tlsCert=${tlsCert}, tlsKey=${tlsKey}`);
    }
    const check = validateCertificatePair(cert, key);
    if (!check.ok && (check.reason === "invalid-pem" || check.reason === "key-mismatch")) {
      throw new Error(`Custom TLS certificate/key pair is invalid (${check.reason}).`);
    }
    if (!check.ok && (check.reason === "expired" || check.reason === "not-yet-valid")) {
      logger.log(`[MMM-CastReceiver] Warning: custom TLS certificate is ${check.reason}`);
    }
    return { cert, key, generated: false, certPath: path.resolve(tlsCert) };
  }

  if (!runtimeDir) throw new Error("runtimeDir is required when tlsCert/tlsKey are not set.");
  const dir = path.resolve(runtimeDir);
  const certPath = path.join(dir, CERT_FILE);
  const keyPath = path.join(dir, KEY_FILE);

  const existingCert = readIfExists(certPath);
  const existingKey = readIfExists(keyPath);
  if (existingCert && existingKey) {
    const check = validateCertificatePair(existingCert, existingKey);
    if (check.ok && !check.expiringSoon) {
      return { cert: existingCert, key: existingKey, generated: false, certPath };
    }
    const reason = check.ok ? "expiring soon" : check.reason;
    logger.log(`[MMM-CastReceiver] Regenerating self-signed certificate (${reason})`);
  }

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { cert, key } = await generateSelfSignedCertificate(logger);
  fs.writeFileSync(keyPath, key, { encoding: "utf8", mode: 0o600 });
  fs.writeFileSync(certPath, cert, { encoding: "utf8", mode: 0o644 });
  return { cert, key, generated: true, certPath };
}

module.exports = {
  CERT_FILE,
  KEY_FILE,
  RENEW_BEFORE_MS,
  validateCertificatePair,
  loadOrCreateCertificate,
  generateSelfSignedCertificate
};
