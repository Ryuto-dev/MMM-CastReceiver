# Contributing to MMM-CastReceiver

ご関心・コントリビューションをありがとうございます！バグ報告、機能提案、ドキュメント改善、Pull Request を歓迎します。

## 開発環境のセットアップ

```bash
git clone https://github.com/Ryuto-dev/MMM-CastReceiver.git
cd MMM-CastReceiver
npm install
```

- 必要な Node.js バージョン: `>= 18`
- 外部システムパッケージは不要です（依存関係は `ws` と `selfsigned` のみ）。

## チェックとテスト

変更をコミットする前に、以下がすべて通ることを確認してください。

```bash
npm run check
npm test
```

## Pull Request のガイドライン

- 変更はできるだけ小さく、目的ごとに PR を分けてください。
- 既存のコードスタイル（CommonJS、2 スペースインデント、セミコロンあり）に合わせてください。
- 新機能やバグ修正には、可能な限り `test/` に単体テストを追加してください。
- 設定項目や挙動が変わる場合は `README.md` と `example/config.snippet.js` も更新してください。
- **秘密情報・実行時生成物を絶対にコミットしないでください**：
  - `runtime/`（自己署名証明書・秘密鍵）
  - `.env` / `.env.*`
  - 実環境の IP アドレスや PIN が入ったログ

## 問題の報告

バグ報告・機能提案は GitHub Issues のテンプレートをご利用ください。
セキュリティ上の脆弱性は公開 Issue ではなく [SECURITY.md](SECURITY.md) の手順でご報告ください。
