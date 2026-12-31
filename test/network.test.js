"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeIp,
  ipv4ToInt,
  ipMatchesCidr,
  isIpAllowed,
  isVirtualInterfaceName,
  getLocalIPv4Addresses
} = require("../lib/network");

test("normalizeIp handles IPv4-mapped IPv6, loopback and zone ids", () => {
  assert.equal(normalizeIp("::ffff:192.168.1.60"), "192.168.1.60");
  assert.equal(normalizeIp("::1"), "127.0.0.1");
  assert.equal(normalizeIp("fe80::1%wlan0"), "fe80::1");
  assert.equal(normalizeIp("192.168.1.107"), "192.168.1.107");
  assert.equal(normalizeIp(undefined), "");
  assert.equal(normalizeIp(" 10.0.0.5 "), "10.0.0.5");
});

test("ipv4ToInt converts valid addresses and rejects invalid ones", () => {
  assert.equal(ipv4ToInt("0.0.0.0"), 0);
  assert.equal(ipv4ToInt("255.255.255.255"), 0xffffffff);
  assert.equal(ipv4ToInt("192.168.1.107"), 0xc0a8016b);
  assert.equal(ipv4ToInt("256.1.1.1"), null);
  assert.equal(ipv4ToInt("1.2.3"), null);
  assert.equal(ipv4ToInt("1.2.3.4.5"), null);
  assert.equal(ipv4ToInt("a.b.c.d"), null);
  assert.equal(ipv4ToInt("::1"), null);
});

test("ipMatchesCidr matches hosts inside a subnet", () => {
  assert.equal(ipMatchesCidr("192.168.1.107", "192.168.1.0/24"), true);
  assert.equal(ipMatchesCidr("::ffff:192.168.1.107", "192.168.1.0/24"), true);
  assert.equal(ipMatchesCidr("192.168.2.1", "192.168.1.0/24"), false);
  assert.equal(ipMatchesCidr("10.1.2.3", "10.0.0.0/8"), true);
  assert.equal(ipMatchesCidr("172.20.5.5", "172.16.0.0/12"), true);
  assert.equal(ipMatchesCidr("172.32.0.1", "172.16.0.0/12"), false);
  assert.equal(ipMatchesCidr("192.168.1.5", "192.168.1.5"), true);
  assert.equal(ipMatchesCidr("192.168.1.6", "192.168.1.5"), false);
  assert.equal(ipMatchesCidr("192.168.1.6", "192.168.1.5/32"), false);
});

test("ipMatchesCidr handles /0 and invalid entries", () => {
  assert.equal(ipMatchesCidr("8.8.8.8", "0.0.0.0/0"), true);
  assert.equal(ipMatchesCidr("192.168.1.1", "192.168.1.0/33"), false);
  assert.equal(ipMatchesCidr("192.168.1.1", "not-an-ip"), false);
  assert.equal(ipMatchesCidr("192.168.1.1", ""), false);
  assert.equal(ipMatchesCidr("192.168.1.1", null), false);
  assert.equal(ipMatchesCidr("fe80::1", "192.168.0.0/16"), false);
});

test("isIpAllowed requires a non-empty list and any match", () => {
  assert.equal(isIpAllowed("192.168.1.107", []), false);
  assert.equal(isIpAllowed("192.168.1.107", null), false);
  assert.equal(isIpAllowed("192.168.1.107", ["10.0.0.0/8"]), false);
  assert.equal(isIpAllowed("192.168.1.107", ["10.0.0.0/8", "192.168.1.0/24"]), true);
});

test("isVirtualInterfaceName identifies container and hypervisor interfaces", () => {
  for (const virtual of [
    "docker0",
    "br-1234abcd",
    "veth9a8b7c",
    "cni0",
    "flannel.1",
    "podman0",
    "virbr0",
    "vboxnet0",
    "vmnet8",
    "vEthernet (WSL)"
  ]) {
    assert.equal(isVirtualInterfaceName(virtual), true, `expected virtual: ${virtual}`);
  }
  for (const real of ["eth0", "wlan0", "en0", "Wi-Fi", "Ethernet", "tailscale0", "utun3"]) {
    assert.equal(isVirtualInterfaceName(real), false, `expected non-virtual: ${real}`);
  }
});

test("getLocalIPv4Addresses excludes virtual, internal, and link-local addresses", () => {
  const mock = {
    lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
    docker0: [{ address: "172.17.0.1", family: "IPv4", internal: false }],
    "br-deadbeef": [{ address: "172.18.0.1", family: "IPv4", internal: false }],
    veth1234: [{ address: "172.19.0.2", family: "IPv4", internal: false }],
    "vEthernet (WSL)": [{ address: "172.25.16.1", family: "IPv4", internal: false }],
    wlan0: [
      { address: "192.168.1.50", family: "IPv4", internal: false },
      { address: "fe80::1", family: "IPv6", internal: false }
    ],
    eth0: [
      { address: "169.254.10.20", family: "IPv4", internal: false },
      { address: "192.168.1.51", family: 4, internal: false }
    ],
    tailscale0: [{ address: "100.64.0.5", family: "IPv4", internal: false }]
  };
  assert.deepEqual(getLocalIPv4Addresses(mock), [
    "192.168.1.50",
    "192.168.1.51",
    "100.64.0.5"
  ]);
});
