# ============================================
# ECS (Fargate)
# ============================================
resource "aws_ecs_cluster" "this" {
  name = local.name
}

resource "aws_cloudwatch_log_group" "app" {
  name              = "/ecs/${local.name}"
  retention_in_days = 30
}

# --------------------------------------------
# IAM
#   execution ロール : ECS がイメージ取得・ログ出力・シークレット取得に使う
#   task ロール      : コンテナ自身の権限 (ECS Exec でコンテナに入るためだけに使う)
# --------------------------------------------
data "aws_iam_policy_document" "ecs_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "execution" {
  name               = "${local.name}-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "execution_secrets" {
  name = "read-secrets"
  role = aws_iam_role.execution.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = aws_db_instance.this.master_user_secret[0].secret_arn
      },
      {
        Effect   = "Allow"
        Action   = "ssm:GetParameters"
        Resource = aws_ssm_parameter.preshared_key.arn
      },
    ]
  })
}

resource "aws_iam_role" "task" {
  name               = "${local.name}-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy" "task_ecs_exec" {
  name = "ecs-exec"
  role = aws_iam_role.task.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "ssmmessages:CreateControlChannel",
          "ssmmessages:CreateDataChannel",
          "ssmmessages:OpenControlChannel",
          "ssmmessages:OpenDataChannel",
        ]
        Resource = "*"
      },
    ]
  })
}

# --------------------------------------------
# タスク定義
#   migrate : DB スキーマを作成/更新して終了する (タスク起動のたびに実行。冪等)
#   openfga : migrate が成功してから起動する API サーバー
# --------------------------------------------
locals {
  openfga_image = "openfga/openfga:v1.20.0"

  # migrate と openfga に共通の DB 接続設定 (パスワードは Secrets Manager から注入)
  datastore_environment = [
    { name = "OPENFGA_DATASTORE_ENGINE", value = "postgres" },
    { name = "OPENFGA_DATASTORE_URI", value = "postgres://${aws_db_instance.this.address}:5432/openfga?sslmode=require" },
    { name = "OPENFGA_DATASTORE_USERNAME", value = aws_db_instance.this.username },
  ]
  datastore_secrets = [
    { name = "OPENFGA_DATASTORE_PASSWORD", valueFrom = "${aws_db_instance.this.master_user_secret[0].secret_arn}:password::" },
  ]

  log_configuration = {
    logDriver = "awslogs"
    options = {
      awslogs-group         = aws_cloudwatch_log_group.app.name
      awslogs-region        = var.aws_region
      awslogs-stream-prefix = "openfga"
    }
  }
}

resource "aws_ecs_task_definition" "this" {
  family                   = local.name
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.app_cpu
  memory                   = var.app_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn

  container_definitions = jsonencode([
    {
      name             = "migrate"
      image            = local.openfga_image
      essential        = false
      command          = ["migrate"]
      environment      = local.datastore_environment
      secrets          = local.datastore_secrets
      logConfiguration = local.log_configuration
    },
    {
      name      = "openfga"
      image     = local.openfga_image
      essential = true
      command   = ["run"]
      dependsOn = [{ containerName = "migrate", condition = "SUCCESS" }]
      environment = concat(local.datastore_environment, [
        { name = "OPENFGA_AUTHN_METHOD", value = "preshared" },
        { name = "OPENFGA_PLAYGROUND_ENABLED", value = "false" },
      ])
      secrets = concat(local.datastore_secrets, [
        { name = "OPENFGA_AUTHN_PRESHARED_KEYS", valueFrom = aws_ssm_parameter.preshared_key.arn },
      ])
      portMappings     = [{ containerPort = 8080, protocol = "tcp" }]
      logConfiguration = local.log_configuration
    },
  ])
}

# --------------------------------------------
# サービス (desired_count = app_count が動かす台数)
# --------------------------------------------
resource "aws_ecs_service" "this" {
  name            = local.name
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.this.arn
  desired_count   = var.app_count
  launch_type     = "FARGATE"

  enable_execute_command            = true # aws ecs execute-command でコンテナに入れる
  health_check_grace_period_seconds = 120

  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.app.id]
    assign_public_ip = true # NAT Gateway なしでイメージを取得するため
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.this.arn
    container_name   = "openfga"
    container_port   = 8080
  }

  depends_on = [aws_lb_listener.https]
}
