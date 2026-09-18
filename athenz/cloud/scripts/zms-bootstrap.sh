#!/usr/bin/env bash
# ZMS タスクのサイドカーで、ZMS が起動したあとに実行される (同じタスク内なので 127.0.0.1 で ZMS に届く)
#   1. 管理者 (user.admin) のユーザートークンを取得する
#   2. ZTS のサービス sys.auth.zts を公開鍵付きで登録する
#   3. UI 用のドメイン athenz とサービス athenz.ui-server を登録する
#   4. 動作確認用のドメイン sample を作る
# すべて冪等なので、タスクが起動するたびに実行されてよい
set -euo pipefail

ZMS_URL=https://127.0.0.1:4443/zms/v1
CA=/tmp/athenz_ca.pem
ADMIN='admin' # zms.properties の athenz.zms.domain_admin (user.admin)。TestUserAuthority なのでパスワード = ユーザー名

printf '%s' "$ATHENZ_CA_CERT" > "$CA"
printf '%s' "$ZTS_PUBLIC_KEY" > /tmp/zts_public.pem
printf '%s' "$UI_PUBLIC_KEY" > /tmp/ui_public.pem
ybase64() { base64 "$1" | tr -d '\n' | tr '+/=' '._-'; }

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
put_service sys.auth zts /tmp/zts_public.pem

# 3. UI
ensure_domain athenz
put_service athenz ui-server /tmp/ui_public.pem

# 4. 動作確認用
ensure_domain sample
