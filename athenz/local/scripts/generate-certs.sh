#!/usr/bin/env bash
# 検証用の CA / サーバー証明書 / 署名鍵 / Java キーストアを generated/ 配下に作る
#
# openssl と keytool が必要なので、setup.sh からは athenz-setup-env コンテナ内で実行している:
#   docker compose run --rm cli bash scripts/generate-certs.sh
#
# 作られるもの:
#   generated/ca/          CA (athenz_ca: サーバー証明書用, service_ca: ZTS が発行する証明書用)
#   generated/zms/         ZMS のサーバー証明書・署名鍵・キーストア
#   generated/zts/         ZTS のサーバー証明書・署名鍵・ZMS 接続用クライアント証明書・キーストア
#   generated/ui/keys/     UI のサーバー証明書・サービス鍵・セッション用シークレット
#   generated/athenz.conf  ZTS と UI が ZMS / ZTS の公開鍵を知るための設定ファイル
set -euo pipefail
cd "$(dirname "$0")/.."

OUT=generated
PASS=${KEYSTORE_PASS:-athenz}       # キーストア / トラストストアのパスワード (docker-compose.yml と合わせる)
PUBLIC_HOST=${ATHENZ_PUBLIC_HOST:-} # クラウドではパブリック IP をサーバー証明書の SAN に追加する

rm -rf "$OUT"
mkdir -p "$OUT/ca" "$OUT/zms/certs" "$OUT/zms/keys" "$OUT/zts/certs" "$OUT/zts/keys" "$OUT/ui/keys"

# ---------- 1. CA ----------
# make_ca <名前> <CN>
make_ca() {
  openssl req -x509 -nodes -newkey rsa:2048 -days 3650 -subj "/O=Athenz/CN=$2" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -keyout "$OUT/ca/$1.key" -out "$OUT/ca/$1.pem" 2>/dev/null
}
make_ca athenz_ca "Athenz CA (verification only)"
make_ca service_ca "Athenz Service CA (verification only)"

# ---------- 2. 証明書 ----------
# サーバー証明書の SAN。コンテナ名と localhost に加えて、指定があればパブリックホストも含める
# server_san <コンテナ名>
server_san() {
  local san="DNS:$1,DNS:localhost,IP:127.0.0.1"
  if [[ "$PUBLIC_HOST" =~ ^[0-9.]+$ ]]; then
    san="$san,IP:$PUBLIC_HOST"
  elif [ -n "$PUBLIC_HOST" ]; then
    san="$san,DNS:$PUBLIC_HOST"
  fi
  echo "$san"
}

# make_cert <出力パス> <CN> <署名する CA 名> [SAN]  →  <出力パス>_key.pem / <出力パス>_cert.pem
make_cert() {
  local out=$1 cn=$2 ca=$3 san=${4:-}
  {
    echo "extendedKeyUsage=serverAuth,clientAuth"
    [ -n "$san" ] && echo "subjectAltName=$san"
  } > "$OUT/ext.cnf"
  openssl req -nodes -newkey rsa:2048 -subj "/O=Athenz/CN=$cn" \
    -keyout "${out}_key.pem" -out "$OUT/req.csr" 2>/dev/null
  openssl x509 -req -days 365 -in "$OUT/req.csr" -CA "$OUT/ca/$ca.pem" -CAkey "$OUT/ca/$ca.key" -CAcreateserial \
    -extfile "$OUT/ext.cnf" -out "${out}_cert.pem" 2>/dev/null
  rm -f "$OUT/req.csr" "$OUT/ext.cnf"
}
make_cert "$OUT/zms/server" "Athenz ZMS" athenz_ca "$(server_san athenz-zms-server)"
make_cert "$OUT/zts/server" "Athenz ZTS" athenz_ca "$(server_san athenz-zts-server)"
make_cert "$OUT/ui/keys/ui" "Athenz UI" athenz_ca "$(server_san athenz-ui)"
# ZTS が ZMS に接続するときのクライアント証明書 (CN がそのままサービス名 sys.auth.zts になる)
make_cert "$OUT/zts/zms_client" "sys.auth.zts" service_ca

