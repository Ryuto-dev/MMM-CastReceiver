// MMM-CastReceiver configuration snippet
// Copy the exported `{ ... }` object into the `modules: [ ... ]` array of
// MagicMirror²'s `config/config.js`.

module.exports = {
  module: "MMM-CastReceiver",
  position: "top_left", // The overlay is rendered directly under <body>, so position has no effect
  config: {
    port: 8090,
    bind: "0.0.0.0",
    // Allowed IPv4 CIDRs only (empty array denies everything).
    // For Tailscale, add "100.64.0.0/10". Native IPv6 is not matched.
    allowedSubnets: ["192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12", "127.0.0.0/8"],
    // Extra Host header values (usually empty; needed only behind a reverse proxy)
    allowedHosts: [],
    // Optional digits-only string PIN (e.g. "0482"). Must be a string, not a number.
    pin: "",
    // Optional base video rotation in degrees (0, 90, 180, or 270)
    rotation: 0,
    // Play sender audio when the user checks "Share audio too" on the sender page
    audio: false,
    // Pause and mute other media elements and block speechSynthesis while casting
    muteOthers: true,
    receiverName: "HomeMonitor",
    runtimeDir: "runtime",
    tlsCert: "",
    tlsKey: ""
  }
};
