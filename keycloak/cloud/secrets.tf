# ============================================
# Keycloak 管理者の初期パスワード
# Terraform が生成して Parameter Store (SecureString) に保存し、ECS タスクには secrets として渡す
# (タスク定義や環境変数に平文で出ない)
# ============================================
resource "random_password" "admin" {
  length  = 24
  special = false
}

resource "aws_ssm_parameter" "admin_password" {
  name  = "/${local.name}/admin-password"
  type  = "SecureString"
  value = random_password.admin.result
}
