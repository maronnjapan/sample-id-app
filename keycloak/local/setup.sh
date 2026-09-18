#!/usr/bin/env bash
# Keycloak をローカルで起動し、使える状態になるまで待つ
set -euo pipefail
cd "$(dirname "$0")"

# 指定 URL が応答するまで最大 3 分待つ
wait_for_url() {
  local url=$1
  for _ in $(seq 1 60); do
    if curl -kfsS -o /dev/null "$url"; then
      return 0
    fi
    sleep 3
  done
  echo "タイムアウト: $url が応答しません。docker compose logs を確認してください。" >&2
  return 1
}

docker compose up -d

echo "Keycloak の起動を待っています..."
wait_for_url http://localhost:9000/health/ready

cat <<MSG

Keycloak が起動しました。
  管理コンソール : http://localhost:8080/admin/          (admin / admin)
  サンプル realm : http://localhost:8080/realms/sample/account/ (testuser / password)
MSG
