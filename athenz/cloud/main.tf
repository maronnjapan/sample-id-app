# Athenz を AWS にデプロイする最小構成 (本番でも使える形)
#
#   ブラウザ / クライアント → Route53 → ALB (HTTPS, ACM 証明書)
#       ├─ :443  → ECS Fargate (UI)
#       ├─ :4443 → ECS Fargate (ZMS) → RDS (MariaDB, zms_server)
#       └─ :8443 → ECS Fargate (ZTS) → RDS (MariaDB, zts_store)
#   ZTS / UI から ZMS への内部通信は Cloud Map の DNS (athenz-zms-server.athenz.local) を使い、
#   自前 CA の証明書で TLS (ZTS は クライアント証明書で認証) する
#
# 冗長化は変数を変えるだけで切り替えられる (既定は各 1 台構成):
#   zms_count / zts_count / ui_count = 1
#   db_multi_az = false
#
# ファイル構成:
#   network.tf       VPC / サブネット / セキュリティグループ
#   database.tf      RDS (MariaDB)
#   pki.tf           自前 CA と各サーバーの証明書・署名鍵 (tls プロバイダー)
#   secrets.tf       秘密鍵やパスワードを Parameter Store に保存
#   loadbalancer.tf  ACM 証明書 / ALB / Route53 レコード
#   ecs.tf           ECS クラスター / タスク定義 / サービス / Cloud Map / IAM / ログ
#   scripts/         タスク起動時に設定ファイルとキーストアを組み立てるスクリプト

terraform {
  required_version = ">= 1.5"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
    tls = {
      source  = "hashicorp/tls"
      version = "~> 4.0"
    }
  }
}

provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile

  default_tags {
    tags = {
      Project   = var.project_name
      Component = "athenz"
    }
  }
}

locals {
  name = "${var.project_name}-athenz"

  # 内部通信用の DNS 名 (Cloud Map)。証明書の SAN と各サービスの接続先に使う
  dns_namespace     = "athenz.local"
  zms_internal_host = "athenz-zms-server.${local.dns_namespace}"
  zts_internal_host = "athenz-zts-server.${local.dns_namespace}"
  zms_internal_url  = "https://${local.zms_internal_host}:4443/"
  zts_internal_url  = "https://${local.zts_internal_host}:8443/"
}
