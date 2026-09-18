output "openfga_api_url" {
  description = "OpenFGA の HTTP API URL"
  value       = "https://${var.domain_name}"
}

output "preshared_key_command" {
  description = "API の事前共有キーを取り出すコマンド"
  value       = "aws ssm get-parameter --with-decryption --name ${aws_ssm_parameter.preshared_key.name} --query Parameter.Value --output text --region ${var.aws_region} --profile ${var.aws_profile}"
}

output "db_endpoint" {
  description = "RDS のエンドポイント"
  value       = aws_db_instance.this.address
}

output "ecs_exec_command" {
  description = "コンテナに入るコマンド (<TASK_ID> は aws ecs list-tasks で確認)。OpenFGA のイメージにはシェルが無いので通常は不要"
  value       = "aws ecs execute-command --cluster ${aws_ecs_cluster.this.name} --task <TASK_ID> --container openfga --interactive --command /openfga --region ${var.aws_region} --profile ${var.aws_profile}"
}
