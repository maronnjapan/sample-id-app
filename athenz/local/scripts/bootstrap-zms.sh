#!/usr/bin/env bash
# ZMS 起動後の初期設定。ZMS の API を呼ぶので athenz-setup-env コンテナ内 (compose のネットワーク上) で実行する:
#   docker compose run --rm cli bash scripts/bootstrap-zms.sh
#
#   1. 管理者 (user.admin) のユーザートークンを取得する
#   2. ZTS のサービス sys.auth.zts を公開鍵付きで登録する
#   3. UI 用のドメイン athenz とサービス athenz.ui-server を登録する
#   4. 動作確認用のドメイン sample を作る
set -euo pipefail
cd "$(dirname "$0")/.."

ZMS_URL=https://athenz-zms-server:4443/zms/v1
CA=generated/ca/athenz_ca.pem
ADMIN='admin' # zms.properties の athenz.zms.domain_admin (user.admin)。TestUserAuthority なのでパスワード = ユーザー名

ybase64() { base64 -w 0 "$1" | tr '+/=' '._-'; }

# 1. 管理者のユーザートークンを取得する (以降の API 呼び出しは Athenz-Principal-Auth ヘッダーで認証する)
TOKEN=$(curl -fsS --cacert "$CA" -u "$ADMIN:$ADMIN" "$ZMS_URL/user/_self_/token" | jq -r .token)
zms() {
  curl -fsS --cacert "$CA" -H "Athenz-Principal-Auth: $TOKEN" -H "Content-Type: application/json" "$@"
}

# ドメインがなければ作る (管理者は user.admin)
# ensure_domain <ドメイン名>
ensure_domain() {
  if zms "$ZMS_URL/domain/$1" >/dev/null 2>&1; then
    echo "domain $1: 既に存在します"
  else
    zms -X POST "$ZMS_URL/domain" -d "{\"name\":\"$1\",\"adminUsers\":[\"user.$ADMIN\"]}" >/dev/null
    echo "domain $1: 作成しました"
  fi
}

# サービスを公開鍵付きで登録する (既にあれば上書き)
# put_service <ドメイン名> <サービス名> <公開鍵ファイル>
put_service() {
  zms -X PUT "$ZMS_URL/domain/$1/service/$2" \
    -d "{\"name\":\"$1.$2\",\"publicKeys\":[{\"id\":\"0\",\"key\":\"$(ybase64 "$3")\"}]}" >/dev/null
  echo "service $1.$2: 登録しました"
}

# 2. ZTS (sys.auth ドメインは ZMS が最初から持っている)
put_service sys.auth zts generated/zts/keys/zts_public.pem

# 3. UI
ensure_domain athenz
put_service athenz ui-server generated/ui/keys/athenz.ui-server_pub.pem

# 4. 動作確認用
ensure_domain sample
