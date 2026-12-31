"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { X509Certificate, createPrivateKey } = require("node:crypto");
const {
  loadOrCreateCertificate,
  generateSelfSignedCertificate,
  CERT_FILE,
  KEY_FILE
} = require("../lib/certs");

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mmm-cast-certs-"));
}

test("generated certificate includes localhost and loopback SANs and matches its key", async () => {
  const pems = await generateSelfSignedCertificate({ log: () => {} });
  const cert = new X509Certificate(pems.cert);
  assert.match(cert.subjectAltName, /DNS:localhost/);
  assert.doesNotMatch(cert.subjectAltName, /\.local\.local\b/i);
  assert.match(cert.subjectAltName, /IP Address:127\.0\.0\.1/);
  assert.equal(cert.checkPrivateKey(createPrivateKey(pems.key)), true);
  assert.ok(new Date(cert.validTo) > new Date(cert.validFrom));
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
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
