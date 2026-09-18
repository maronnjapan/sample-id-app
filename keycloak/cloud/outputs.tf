output "keycloak_url" {
  description = "Keycloak の URL"
  value       = "https://${var.domain_name}/"
}

output "admin_console_url" {
  description = "管理コンソールの URL (ユーザー名 admin)"
  value       = "https://${var.domain_name}/admin/"
}

output "admin_password_command" {
  description = "管理者パスワードを取り出すコマンド"
  value       = "aws ssm get-parameter --with-decryption --name ${aws_ssm_parameter.admin_password.name} --query Parameter.Value --output text --region ${var.aws_region} --profile ${var.aws_profile}"
}

output "db_endpoint" {
  description = "RDS のエンドポイント"
  value       = aws_db_instance.this.address
}

output "ecs_exec_command" {
  description = "コンテナに入るコマンド (<TASK_ID> は aws ecs list-tasks で確認)"
  value       = "aws ecs execute-command --cluster ${aws_ecs_cluster.this.name} --task <TASK_ID> --container keycloak --interactive --command /bin/bash --region ${var.aws_region} --profile ${var.aws_profile}"
}
