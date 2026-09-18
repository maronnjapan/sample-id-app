# ============================================
# 自前の PKI (Terraform の tls プロバイダーで作る)
#   athenz_ca  : ZMS / ZTS / UI のサーバー証明書を署名する CA
#   service_ca : ZTS が発行する証明書と、ZTS → ZMS のクライアント証明書を署名する CA
# 外部向けの TLS は ALB + ACM の証明書で終端するので、ここで作る証明書は内部通信専用
# 秘密鍵は Terraform の state にも入るので、state は暗号化された S3 などで保護すること
# ============================================
resource "tls_private_key" "ca" {
  for_each = toset(["athenz_ca", "service_ca"])

  algorithm = "RSA"
  rsa_bits  = 2048
}

resource "tls_self_signed_cert" "ca" {
  for_each = tls_private_key.ca

  private_key_pem       = each.value.private_key_pem
  is_ca_certificate     = true
  validity_period_hours = 24 * 365 * 10
  allowed_uses          = ["cert_signing", "crl_signing"]

  subject {
    common_name  = "Athenz ${each.key}"
    organization = "Athenz"
  }
}

# 各サーバーの証明書。SAN には内部 DNS 名と localhost (同じタスク内からのアクセス用) を入れる
locals {
  certs = {
    zms_server = { cn = "Athenz ZMS", ca = "athenz_ca", dns = [local.zms_internal_host, "localhost"] }
    zts_server = { cn = "Athenz ZTS", ca = "athenz_ca", dns = [local.zts_internal_host, "localhost"] }
    ui_server  = { cn = "Athenz UI", ca = "athenz_ca", dns = ["localhost"] }
    # ZTS が ZMS に接続するときのクライアント証明書 (CN がそのままサービス名 sys.auth.zts になる)
    zms_client = { cn = "sys.auth.zts", ca = "service_ca", dns = [] }
  }
}

resource "tls_private_key" "cert" {
  for_each = local.certs

  algorithm = "RSA"
  rsa_bits  = 2048
}

resource "tls_cert_request" "cert" {
  for_each = local.certs

  private_key_pem = tls_private_key.cert[each.key].private_key_pem
  dns_names       = each.value.dns
  ip_addresses    = ["127.0.0.1"]

  subject {
    common_name  = each.value.cn
    organization = "Athenz"
  }
}

resource "tls_locally_signed_cert" "cert" {
  for_each = local.certs

  cert_request_pem      = tls_cert_request.cert[each.key].cert_request_pem
  ca_private_key_pem    = tls_private_key.ca[each.value.ca].private_key_pem
  ca_cert_pem           = tls_self_signed_cert.ca[each.value.ca].cert_pem
  validity_period_hours = 24 * 365
  allowed_uses          = ["key_encipherment", "digital_signature", "server_auth", "client_auth"]
}

# トークン署名用の鍵ペア (ZMS / ZTS と、UI のサービス athenz.ui-server)
resource "tls_private_key" "signing" {
  for_each = toset(["zms", "zts", "ui"])

  algorithm = "RSA"
  rsa_bits  = 2048
}
