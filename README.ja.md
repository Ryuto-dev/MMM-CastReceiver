# MMM-CastReceiver

[English](README.md) | **日本語**

[![CI](https://github.com/Ryuto-dev/MMM-CastReceiver/actions/workflows/ci.yml/badge.svg)](https://github.com/Ryuto-dev/MMM-CastReceiver/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-339933.svg)](https://nodejs.org/)

[MagicMirror²](https://magicmirror.builders/) で、PC・Mac・iPhone の画面を **WebRTC** で受け取って全画面表示するためのモジュールです。
映像の受信を始めると MagicMirror の各モジュールを隠して他の音声を止め、映像だけを全画面で表示します。送信側が終了すると自動で元の画面に戻ります。

- **モジュール単体で完結**：HTTPS/WSS シグナリングサーバー、送信ページ、自己署名証明書の自動生成をすべて `modules/MMM-CastReceiver/` の中に持ちます。
- **追加アプリ不要**：受信は MagicMirror（Electron/Chromium）内で完結。`ffmpeg` や `uxplay` などの外部プロセスは使いません。
- **直接依存は `ws` と `selfsigned` の2つだけ**（いずれも純 JS、ネイティブ拡張や apt 追加なし。間接依存も `selfsigned` が利用する純 JS の PKI パッケージのみです）。
- **MIT ライセンス**。

## スクリーンショット

| 送信ページ | MagicMirror² 全画面受信 |
| --- | --- |
| ![送信ページ](docs/sender-page.png) | ![MagicMirror 全画面受信](docs/receiver-fullscreen.png) |

## 対応環境

| 送信元 | 対応 | 備考 |
| --- | --- | --- |
| Windows PC | ◎ | Chrome / Edge（`getDisplayMedia`） |
| Mac | ◎ | Chrome / Edge / Safari（Safari 13 以降が `getDisplayMedia` 対応）。初回に「画面収録」の許可が必要 |
| iPhone / iPad | ○ | **iOS / iPadOS 27 以降の Safari** の画面共有 API を使用（実機での動作確認を推奨） |
| iPhone（iOS 26 以前） | ✕ | WebRTC では不可。AirPlay は外部の `uxplay` が必要なため本モジュールには含めていません |

- 送信ページは HTTPS で配信されます（`getDisplayMedia` は secure context 必須のため）。各端末で初回だけ自己署名証明書の警告を許可してください。
- 受信側（MagicMirror）は Electron 内蔵の Chromium を使うため、追加のブラウザやコーデックは不要です。

## インストール

```bash
cd ~/MagicMirror/modules
git clone https://github.com/Ryuto-dev/MMM-CastReceiver.git
cd MMM-CastReceiver
npm install --omit=dev
```

`config/config.js` の `modules: []` に追加します。

```js
{
  module: "MMM-CastReceiver",
  position: "top_left", // オーバーレイは body 直下に描画されるため位置は影響しません
  config: {
    port: 8090,
    receiverName: "HomeMonitor"
  }
},
```

MagicMirror を再起動すると、`node_helper` が HTTPS サーバーを起動し、ログに送信ページの URL が表示されます。

```
[MMM-CastReceiver] Sender page ready: https://192.168.1.107:8090/  https://localhost:8090/
```

## 使い方

1. 送信したい端末（PC / Mac / iPhone）のブラウザで `https://<MagicMirrorのIP>:8090/` を開く
2. 初回のみ、自己署名証明書の警告を「詳細設定 → このサイトへ進む」等で許可する
3. （`pin` を設定した場合）PIN を入力する
4. 「**画面を共有**」を押し、共有する画面・ウィンドウ・タブを選ぶ
5. 終了するときは「**共有を停止**」を押す（ブラウザの「共有を停止」バーや、タブを閉じる・スリープでも終了します）

共有中は MagicMirror 側で次が行われます。

- 映像を画面全体に表示（アスペクト比を保って `object-fit: contain`、背景は黒、カーソル非表示）
- `MM.getModules()` の `hide()` / `show()`（`lockString` 付き）で他モジュールを非表示にし、フォールバックとして `.region` も隠すことで Pi の CPU 負荷を抑える
- ページ内の他の `<audio>` / `<video>` を一時停止・ミュートし、`play`/`volumechange` の再開や `speechSynthesis.speak()` の後続発話を阻止し、遅延追加された要素も `MutationObserver` で監視してミュート（`muteOthers: true` のとき）
- 終了時に元の状態へ復帰（DOM に残っていて再生中だったメディアは再開を試みます）

### モジュール間連携（任意）

共有の開始・終了時に MagicMirror の通知を送ります。他のモジュールはこれを受けて動作を切り替えられます。

- 開始時: `SCREENCAST_STARTED`
- 終了時: `SCREENCAST_STOPPED`

## 設定項目

| キー | 既定値 | 説明 |
| --- | --- | --- |
| `port` | `8090` | HTTPS / WSS サーバーのポート |
| `bind` | `"0.0.0.0"` | 待ち受けるアドレス。特定の NIC だけにしたい場合は `"192.168.1.107"` など |
| `allowedSubnets` | `["192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12", "127.0.0.0/8"]` | 接続を許可する **IPv4** CIDR の配列。**空にすると全拒否**。HTTP（送信ページ）と WebSocket の両方に適用（`::1` と `::ffff:x.x.x.x` は正規化、ネイティブ IPv6 は非対応） |
| `allowedHosts` | `[]` | `Host` ヘッダーで追加許可するホスト名。`host` はこのサーバーのポートに一致、`host:port` は指定ポートに完全一致（リバースプロキシ経由など）。サーバー自身の名前（`localhost`、`127.0.0.1`、`[::1]`、仮想 NIC を除く LAN IPv4 アドレス、bind アドレス、ホスト名 / `<ホスト名>.local`）は常に許可 |
| `pin` | `""` | 送信ページで要求する数字のみの **文字列** PIN（`"0-9"`、例 `"0482"`。先頭ゼロを保つため数値リテラルは拒否）。空なら不要。同じ IP から 5 回連続で失敗すると 30 秒ロックし、以降失敗が続くたびに 2 倍（最大 5 分）。成功でカウンタをリセット |
| `audio` | `false` | `true` で送信側の音声も再生。送信ページで「音声も送る」をチェックした場合のみ音声が届く |
| `rotation` | `0` | 受信映像の基本回転角（`0` / `90` / `180` / `270`）。送信ページの「画面を90°回転」ボタンと合算して適用 |
| `muteOthers` | `true` | 共有中にページ内の他のメディアを停止・ミュートする |
| `receiverName` | `"MagicMirror"` | 送信ページに表示する受信機名 |
| `runtimeDir` | `"runtime"` | 自動生成した証明書の保存先（モジュール相対） |
| `tlsCert` / `tlsKey` | `""` | 独自証明書を使う場合のパス（両方指定）。未指定なら自己署名を自動生成 |

>`muteOthers` は **MagicMirror のページ内**の音声が対象です。OS 全体の音声出力をミュートするわけではありません。別プロセスで音を出している場合（例：MPD を直接鳴らしている等）は、`SCREENCAST_STARTED` / `SCREENCAST_STOPPED` を利用して各モジュール側で止めてください。

## 証明書について

- 初回起動時に `runtime/cert.pem` と `runtime/key.pem`（秘密鍵は 0600）を自動生成します。有効期限は 10 年（時計ズレ対策として `notBefore` を 24 時間前倒し）で、`localhost`、ホスト名、`<ホスト名>.local`、および仮想 NIC を除く LAN IPv4 アドレスを SAN に含めます。
- 既存の証明書は起動時に健全性・有効期限を検証し、破損・鍵不一致・期限切れ・残り 30 日以内の場合は自動再生成します。
- 端末側で毎回の警告を避けたい場合は、`mkcert` などで作った証明書を `tlsCert` / `tlsKey` に指定するか、端末の信頼済みルートに `runtime/cert.pem` を追加してください。
- IP アドレスが変わると SAN と一致しなくなるため、警告を消したい場合は証明書を作り直すか `tlsCert` / `tlsKey` を指定してください。
- `runtime/` は `.gitignore` 済みです。証明書をリポジトリにコミットしないでください。

## セキュリティ

- 待ち受けは既定で全インターフェースですが、`allowedSubnets` による送信元 **IPv4** 制限を HTTP・WebSocket の両方で行います（ネイティブ IPv6 は非対応、`::1` と `::ffff:x.x.x.x` は IPv4 に正規化）。既定ではプライベート IP とループバックのみ許可します。
- レスポンスには `Content-Security-Policy`、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Permissions-Policy: display-capture=(self)` を付与します。
- HTTP リクエストと WebSocket ハンドシェイクの `Host` ヘッダーは、サーバー自身の名前（`localhost`、`127.0.0.1`、`[::1]`、LAN IPv4 アドレス、ホスト名 / `.local`、または `allowedHosts`）＋サーバーのポートに一致するもののみ許可し、それ以外は `403` で拒否します（DNS リバインディング対策）。
- WebSocket ハンドシェイクは `Origin` ヘッダーがある場合、検証済みの `Host` と完全一致する `https://<host>` のみ許可します（クロスサイト WebSocket ハイジャック対策）。`Origin` ヘッダーのないブラウザ以外のクライアント（CLI ツールなど）は許可します。
- シグナリングは WSS（TLS）、映像・音声は WebRTC の DTLS-SRTP で暗号化されます。STUN/TURN は使わず、LAN 内のホスト候補のみで P2P 接続します。
- PIN は数字のみ（`0-9`）で、平文比較ではなくハッシュ比較（`timingSafeEqual`）を行います。PIN の失敗はクライアント IP ごとに数え、5 回連続で失敗すると 30 秒ロックし、以降 1 回失敗するたびにロック時間が 2 倍（30 秒 → 60 秒 → … 最大 5 分）になります。ロック中は正しい PIN でも拒否し、残り秒数を返します。成功するとカウンタはリセットされます。ロック状態はメモリ上のみで、サーバーを再起動すると消えます。
- PIN は任意ですが、設定する場合は 6 桁以上を推奨します。ロックアウトは総当たりを遅くするだけで、短い PIN を安全にはしません。
- 同時に共有できる端末は 1 台です。共有中の別端末からの接続は `busy` として拒否し、空くと自動で接続できます。
- インターネットにポートを公開しないでください。Tailscale 経由で使う場合は `allowedSubnets` に `100.64.0.0/10` を追加してください。

## 仕組み

```
送信ブラウザ (https://<pi>:8090/)
  │  WSS /ws（hello, auth, offer, stop）
  ▼
node_helper.js ── lib/cast-server.js（HTTPS + WebSocket、静的ファイル配信）
  │  socketNotification（CAST_SIGNAL: offer / answer / stop）
  ▼
MMM-CastReceiver.js（MagicMirror フロントエンド）
  │  RTCPeerConnection で answer を作成、<video> に srcObject を設定
  ▼
全画面オーバーレイ <div id="mmm-cast-overlay"> + <video id="mmm-cast-video">
```

### ファイル構成

```
MMM-CastReceiver/
├─ MMM-CastReceiver.js     フロントエンド（オーバーレイ、WebRTC 受信、ミュート制御）
├─ MMM-CastReceiver.css    全画面表示用スタイル
├─ node_helper.js          HTTPS サーバー起動、証明書生成、シグナリング中継
├─ lib/
│  ├─ cast-server.js       HTTPS + WebSocket シグナリングサーバー
│  ├─ certs.js             自己署名証明書の生成・読み込み
│  └─ network.js           IPv4 / CIDR 判定
├─ public/
│  ├─ index.html           送信ページ
│  ├─ sender.js            getDisplayMedia → WebRTC 送信
│  └─ sender.css
├─ test/                   node:test による単体テスト
├─ example/config.snippet.js
├─ runtime/                実行時生成（証明書など、gitignore）
├─ package.json
├─ LICENSE
└─ README.md
```

### 状態遷移（サーバー側）

`idle` → `pin`（PIN あり）→ `waiting` → `negotiating`（offer 受信）→ `streaming` → `waiting`

- 送信タブが閉じられた・ネットワークが切れた → `sender-disconnected` で受信側を終了
- 受信側（MagicMirror）が再読み込みされた → 交渉中なら offer を再送、共有中なら送信側に停止を依頼
- 同じ受信機に2台目が接続 → 共有中なら `busy`、待機中なら古い待機接続を置き換え

## トラブルシューティング

| 症状 | 確認すること |
| --- | --- |
| 送信ページが開けない | `https://` でアクセスしているか。MagicMirror のログに `Sender page ready` が出ているか。ポート 8090 が他プロセスに使われていないか。端末が `allowedSubnets` に入っているか |
| 「画面を共有」ボタンが押せない | 自己署名警告を許可した後の HTTPS ページか。ブラウザが `getDisplayMedia` に対応しているか |
| iPhone でボタンが押せない | iOS 27 以降の Safari で開いているか。ホーム画面のアプリではなく Safari か |
| 共有したが MagicMirror が真っ黒のまま | 端末と Pi が同じ LAN にいるか（AP アイソレーション、ゲスト Wi-Fi、VLAN 分離に注意）。Mac のファイアウォールや Chrome の mDNS 解決を確認。MagicMirror のログに `WebRTC negotiation error` が出ていないか |
| 映像が出ないが音は出る／その逆 | `audio` 設定と送信ページの「音声も送る」チェックの両方が必要 |
| 音が鳴らない | Electron の自動再生制限でミュートにフォールバックした可能性があります。MagicMirror のログで `video.play() failed` を確認してください |
| スマホ回転後に映像が横向きになる | 受信側で `urn:3gpp:video-orientation` を SDP から除外して送信側に正立フレームを送らせるほか、キャプチャ制約も縦横中立にしています。端末 OS / ブラウザの都合で横向きになる場合は、共有中に送信ページの「**画面を90°回転**」を押してください（常時回転が必要なら設定の `rotation: 90` / `270` も利用できます） |
| Mac で画面収録の許可を求められる | システム設定 → プライバシーとセキュリティ → 画面収録 で使用中のブラウザを有効にする |
| 証明書警告を毎回出したくない | `mkcert` などで作った証明書を `tlsCert` / `tlsKey` に指定し、端末の信頼済みストアに CA を追加 |

## 制限事項・今後

- AirPlay（iPhone 標準の画面ミラーリング）は非対応です。iOS 26 以前の iPhone や、AirPlay をどうしても使いたい場合は別プロセスの `uxplay` が必要になります。本モジュールはコア機能に影響を与えずに後からオプション連携を追加できる構成にしていますが、v0.1 では含みません。
- `audio: true` の音声キャプチャはブラウザ・OS によって対応状況が異なります（Chrome/Edge はタブ音声やシステム音声の共有に対応、Safari は制限あり）。
- 受信は1台の送信元のみ。複数同時共有はできません。
- アクセス制限（`allowedSubnets`）は **IPv4 限定**です。`::1` および IPv4 射影アドレス `::ffff:x.x.x.x` は正規化されますが、ネイティブ IPv6 は許可されません。
- MagicMirror のフロントエンドを同時に複数ブラウザで開いている場合、各クライアントが `offer` を受信して応答が競合する可能性があります（通常は MagicMirror 本体画面 1 台での利用を想定しています）。
- 解像度・フレームレートは送信側ブラウザの画面共有に依存します（送信ページで上限 1920×1080・30fps・4Mbps を要求）。

## 開発

```bash
npm install
npm run check
npm test
```

`npm run check` で全 JS ファイルの構文チェック、`npm test`（`node --test`）でネットワーク判定・証明書生成・シグナリングサーバーのテストを実行します。

## コントリビューション・セキュリティ・変更履歴

- コントリビューションガイド: [CONTRIBUTING.md](CONTRIBUTING.md)
- セキュリティポリシー: [SECURITY.md](SECURITY.md)
- 変更履歴: [CHANGELOG.md](CHANGELOG.md)

## ライセンス

[MIT](LICENSE) © 2026 Ryuto-dev
