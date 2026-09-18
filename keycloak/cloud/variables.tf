variable "aws_region" {
  description = "AWS リージョン"
  type        = string
  default     = "ap-northeast-1"
}

variable "aws_profile" {
  description = "AWS CLI のプロファイル名"
  type        = string
  default     = "default"
}

variable "project_name" {
  description = "リソース名の接頭辞"
  type        = string
  default     = "sample-id-app"
}

variable "instance_type" {
  description = "EC2 インスタンスタイプ (Keycloak + PostgreSQL が動く程度のメモリが必要)"
  type        = string
  default     = "t3.small"
}

variable "allowed_cidr" {
  description = "Keycloak へのアクセスを許可する IP 範囲 (例: 自分のグローバル IP/32)"
  type        = string
}

variable "admin_password" {
  description = "Keycloak 管理者 (admin) のパスワード (英数字と - _ 程度にする。クォートや $ は使えない)"
  type        = string
  sensitive   = true
}

variable "repo_url" {
  description = "EC2 上で clone するリポジトリ"
  type        = string
  default     = "https://github.com/maronnjapan/sample-id-app.git"
}

variable "repo_branch" {
  description = "clone するブランチ (keycloak/ ディレクトリを含むブランチ)"
  type        = string
  default     = "setup-openFGA-and-KeyCloak-Athenz"
}
