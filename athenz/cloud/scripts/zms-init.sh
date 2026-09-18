#!/usr/bin/env bash
# ZMS タスクの init コンテナで実行される (イメージは athenz-zms-server と同じなので openssl と keytool が使える)
# 環境変数で渡された設定ファイル・証明書・秘密鍵を共有ボリューム (conf / var) に書き出し、Java キーストアを組み立てる
set -euo pipefail

CONF=/opt/athenz/zms/conf/zms_server
VAR=/opt/athenz/zms/var
mkdir -p "$CONF" "$VAR/certs" "$VAR/keys"

# 設定ファイル。local/zms/conf と同じ内容で、DB の接続先とユーザーだけ RDS に置き換える
printf '%s' "$ATHENZ_PROPERTIES" > "$CONF/athenz.properties"
printf '%s' "$ZMS_PROPERTIES" \
  | sed -e "s|jdbc:mysql://athenz-zms-db:3306|jdbc:mysql://${DB_HOST}:3306|" \
        -e "s|^athenz.zms.jdbc_user=.*|athenz.zms.jdbc_user=${DB_USER}|" \
  > "$CONF/zms.properties"
printf '%s' "$LOGBACK_XML" > "$CONF/logback.xml"
printf '%s' "$AUTHORIZED_SERVICES_JSON" > "$CONF/authorized_services.json"
printf '%s' "$SOLUTION_TEMPLATES_JSON" > "$CONF/solution_templates.json"

# 鍵と証明書
printf '%s' "$SIGNING_KEY" > "$VAR/keys/zms_private.pem"
printf '%s' "$ATHENZ_CA_CERT" > "$VAR/certs/athenz_ca.pem"
printf '%s' "$SERVICE_CA_CERT" > "$VAR/certs/service_ca.pem"
printf '%s' "$SERVER_KEY" > /tmp/server_key.pem
printf '%s' "$SERVER_CERT" > /tmp/server_cert.pem

# キーストア (サーバー証明書) とトラストストア (クライアント証明書を検証する CA)
openssl pkcs12 -export -name 1 -inkey /tmp/server_key.pem -in /tmp/server_cert.pem \
  -out "$VAR/certs/zms_keystore.pkcs12" -passout "pass:$KEYSTORE_PASS"
for ca in athenz_ca service_ca; do
  keytool -importcert -noprompt -keystore "$VAR/certs/zms_truststore.jks" -storepass "$KEYSTORE_PASS" \
    -storetype JKS -alias "$ca" -file "$VAR/certs/$ca.pem"
done
rm -f /tmp/server_key.pem

echo "ZMS の設定ファイルとキーストアを書き出しました"
