#!/usr/bin/env bash
# ZTS タスクの init コンテナで実行される (イメージは athenz-zts-server と同じなので openssl と keytool が使える)
# 環境変数で渡された設定ファイル・証明書・秘密鍵を共有ボリューム (conf / var) に書き出し、Java キーストアを組み立てる。
# 最後に ZMS が応答するまで待つ (ZTS は起動時に ZMS からドメイン情報を取得するため)
set -euo pipefail

CONF=/opt/athenz/zts/conf/zts_server
VAR=/opt/athenz/zts/var
mkdir -p "$CONF" "$VAR/certs" "$VAR/keys"

# 設定ファイル。local/zts/conf と同じ内容で、DB の接続先とユーザーだけ RDS に置き換える
printf '%s' "$ATHENZ_PROPERTIES" > "$CONF/athenz.properties"
printf '%s' "$ZTS_PROPERTIES" \
  | sed -e "s|jdbc:mysql://athenz-zts-db:3306|jdbc:mysql://${DB_HOST}:3306|" \
        -e "s|^athenz.zts.cert_jdbc_user=.*|athenz.zts.cert_jdbc_user=${DB_USER}|" \
  > "$CONF/zts.properties"
printf '%s' "$LOGBACK_XML" > "$CONF/logback.xml"

# athenz.conf (ZMS の接続先と、ZMS / ZTS の公開鍵)。公開鍵は Athenz 独自の base64 (+ / = を . _ - に置換) で書く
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

# 鍵と証明書
printf '%s' "$SIGNING_KEY" > "$VAR/keys/zts_private.pem"
printf '%s' "$ATHENZ_CA_CERT" > "$VAR/certs/athenz_ca.pem"
printf '%s' "$SERVICE_CA_CERT" > "$VAR/certs/service_ca.pem"
printf '%s' "$SERVER_KEY" > /tmp/server_key.pem
printf '%s' "$SERVER_CERT" > /tmp/server_cert.pem
printf '%s' "$ZMS_CLIENT_KEY" > /tmp/zms_client_key.pem
printf '%s' "$ZMS_CLIENT_CERT" > /tmp/zms_client_cert.pem
printf '%s' "$SIGNER_CA_KEY" > /tmp/signer_ca_key.pem

# make_keystore <出力ファイル> <秘密鍵> <証明書>
make_keystore() {
  openssl pkcs12 -export -name 1 -inkey "$2" -in "$3" -out "$1" -passout "pass:$KEYSTORE_PASS"
}
# make_truststore <出力ファイル> <CA 名>...
make_truststore() {
  local out=$1
  shift
  for ca in "$@"; do
    keytool -importcert -noprompt -keystore "$out" -storepass "$KEYSTORE_PASS" -storetype JKS \
      -alias "$ca" -file "$VAR/certs/$ca.pem"
  done
}
# サーバー証明書と、クライアント証明書を検証する CA
make_keystore "$VAR/certs/zts_keystore.pkcs12" /tmp/server_key.pem /tmp/server_cert.pem
make_truststore "$VAR/certs/zts_truststore.jks" athenz_ca service_ca
# 証明書発行に使う CA (service_ca)。エイリアス 1 は zts.properties の keystore_ca_alias と対応
make_keystore "$VAR/certs/zts_signer_keystore.pkcs12" /tmp/signer_ca_key.pem "$VAR/certs/service_ca.pem"
make_truststore "$VAR/certs/zts_signer_truststore.jks" athenz_ca
# ZMS への接続用 (クライアント証明書と、ZMS のサーバー証明書を検証する CA)
make_keystore "$VAR/certs/zms_client_keystore.pkcs12" /tmp/zms_client_key.pem /tmp/zms_client_cert.pem
make_truststore "$VAR/certs/zms_client_truststore.jks" athenz_ca
rm -f /tmp/server_key.pem /tmp/zms_client_key.pem /tmp/signer_ca_key.pem

echo "ZTS の設定ファイルとキーストアを書き出しました"

# ZMS が応答するまで待つ (最大 10 分)
echo "ZMS ($ZMS_URL) の起動を待っています..."
for _ in $(seq 1 60); do
  if curl -fsS --cacert "$VAR/certs/athenz_ca.pem" -o /dev/null "${ZMS_URL}zms/v1/status"; then
    echo "ZMS が応答しました"
    exit 0
  fi
  sleep 10
done
echo "ZMS が応答しません" >&2
exit 1
