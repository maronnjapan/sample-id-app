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
  description = "Keycloak を公開するホスト名 (例: auth.example.com)。Route53 のホストゾーン配下である必要がある"
  type        = string
}

variable "hosted_zone_id" {
  description = "domain_name を登録する Route53 ホストゾーンの ID"
  type        = string
}

variable "allowed_cidr" {
  description = "ALB へのアクセスを許可する IP 範囲。社内からだけ使う場合などに絞る"
  type        = string
  default     = "0.0.0.0/0"
}

# ---- 台数 / サイズ (冗長化するときはここを変える) ----
variable "app_count" {
  description = "Keycloak のタスク数。2 以上にすると複数台構成になる (DB 経由で自動的にクラスタを組む)"
  type        = number
  default     = 1
}

variable "app_cpu" {
  description = "タスクの CPU (1024 = 1 vCPU)"
  type        = number
  default     = 1024
}

variable "app_memory" {
  description = "タスクのメモリ (MiB)"
  type        = number
  default     = 2048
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
