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
  description = "EC2 インスタンスタイプ (Java サーバー 2 つ + MariaDB 2 つ + UI が動くので 8GB 程度のメモリが必要)"
  type        = string
  default     = "t3.large"
}

variable "allowed_cidr" {
  description = "Athenz へのアクセスを許可する IP 範囲 (例: 自分のグローバル IP/32)。誰でも admin でログインできる設定なので必ず絞る"
  type        = string
}

variable "repo_url" {
  description = "EC2 上で clone するリポジトリ"
  type        = string
  default     = "https://github.com/maronnjapan/sample-id-app.git"
}

variable "repo_branch" {
  description = "clone するブランチ (athenz/ ディレクトリを含むブランチ)"
  type        = string
  default     = "setup-openFGA-and-KeyCloak-Athenz"
}