# ---------- 3. トークン署名用の鍵ペア ----------
# make_keypair <秘密鍵ファイル> <公開鍵ファイル>
make_keypair() {
  openssl genrsa -out "$1" 2048 2>/dev/null
  openssl rsa -in "$1" -pubout -out "$2" 2>/dev/null
}
make_keypair "$OUT/zms/keys/zms_private.pem" "$OUT/zms/keys/zms_public.pem"
make_keypair "$OUT/zts/keys/zts_private.pem" "$OUT/zts/keys/zts_public.pem"
# UI はサービス athenz.ui-server として ZMS に登録する (ファイル名は UI の実装が決めている)
make_keypair "$OUT/ui/keys/athenz.ui-server.pem" "$OUT/ui/keys/athenz.ui-server_pub.pem"
# UI のセッション Cookie 用シークレット
openssl rand -hex 32 > "$OUT/ui/keys/cookie-session"

# ---------- 4. Java キーストア (PKCS12 = 秘密鍵 + 証明書, JKS = 信頼する CA) ----------
# make_keystore <出力ファイル> <秘密鍵> <証明書>
make_keystore() {
  openssl pkcs12 -export -name 1 -inkey "$2" -in "$3" -out "$1" -passout "pass:$PASS"
}
# make_truststore <出力ファイル> <CA 名>...
make_truststore() {
  local out=$1
  shift
  for ca in "$@"; do
    keytool -importcert -noprompt -keystore "$out" -storepass "$PASS" -storetype JKS \
      -alias "$ca" -file "$OUT/ca/$ca.pem" >/dev/null
  done
}
# ZMS: サーバー証明書と、クライアント証明書を検証する CA
make_keystore "$OUT/zms/certs/zms_keystore.pkcs12" "$OUT/zms/server_key.pem" "$OUT/zms/server_cert.pem"
make_truststore "$OUT/zms/certs/zms_truststore.jks" athenz_ca service_ca
# ZTS: サーバー証明書と、クライアント証明書を検証する CA
make_keystore "$OUT/zts/certs/zts_keystore.pkcs12" "$OUT/zts/server_key.pem" "$OUT/zts/server_cert.pem"
make_truststore "$OUT/zts/certs/zts_truststore.jks" athenz_ca service_ca
# ZTS が証明書を発行するときに使う CA (service_ca)。エイリアス 1 は zts.properties の keystore_ca_alias と対応
make_keystore "$OUT/zts/certs/zts_signer_keystore.pkcs12" "$OUT/ca/service_ca.key" "$OUT/ca/service_ca.pem"
make_truststore "$OUT/zts/certs/zts_signer_truststore.jks" athenz_ca
# ZTS -> ZMS 接続用 (クライアント証明書と、ZMS のサーバー証明書を検証する CA)
make_keystore "$OUT/zts/certs/zms_client_keystore.pkcs12" "$OUT/zts/zms_client_key.pem" "$OUT/zts/zms_client_cert.pem"
make_truststore "$OUT/zts/certs/zms_client_truststore.jks" athenz_ca

# ---------- 5. athenz.conf (ZTS と UI が ZMS / ZTS の公開鍵を検証に使う) ----------
# 公開鍵は Athenz 独自の base64 (+ / = を . _ - に置き換えたもの) で書く
ybase64() { base64 -w 0 "$1" | tr '+/=' '._-'; }
cat > "$OUT/athenz.conf" <<CONF
{
  "zmsUrl": "https://athenz-zms-server:4443/",
  "ztsUrl": "https://athenz-zts-server:8443/",
  "zmsPublicKeys": [ { "id": "0", "key": "$(ybase64 "$OUT/zms/keys/zms_public.pem")" } ],
  "ztsPublicKeys": [ { "id": "0", "key": "$(ybase64 "$OUT/zts/keys/zts_public.pem")" } ]
}
CONF

echo "生成完了:"
find "$OUT" -type f | sort
