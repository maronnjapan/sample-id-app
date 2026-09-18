output "public_ip" {
  description = "EC2 のパブリック IP"
  value       = aws_instance.athenz.public_ip
}

output "athenz_ui_url" {
  description = "Athenz UI の URL (自己署名証明書なのでブラウザの警告を許可して進む)"
  value       = "https://${aws_instance.athenz.public_ip}/"
}

output "zms_status_url" {
  description = "ZMS のステータス URL (UI にログインする前に一度開いて証明書の警告を許可する)"
  value       = "https://${aws_instance.athenz.public_ip}:4443/zms/v1/status"
}

output "zts_status_url" {
  description = "ZTS のステータス URL"
  value       = "https://${aws_instance.athenz.public_ip}:8443/zts/v1/status"
}

output "ssm_session_command" {
  description = "EC2 にログインするコマンド (AWS CLI と Session Manager plugin が必要)"
  value       = "aws ssm start-session --target ${aws_instance.athenz.id} --region ${var.aws_region} --profile ${var.aws_profile}"
}
