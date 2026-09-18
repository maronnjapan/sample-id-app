#!/usr/bin/env bash
# OpenFGA をローカルで起動し、サンプルのストア (モデル + タプル) を取り込む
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

# CLI (fga コマンド) をコンテナで実行する。-T は出力をそのまま扱うため
fga() {
  docker compose run --rm -T fga "$@"
}

docker compose up -d

echo "OpenFGA の起動を待っています..."
wait_for_url http://localhost:8080/healthz

# ストアがまだなければ store.fga.yaml を取り込む (モデルとタプルが登録される)
STORE_ID=$(fga store list | jq -r '[.stores[] | select(.name == "sample-store")][0].id // empty')
if [ -z "$STORE_ID" ]; then
  fga store import --file store.fga.yaml
  STORE_ID=$(fga store list | jq -r '[.stores[] | select(.name == "sample-store")][0].id')
fi

# 動作確認: bob は document:roadmap を閲覧できるか (editor なので true になる)
echo "check: user:bob viewer document:roadmap"
fga query check --store-id "$STORE_ID" user:bob viewer document:roadmap

cat <<MSG

OpenFGA が起動しました。
  HTTP API   : http://localhost:8080  (store id: $STORE_ID)
  Playground : http://localhost:3000/playground
  CLI        : docker compose run --rm fga --store-id $STORE_ID query check user:carol viewer document:roadmap
MSG
