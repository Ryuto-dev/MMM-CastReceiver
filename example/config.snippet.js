// MMM-CastReceiver 設定例
// MagicMirror の config/config.js にある modules: [ ... ] の中へ、
// 下のオブジェクト（modules 配列の要素）を貼り付けてください。

const castReceiverModule = {
  module: "MMM-CastReceiver",
  position: "top_left", // 画面は body 直下のオーバーレイで描画するため、位置は表示に影響しません
  config: {
    port: 8090,
    bind: "0.0.0.0",
    // LAN 内のみ許可（空にすると全拒否）。Tailscale 経由で使う場合は "100.64.0.0/10" を追加
    allowedSubnets: ["192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12", "127.0.0.0/8"],
    // Host ヘッダーで追加許可するホスト名（通常は不要。リバースプロキシ経由など）
    allowedHosts: [],
    pin: "", // 例: "4821"（数字のみ）
    audio: false, // true で送信側の音声も再生（送信ページで「音声も送る」をチェックした場合）
    muteOthers: true,
    receiverName: "HomeMonitor",
    runtimeDir: "runtime",
    tlsCert: "",
    tlsKey: ""
  }
};

module.exports = castReceiverModule;
