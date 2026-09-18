output "public_ip" {
  description = "EC2 のパブリック IP"
  value       = aws_instance.openfga.public_ip
}

output "openfga_api_url" {
  description = "OpenFGA の HTTP API URL"
  value       = "http://${aws_instance.openfga.public_ip}:8080"
}

output "ssm_session_command" {
  description = "EC2 にログインするコマンド (AWS CLI と Session Manager plugin が必要)"
  value       = "aws ssm start-session --target ${aws_instance.openfga.id} --region ${var.aws_region} --profile ${var.aws_profile}"
}
