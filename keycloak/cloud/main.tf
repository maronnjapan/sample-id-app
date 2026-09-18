# Keycloak を AWS にデプロイする最小構成 (本番でも使える形)
#
#   ブラウザ → Route53 → ALB (HTTPS, ACM 証明書) → ECS Fargate (Keycloak) → RDS (PostgreSQL)
#
# 冗長化は変数を変えるだけで切り替えられる (既定は 1 台構成):
#   app_count   = 1      # Keycloak のタスク数。2 以上で複数台 (DB 経由で自動的にクラスタを組む)
#   db_multi_az = false  # RDS のマルチ AZ 配置
#
# ファイル構成:
#   network.tf       VPC / サブネット / セキュリティグループ
#   database.tf      RDS (PostgreSQL)
#   loadbalancer.tf  ACM 証明書 / ALB / Route53 レコード
#   ecs.tf           ECS クラスター / タスク定義 / サービス / IAM / ログ
#   secrets.tf       管理者パスワード (Parameter Store)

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
  }
}

provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile

  default_tags {
    tags = {
      Project   = var.project_name
      Component = "keycloak"
    }
  }
}

locals {
  name = "${var.project_name}-keycloak"
}
