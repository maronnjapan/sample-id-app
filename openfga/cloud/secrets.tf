# ============================================
# API の事前共有キー (Authorization: Bearer <キー>)
# Terraform が生成して Parameter Store (SecureString) に保存し、ECS タスクには secrets として渡す
# ============================================
resource "random_password" "preshared_key" {
  length  = 40
  special = false
}

resource "aws_ssm_parameter" "preshared_key" {
  name  = "/${local.name}/preshared-key"
  type  = "SecureString"
  value = random_password.preshared_key.result
}
