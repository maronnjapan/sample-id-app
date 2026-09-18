#!/bin/sh
# UI タスクの init コンテナで実行される (イメージは athenz-ui と同じ。alpine なので sh で書く)
# 環境変数で渡された鍵・証明書・設定を共有ボリュームに書き出す
set -eu

KEYS=/opt/athenz/ui/keys
CONF=/opt/athenz/ui/conf/ui_server
CONFIG=/shared/config # ui-server では /opt/athenz/ui/src/config としてマウントされる
mkdir -p "$KEYS" "$CONF" "$CONFIG"

# イメージに入っている設定ファイル一式をコピーし、extended-config.js を足す (UI はこのディレクトリを丸ごと読む)
cp -R /opt/athenz/ui/src/config/. "$CONFIG/"
printf '%s' "$EXTENDED_CONFIG_JS" > "$CONFIG/extended-config.js"

# ユーザー一覧と athenz.conf (ZMS / ZTS の接続先と公開鍵)。公開鍵は Athenz 独自の base64 (+ / = を . _ - に置換) で書く
printf '%s' "$USERS_DATA_JSON" > "$CONF/users_data.json"
ybase64() { base64 "$1" | tr -d '\n' | tr '+/=' '._-'; }
printf '%s' "$ZMS_PUBLIC_KEY" > /tmp/zms_public.pem
printf '%s' "$ZTS_PUBLIC_KEY" > /tmp/zts_public.pem
cat > "$CONF/athenz.conf" <<ATHENZ_CONF
{
  "zmsUrl": "$ZMS_URL",
  "ztsUrl": "$ZTS_URL",
  "zmsPublicKeys": [ { "id": "0", "key": "$(ybase64 /tmp/zms_public.pem)" } ],
  "ztsPublicKeys": [ { "id": "0", "key": "$(ybase64 /tmp/zts_public.pem)" } ]
}
ATHENZ_CONF

# 鍵と証明書 (ファイル名は UI の実装が決めている)
printf '%s' "$SERVER_KEY" > "$KEYS/ui_key.pem"
printf '%s' "$SERVER_CERT" > "$KEYS/ui_cert.pem"
printf '%s' "$SIGNING_KEY" > "$KEYS/athenz.ui-server.pem"
printf '%s' "$SIGNING_PUBLIC_KEY" > "$KEYS/athenz.ui-server_pub.pem"
printf '%s' "$COOKIE_SECRET" > "$KEYS/cookie-session"
printf '%s' "$ATHENZ_CA_CERT" > "$KEYS/athenz_ca.pem"

echo "UI の設定ファイルと鍵を書き出しました"
