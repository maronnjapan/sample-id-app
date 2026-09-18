output "public_ip" {
  description = "EC2 のパブリック IP"
  value       = aws_instance.keycloak.public_ip
}

output "keycloak_url" {
  description = "Keycloak の URL (自己署名証明書なのでブラウザの警告を許可して進む)"
  value       = "https://${aws_instance.keycloak.public_ip}:8443/"
}

output "ssm_session_command" {
  description = "EC2 にログインするコマンド (AWS CLI と Session Manager plugin が必要)"
  value       = "aws ssm start-session --target ${aws_instance.keycloak.id} --region ${var.aws_region} --profile ${var.aws_profile}"
}
