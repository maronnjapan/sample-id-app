#!/usr/bin/env bash
# EC2 インスタンス上で実行されるセットアップスクリプト (Terraform の user_data から呼ばれる)
#   1. Docker をインストールする
#   2. パブリック IP 向けの自己署名証明書を作る
#   3. keycloak/local の docker compose を HTTPS 設定付きで起動する
#
# 実行ログ: /var/log/cloud-init-output.log
set -euxo pipefail

APP_DIR=/opt/sample-id-app/keycloak

# Docker (compose プラグイン込み) をインストール
curl -fsSL https://get.docker.com | sh

# 自分のパブリック IP を取得 (IMDSv2)
TOKEN=$(curl -sX PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 60")
PUBLIC_IP=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/public-ipv4)

# 自己署名証明書 (検証用。ブラウザでは警告が出るので「詳細設定」から進む)
mkdir -p "$APP_DIR/cloud/certs"
openssl req -x509 -nodes -newkey rsa:2048 -days 365 \
  -subj "/CN=$PUBLIC_IP" -addext "subjectAltName=IP:$PUBLIC_IP" \
  -keyout "$APP_DIR/cloud/certs/server.key.pem" \
  -out "$APP_DIR/cloud/certs/server.crt.pem"
chmod 644 "$APP_DIR/cloud/certs/server.key.pem" # Keycloak コンテナ (非 root) から読めるようにする

# 管理者パスワードは Terraform から環境変数 KEYCLOAK_ADMIN_PASSWORD で渡される
echo "KEYCLOAK_ADMIN_PASSWORD=${KEYCLOAK_ADMIN_PASSWORD}" > "$APP_DIR/local/.env"

cd "$APP_DIR/local"
docker compose -f docker-compose.yml -f ../cloud/docker-compose.https.yml up -d
