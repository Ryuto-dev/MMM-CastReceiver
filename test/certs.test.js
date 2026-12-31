"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { X509Certificate, createPrivateKey } = require("node:crypto");
const {
  validateCertificatePair,
  loadOrCreateCertificate,
  generateSelfSignedCertificate,
  CERT_FILE,
  KEY_FILE
} = require("../lib/certs");

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mmm-cast-certs-"));
}

test("generated certificate includes localhost and loopback SANs, backdated notBefore, and matches its key", async () => {
  const before = Date.now();
  const pems = await generateSelfSignedCertificate({ log: () => {} });
  const cert = new X509Certificate(pems.cert);
  assert.match(cert.subjectAltName, /DNS:localhost/);
  assert.doesNotMatch(cert.subjectAltName, /\.local\.local\b/i);
  assert.match(cert.subjectAltName, /IP Address:127\.0\.0\.1/);
  assert.equal(cert.checkPrivateKey(createPrivateKey(pems.key)), true);
  assert.ok(new Date(cert.validFrom).getTime() <= before - 12 * 60 * 60 * 1000);
  assert.ok(new Date(cert.validTo) > new Date(cert.validFrom));
  const check = validateCertificatePair(pems.cert, pems.key, before);
  assert.equal(check.ok, true);
  assert.equal(check.expiringSoon, false);
});

test("validateCertificatePair catches corrupt, mismatched, expired, and not-yet-valid certs", async () => {
  const a = await generateSelfSignedCertificate({ log: () => {} });
  const b = await generateSelfSignedCertificate({ log: () => {} });
  assert.deepEqual(validateCertificatePair("not-a-cert", "not-a-key"), {
    ok: false,
    reason: "invalid-pem"
  });
  assert.deepEqual(validateCertificatePair(a.cert, b.key), {
    ok: false,
    reason: "key-mismatch"
  });
  const cert = new X509Certificate(a.cert);
  const past = new Date(cert.validFrom).getTime() - 1000;
  assert.equal(validateCertificatePair(a.cert, a.key, past).reason, "not-yet-valid");
  const future = new Date(cert.validTo).getTime() + 1000;
  assert.equal(validateCertificatePair(a.cert, a.key, future).reason, "expired");
  const soon = new Date(cert.validTo).getTime() - 5 * 24 * 60 * 60 * 1000;
  assert.equal(validateCertificatePair(a.cert, a.key, soon).expiringSoon, true);
});

test("loadOrCreateCertificate regenerates corrupted or mismatched runtime files", async () => {
  const dir = makeTempDir();
  try {
    const runtimeDir = path.join(dir, "runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(path.join(runtimeDir, CERT_FILE), "corrupt");
    fs.writeFileSync(path.join(runtimeDir, KEY_FILE), "corrupt");

    const logs = [];
    const regen = await loadOrCreateCertificate({
      runtimeDir,
      logger: { log: (msg) => logs.push(msg) }
    });
    assert.equal(regen.generated, true);
    assert.equal(validateCertificatePair(regen.cert, regen.key).ok, true);
    assert.ok(logs.some((l) => l.includes("invalid-pem")));

    // Write a mismatched key and verify regeneration.
    const other = await generateSelfSignedCertificate({ log: () => {} });
    fs.writeFileSync(path.join(runtimeDir, KEY_FILE), other.key);
    const logs2 = [];
    const regen2 = await loadOrCreateCertificate({
      runtimeDir,
      logger: { log: (msg) => logs2.push(msg) }
    });
    assert.equal(regen2.generated, true);
    assert.equal(validateCertificatePair(regen2.cert, regen2.key).ok, true);
    assert.ok(logs2.some((l) => l.includes("key-mismatch")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("loadOrCreateCertificate generates files once and reuses them", async () => {
  const dir = makeTempDir();
  const logs = [];
  try {
    const first = await loadOrCreateCertificate({
      runtimeDir: path.join(dir, "nested", "runtime"),
      logger: { log: (msg) => logs.push(msg) }
    });
    assert.equal(first.generated, true);
    const certPath = path.join(dir, "nested", "runtime", CERT_FILE);
    const keyPath = path.join(dir, "nested", "runtime", KEY_FILE);
    assert.equal(first.certPath, certPath);
    assert.equal(fs.readFileSync(certPath, "utf8"), first.cert);
    assert.equal(fs.readFileSync(keyPath, "utf8"), first.key);
    assert.equal(logs.length, 1);

    const second = await loadOrCreateCertificate({
      runtimeDir: path.join(dir, "nested", "runtime"),
      logger: { log: () => assert.fail("should not regenerate") }
    });
    assert.equal(second.generated, false);
    assert.equal(second.cert, first.cert);
    assert.equal(second.key, first.key);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("custom TLS files are loaded and must be supplied as a pair", async () => {
  const dir = makeTempDir();
  try {
    const generated = await loadOrCreateCertificate({
      runtimeDir: path.join(dir, "runtime"),
      logger: { log: () => {} }
    });
    const certPath = path.join(dir, "custom-cert.pem");
    const keyPath = path.join(dir, "custom-key.pem");
    fs.writeFileSync(certPath, generated.cert);
    fs.writeFileSync(keyPath, generated.key);

    const custom = await loadOrCreateCertificate({ tlsCert: certPath, tlsKey: keyPath });
    assert.equal(custom.generated, false);
    assert.equal(custom.cert, generated.cert);
    assert.equal(custom.key, generated.key);

    await assert.rejects(
      () => loadOrCreateCertificate({ tlsCert: certPath }),
      /must both be specified/
    );
    await assert.rejects(
      () => loadOrCreateCertificate({ tlsCert: certPath, tlsKey: path.join(dir, "missing.pem") }),
      /Custom TLS files not found/
    );

    const other = await generateSelfSignedCertificate({ log: () => {} });
    const badKeyPath = path.join(dir, "other-key.pem");
    fs.writeFileSync(badKeyPath, other.key);
    await assert.rejects(
      () => loadOrCreateCertificate({ tlsCert: certPath, tlsKey: badKeyPath }),
      /key-mismatch/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
