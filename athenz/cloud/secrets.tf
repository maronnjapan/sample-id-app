# ============================================
# 秘密鍵・パスワードを Parameter Store (SecureString) に保存し、ECS タスクには secrets として渡す
# (タスク定義や環境変数に平文で出ない)
# ============================================
resource "random_password" "keystore" {
  length  = 24
  special = false
}

resource "random_password" "ui_cookie_secret" {
  length  = 40
  special = false
}

locals {
  secret_values = {
    "keystore-password"  = random_password.keystore.result         # Java キーストア / トラストストアのパスワード
    "ui/cookie-secret"   = random_password.ui_cookie_secret.result # UI のセッション Cookie 用シークレット
    "zms/server-key"     = tls_private_key.cert["zms_server"].private_key_pem
    "zms/signing-key"    = tls_private_key.signing["zms"].private_key_pem
    "zts/server-key"     = tls_private_key.cert["zts_server"].private_key_pem
    "zts/signing-key"    = tls_private_key.signing["zts"].private_key_pem
    "zts/zms-client-key" = tls_private_key.cert["zms_client"].private_key_pem
    "zts/signer-ca-key"  = tls_private_key.ca["service_ca"].private_key_pem # ZTS が証明書発行に使う CA の鍵
    "ui/server-key"      = tls_private_key.cert["ui_server"].private_key_pem
    "ui/signing-key"     = tls_private_key.signing["ui"].private_key_pem
  }
}

resource "aws_ssm_parameter" "secret" {
  for_each = local.secret_values

  name  = "/${local.name}/${each.key}"
  type  = "SecureString"
  value = each.value
}
