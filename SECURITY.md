# Security Policy

## サポート対象バージョン

| バージョン | サポート状況 |
| --- | --- |
| `0.1.x` | サポート中 |

## セキュリティモデルについて

MMM-CastReceiver は **信頼できる LAN 内での利用のみ** を想定しています。

- HTTPS / WSS および WebRTC（DTLS-SRTP）で通信を暗号化します。
- `allowedSubnets` による IPv4 CIDR 制限を HTTP と WebSocket の両方に適用します（空配列は全拒否）。
- PIN（任意・数字のみ）は SHA-256 ハッシュ同士を `crypto.timingSafeEqual` で比較しますが、利便性優先のため試行回数制限はありません。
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
