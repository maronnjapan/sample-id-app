#!/usr/bin/env bash
# Athenz (ZMS / ZTS / UI) をローカルで起動する
#   1. 証明書・鍵・キーストアを作る (generated/ がなければ)
#   2. ZMS を起動する
#   3. ZMS に ZTS と UI のサービスを登録する
#   4. ZTS と UI を起動する
set -euo pipefail
cd "$(dirname "$0")"

# 指定 URL が応答するまで最大 5 分待つ
wait_for_url() {
  local url=$1
  for _ in $(seq 1 100); do
    if curl -kfsS -o /dev/null "$url"; then
      return 0
    fi
    sleep 3
  done
  echo "タイムアウト: $url が応答しません。docker compose logs を確認してください。" >&2
  return 1
}

# 1. 証明書など。作られるファイルの所有者が自分になるように、自分の UID でコンテナを実行する
if [ ! -f generated/athenz.conf ]; then
  echo "証明書と鍵を作成しています..."
  docker compose run --rm --user "$(id -u):$(id -g)" cli bash scripts/generate-certs.sh
fi

# 2. ZMS
docker compose up -d athenz-zms-server
echo "ZMS の起動を待っています..."
wait_for_url https://localhost:4443/zms/v1/status

# 3. ZMS への登録
docker compose run --rm cli bash scripts/bootstrap-zms.sh

# 4. ZTS と UI
docker compose up -d
echo "ZTS と UI の起動を待っています..."
wait_for_url https://localhost:8443/zts/v1/status
wait_for_url https://localhost/status

cat <<MSG

Athenz が起動しました。
  UI  : https://localhost/                  (ユーザー名 admin / パスワード admin)
  ZMS : https://localhost:4443/zms/v1/status
  ZTS : https://localhost:8443/zts/v1/status

  ログイン時にブラウザから ZMS へ直接アクセスするため、UI を開く前に
  https://localhost:4443/zms/v1/status を一度開いて自己署名証明書の警告を許可してください。
MSG
