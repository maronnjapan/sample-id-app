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

variable "domain_name" {
  description = "OpenFGA を公開するホスト名 (例: fga.example.com)。Route53 のホストゾーン配下である必要がある"
  type        = string
}

variable "hosted_zone_id" {
  description = "domain_name を登録する Route53 ホストゾーンの ID"
  type        = string
}

variable "allowed_cidr" {
  description = "ALB へのアクセスを許可する IP 範囲 (例: 利用するアプリケーションや社内の IP)"
  type        = string
}

# ---- 台数 / サイズ (冗長化するときはここを変える) ----
variable "app_count" {
  description = "OpenFGA のタスク数。2 以上にすると複数台構成になる"
  type        = number
  default     = 1
}

variable "app_cpu" {
  description = "タスクの CPU (256 = 0.25 vCPU)"
  type        = number
  default     = 512
}

variable "app_memory" {
  description = "タスクのメモリ (MiB)"
  type        = number
  default     = 1024
}

variable "db_instance_class" {
  description = "RDS のインスタンスクラス"
  type        = string
  default     = "db.t4g.micro"
}

variable "db_multi_az" {
  description = "RDS をマルチ AZ にする (スタンバイを別 AZ に置く)"
  type        = bool
  default     = false
}

variable "db_protect" {
  description = "true にすると RDS の削除保護と最終スナップショットを有効にする (本番向け)"
  type        = bool
  default     = false
}
