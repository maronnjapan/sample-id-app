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
  description = "Athenz を公開するホスト名 (例: athenz.example.com)。UI は 443、ZMS は 4443、ZTS は 8443 で公開される"
  type        = string
}

variable "hosted_zone_id" {
  description = "domain_name を登録する Route53 ホストゾーンの ID"
  type        = string
}

variable "allowed_cidr" {
  description = "ALB へのアクセスを許可する IP 範囲。ユーザー名 == パスワードでログインできる検証用の認証のままなので必ず絞る"
  type        = string
}

# ---- 台数 / サイズ (冗長化するときはここを変える) ----
variable "zms_count" {
  description = "ZMS のタスク数 (2 以上で複数台。同じ RDS を共有する)"
  type        = number
  default     = 1
}

variable "zts_count" {
  description = "ZTS のタスク数"
  type        = number
  default     = 1
}

variable "ui_count" {
  description = "UI のタスク数"
  type        = number
  default     = 1
}

variable "java_task_cpu" {
  description = "ZMS / ZTS タスクの CPU (1024 = 1 vCPU)"
  type        = number
  default     = 1024
}

variable "java_task_memory" {
  description = "ZMS / ZTS タスクのメモリ (MiB)"
  type        = number
  default     = 2048
}

variable "ui_task_cpu" {
  description = "UI タスクの CPU"
  type        = number
  default     = 512
}

variable "ui_task_memory" {
  description = "UI タスクのメモリ (MiB)"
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
