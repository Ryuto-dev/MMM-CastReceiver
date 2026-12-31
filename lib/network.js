"use strict";

/**
 * Small IPv4 / CIDR helpers used for the LAN-only allow list.
 * Remote addresses from Node sockets may be IPv4-mapped IPv6 (::ffff:a.b.c.d)
 * or loopback (::1), so normalize those to plain IPv4 first.
 */

const os = require("node:os");

function normalizeIp(address) {
  if (typeof address !== "string") return "";
  let ip = address.trim();
  // Strip IPv6 zone index (fe80::1%eth0)
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);

  if (ip === "::1") return "127.0.0.1";
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) return mapped[1];
  return ip;
}

function ipv4ToInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

/**
 * Check whether an IP address matches a single CIDR entry.
 * Accepts "192.168.1.0/24", "192.168.1.5" (implicit /32), and "192.168.1.5/32".
 *
 * @param {string} address
 * @param {string} entry
 * @returns {boolean}
 */
function ipMatchesCidr(address, entry) {
  const ip = normalizeIp(address);
  const ipInt = ipv4ToInt(ip);
  if (ipInt === null) return false;
  if (typeof entry !== "string") return false;

  const [base, prefixRaw] = entry.trim().split("/");
  const baseInt = ipv4ToInt(base);
  if (baseInt === null) return false;

  let prefix = 32;
  if (prefixRaw !== undefined) {
    if (!/^\d{1,2}$/.test(prefixRaw)) return false;
    prefix = Number(prefixRaw);
    if (prefix < 0 || prefix > 32) return false;
  }
  if (prefix === 0) return true;

  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

/**
 * Check an IP against a list of CIDR entries.
 * An empty / missing list denies everything.
 *
 * @param {string} address
 * @param {string[]} cidrs
 * @returns {boolean}
 */
function isIpAllowed(address, cidrs) {
  if (!Array.isArray(cidrs) || cidrs.length === 0) return false;
  return cidrs.some((entry) => ipMatchesCidr(address, entry));
}

/**
 * Non-internal IPv4 addresses of this machine (for certificate SANs / URLs).
 *
 * @returns {string[]}
 */
function getLocalIPv4Addresses() {
  const result = [];
  const interfaces = os.networkInterfaces();
  for (const list of Object.values(interfaces)) {
    for (const info of list || []) {
      if (!info || info.internal) continue;
      if (info.family === "IPv4" || info.family === 4) result.push(info.address);
    }
  }
  return [...new Set(result)];
}

module.exports = {
  normalizeIp,
  ipv4ToInt,
  ipMatchesCidr,
  isIpAllowed,
  getLocalIPv4Addresses
};
