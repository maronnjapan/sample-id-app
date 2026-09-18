# ============================================
# RDS (MariaDB)。ZMS 用の zms_server と ZTS 用の zts_store の 2 つのデータベースを 1 インスタンスに置く
# (スキーマはタスク起動時に init コンテナが CREATE TABLE IF NOT EXISTS で作る)
# マスターパスワードは RDS が生成して Secrets Manager に保存する (Terraform には平文で出ない)
# ============================================
resource "aws_db_subnet_group" "this" {
  name       = local.name
  subnet_ids = aws_subnet.private[*].id
}

resource "aws_db_instance" "this" {
  identifier     = local.name
  engine         = "mariadb"
  engine_version = "11.4"
  instance_class = var.db_instance_class

  allocated_storage = 20
  storage_type      = "gp3"
  storage_encrypted = true

  username                    = "athenz"
  manage_master_user_password = true

  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [aws_security_group.db.id]
  publicly_accessible    = false

  multi_az                = var.db_multi_az
  backup_retention_period = 7

  # db_protect = true (本番) で削除保護と最終スナップショットを有効にする
  deletion_protection       = var.db_protect
  skip_final_snapshot       = !var.db_protect
  final_snapshot_identifier = "${local.name}-final"
}
