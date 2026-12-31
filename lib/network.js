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

const VIRTUAL_IFACE_PREFIX =
  /^(docker\d*|br-[0-9a-f]+|veth\S*|cni\d*|flannel\S*|kube-\S*|podman\d*|virbr\d*|lxcbr\d*|vboxnet\d*|vmnet\d*)$/i;
const VIRTUAL_IFACE_SUBSTRING = /vethernet|wsl|hyper-v|virtualbox|vmware|loopback|teredo|isatap/i;

/**
 * Return true if a network interface name looks like a virtual, container, or
 * hypervisor adapter rather than a physical LAN / VPN interface.
 *
 * @param {string} name
 * @returns {boolean}
 */
function isVirtualInterfaceName(name) {
  if (typeof name !== "string") return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  return VIRTUAL_IFACE_PREFIX.test(trimmed) || VIRTUAL_IFACE_SUBSTRING.test(trimmed);
}

/**
 * Non-internal IPv4 addresses of this machine (for certificate SANs / URLs).
 * Virtual container/hypervisor interfaces and link-local 169.254.x.x addresses
 * are excluded.
 *
 * @param {ReturnType<typeof os.networkInterfaces>} [interfaces]
 * @returns {string[]}
 */
function getLocalIPv4Addresses(interfaces = os.networkInterfaces()) {
  const result = [];
  for (const [name, list] of Object.entries(interfaces || {})) {
    if (isVirtualInterfaceName(name)) continue;
    for (const info of list || []) {
      if (!info || info.internal) continue;
      if (info.family !== "IPv4" && info.family !== 4) continue;
      if (typeof info.address !== "string" || info.address.startsWith("169.254.")) continue;
      result.push(info.address);
    }
  }
  return [...new Set(result)];
}

module.exports = {
  normalizeIp,
  ipv4ToInt,
  ipMatchesCidr,
  isIpAllowed,
  isVirtualInterfaceName,
  getLocalIPv4Addresses
};
