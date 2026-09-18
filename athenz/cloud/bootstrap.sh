#!/usr/bin/env bash
# EC2 インスタンス上で実行されるセットアップスクリプト (Terraform の user_data から呼ばれる)
#   1. Docker をインストールする
#   2. パブリック IP を .env に書く (証明書の SAN と、UI のログイン先 URL に使われる)
#   3. athenz/local/setup.sh を実行する
#
# 実行ログ: /var/log/cloud-init-output.log
set -euxo pipefail

APP_DIR=/opt/sample-id-app/athenz

# Docker (compose プラグイン込み) をインストール
curl -fsSL https://get.docker.com | sh

# 自分のパブリック IP を取得 (IMDSv2)
TOKEN=$(curl -sX PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 60")
PUBLIC_IP=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/public-ipv4)

echo "ATHENZ_PUBLIC_HOST=$PUBLIC_IP" > "$APP_DIR/local/.env"

bash "$APP_DIR/local/setup.sh"
