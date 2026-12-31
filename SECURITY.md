# Security Policy

## サポート対象バージョン

| バージョン | サポート状況 |
| --- | --- |
| `0.1.x` | サポート中 |

## セキュリティモデルについて

MMM-CastReceiver は **信頼できる LAN 内での利用のみ** を想定しています。

- HTTPS / WSS および WebRTC（DTLS-SRTP）で通信を暗号化します。
- `allowedSubnets` による IPv4 CIDR 制限を HTTP と WebSocket の両方に適用します（空配列は全拒否）。
- HTTP リクエストと WebSocket ハンドシェイクの `Host` ヘッダーを検証し、サーバー自身のアドレス（`localhost` / `127.0.0.1` / `[::1]` / LAN IPv4 アドレス / ホスト名・`.local` / `allowedHosts`）＋サーバーのポート以外は `403` で拒否します（DNS リバインディング対策）。
- WebSocket ハンドシェイクは `Origin` ヘッダーがある場合、`https://<Host>` と完全一致するもののみ許可します（クロスサイト WebSocket ハイジャック対策）。`Origin` なしの非ブラウザクライアントは許可します。
- PIN（任意・数字のみ）は SHA-256 ハッシュ同士を `crypto.timingSafeEqual` で比較します。失敗はクライアント IP ごとに数え、5 回連続で失敗すると 30 秒ロックし、以降は失敗ごとに 2 倍（最大 5 分）に延びます。ロック中は正しい PIN でも拒否し、成功でカウンタをリセットします（ロック状態はメモリ上のみで、再起動で消えます）。
- **インターネットへのポート公開はしないでください。** 外部から利用する場合は Tailscale 等の VPN 経由で利用し、`allowedSubnets` に必要な範囲のみを追加してください。

## 脆弱性の報告

セキュリティ上の脆弱性を発見した場合は、**公開 Issue や Pull Request は作成せず**、以下のいずれかの方法でご連絡ください。

- GitHub Security Advisories（推奨）:
  https://github.com/Ryuto-dev/MMM-CastReceiver/security/advisories/new

報告の際は、以下の情報を含めていただけると迅速な調査に役立ちます。

- 問題の概要と影響範囲
- 再現手順（可能であれば最小構成）
- 使用バージョンと環境（OS / Node.js / MagicMirror²）

内容を確認のうえ、できるだけ速やかに対応・回答します。
