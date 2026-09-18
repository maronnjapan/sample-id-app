# Athenz を AWS (EC2 1 台 + Docker Compose) にデプロイする検証用の構成
#
# 流れ:
#   1. デフォルト VPC に EC2 (Ubuntu 24.04) を 1 台作る
#   2. user_data でこのリポジトリを clone し、athenz/cloud/bootstrap.sh を実行する
#   3. bootstrap.sh が Docker をインストールし、athenz/local の setup.sh を実行する
#      (証明書の SAN と UI のログイン先にパブリック IP を使う)

terraform {
  required_version = ">= 1.5"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile
}

# ============================================
# 参照するリソース (最新の Ubuntu 24.04 AMI とデフォルト VPC)
# ============================================
data "aws_ssm_parameter" "ubuntu_ami" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id"
}

data "aws_vpc" "default" {
  default = true
}

data "aws_subnets" "default" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }
}

# ============================================
# セキュリティグループ (許可した IP からだけ UI / ZMS / ZTS にアクセスできる)
# ============================================
resource "aws_security_group" "athenz" {
  name        = "${var.project_name}-athenz"
  description = "Athenz verification instance"
  vpc_id      = data.aws_vpc.default.id

  ingress {
    description = "Athenz UI"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = [var.allowed_cidr]
  }

  ingress {
    description = "ZMS (UI login also calls ZMS from the browser)"
    from_port   = 4443
    to_port     = 4443
    protocol    = "tcp"
    cidr_blocks = [var.allowed_cidr]
  }

  ingress {
    description = "ZTS"
    from_port   = 8443
    to_port     = 8443
    protocol    = "tcp"
    cidr_blocks = [var.allowed_cidr]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "${var.project_name}-athenz"
  }
}

# ============================================
# SSM Session Manager でログインするための IAM ロール (SSH 鍵は使わない)
# ============================================
resource "aws_iam_role" "instance" {
  name = "${var.project_name}-athenz-instance"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Action    = "sts:AssumeRole"
        Principal = { Service = "ec2.amazonaws.com" }
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.instance.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "instance" {
  name = "${var.project_name}-athenz-instance"
  role = aws_iam_role.instance.name
}

# ============================================
# EC2 インスタンス
# ============================================
resource "aws_instance" "athenz" {
  ami                    = data.aws_ssm_parameter.ubuntu_ami.insecure_value
  instance_type          = var.instance_type
  subnet_id              = data.aws_subnets.default.ids[0]
  vpc_security_group_ids = [aws_security_group.athenz.id]
  iam_instance_profile   = aws_iam_instance_profile.instance.name

  root_block_device {
    volume_size = 20
    volume_type = "gp3"
  }

  # 初回起動時にリポジトリを clone して bootstrap.sh を実行する
  # (user_data を変えたらインスタンスを作り直す)
  user_data_replace_on_change = true
  user_data                   = <<-EOT
    #!/bin/bash
    set -euxo pipefail
    apt-get update && apt-get install -y git
    git clone --depth 1 --branch "${var.repo_branch}" "${var.repo_url}" /opt/sample-id-app
    bash /opt/sample-id-app/athenz/cloud/bootstrap.sh
  EOT

  tags = {
    Name = "${var.project_name}-athenz"
  }
}
