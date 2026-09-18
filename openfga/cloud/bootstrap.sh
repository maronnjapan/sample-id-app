#!/usr/bin/env bash
# EC2 インスタンス上で実行されるセットアップスクリプト (Terraform の user_data から呼ばれる)
#   1. Docker と jq をインストールする
#   2. 事前共有キー認証を有効にする設定 (.env) を書く
#   3. openfga/local/setup.sh を実行する (起動 + サンプルストアの取り込み)
#
# 実行ログ: /var/log/cloud-init-output.log
set -euxo pipefail

APP_DIR=/opt/sample-id-app/openfga

# Docker (compose プラグイン込み) と、setup.sh が使う jq をインストール
curl -fsSL https://get.docker.com | sh
apt-get install -y jq

# 事前共有キーは Terraform から環境変数 OPENFGA_PRESHARED_KEY で渡される
cat > "$APP_DIR/local/.env" <<ENV
OPENFGA_AUTHN_METHOD=preshared
OPENFGA_PRESHARED_KEY=${OPENFGA_PRESHARED_KEY}
OPENFGA_PLAYGROUND_ENABLED=false
ENV

bash "$APP_DIR/local/setup.sh"
