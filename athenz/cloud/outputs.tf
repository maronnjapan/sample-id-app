output "ui_url" {
  description = "Athenz UI の URL (ユーザー名 admin / パスワード admin)"
  value       = "https://${var.domain_name}/"
}

output "zms_url" {
  description = "ZMS の API URL"
  value       = "https://${var.domain_name}:4443/zms/v1"
}

output "zts_url" {
  description = "ZTS の API URL"
  value       = "https://${var.domain_name}:8443/zts/v1"
}

output "db_endpoint" {
  description = "RDS のエンドポイント"
  value       = aws_db_instance.this.address
}

output "logs_command" {
  description = "全コンテナのログを追うコマンド"
  value       = "aws logs tail ${aws_cloudwatch_log_group.app.name} --follow --region ${var.aws_region} --profile ${var.aws_profile}"
}

output "ecs_exec_command" {
  description = "ZMS のコンテナに入るコマンド (<TASK_ID> は aws ecs list-tasks で確認)"
  value       = "aws ecs execute-command --cluster ${aws_ecs_cluster.this.name} --task <TASK_ID> --container zms-server --interactive --command /bin/bash --region ${var.aws_region} --profile ${var.aws_profile}"
}
