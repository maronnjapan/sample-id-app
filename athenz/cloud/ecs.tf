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
# Cloud Map (内部 DNS)。ZTS / UI → ZMS、UI → ZTS の接続先になる
# --------------------------------------------
resource "aws_service_discovery_private_dns_namespace" "this" {
  name = local.dns_namespace
  vpc  = aws_vpc.this.id
}

resource "aws_service_discovery_service" "this" {
  for_each = toset(["athenz-zms-server", "athenz-zts-server"])

  name = each.key

  dns_config {
    namespace_id   = aws_service_discovery_private_dns_namespace.this.id
    routing_policy = "MULTIVALUE"

    dns_records {
      type = "A"
      ttl  = 10
    }
  }

  # ECS がコンテナのヘルスチェック結果を Cloud Map に反映する (unhealthy なタスクは DNS に載らない)
  health_check_custom_config {}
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
        Resource = [for p in aws_ssm_parameter.secret : p.arn]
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
# タスク定義の共通部品
# --------------------------------------------
locals {
  image_tag = "1.12.47"
  images = {
    zms    = "athenz/athenz-zms-server:${local.image_tag}"
    zts    = "athenz/athenz-zts-server:${local.image_tag}"
    ui     = "athenz/athenz-ui:${local.image_tag}"
    zms_db = "athenz/athenz-zms-db:${local.image_tag}" # mysql クライアントとスキーマ SQL が入っているので、RDS へのスキーマ作成に使う
    zts_db = "athenz/athenz-zts-db:${local.image_tag}"
    setup  = "athenz/athenz-setup-env:${local.image_tag}" # curl / jq 入り。ZMS への初期登録に使う
  }

  # RDS のパスワード (Secrets Manager の JSON から password だけ取り出す) と Parameter Store の ARN
  db_password_secret = "${aws_db_instance.this.master_user_secret[0].secret_arn}:password::"
  secret_arn         = { for k, p in aws_ssm_parameter.secret : k => p.arn }

  # 全コンテナ共通の値
  db_environment = { DB_HOST = aws_db_instance.this.address, DB_USER = aws_db_instance.this.username }
  ca_certs = {
    ATHENZ_CA_CERT  = tls_self_signed_cert.ca["athenz_ca"].cert_pem
    SERVICE_CA_CERT = tls_self_signed_cert.ca["service_ca"].cert_pem
  }
  public_keys = {
    ZMS_PUBLIC_KEY = tls_private_key.signing["zms"].public_key_pem
    ZTS_PUBLIC_KEY = tls_private_key.signing["zts"].public_key_pem
  }
  log_options = {
    awslogs-group  = aws_cloudwatch_log_group.app.name
    awslogs-region = var.aws_region
  }

  # 共有ボリューム: init コンテナが設定・キーストアを書き込み、サーバーが読む
  zms_mounts = [
    { sourceVolume = "conf", containerPath = "/opt/athenz/zms/conf/zms_server" },
    { sourceVolume = "var", containerPath = "/opt/athenz/zms/var" },
  ]
  zts_mounts = [
    { sourceVolume = "conf", containerPath = "/opt/athenz/zts/conf/zts_server" },
    { sourceVolume = "var", containerPath = "/opt/athenz/zts/var" },
  ]
}

# --------------------------------------------
# ZMS タスク
#   zms-schema    : RDS にスキーマを作る (CREATE TABLE IF NOT EXISTS なので毎回実行してよい)
#   zms-init      : 設定ファイル・鍵・キーストアを共有ボリュームに書き出す
#   zms-server    : ZMS 本体 (上の 2 つが成功してから起動)
#   zms-bootstrap : ZMS が起動したら ZTS / UI のサービスと検証用ドメインを登録して終了
# --------------------------------------------
resource "aws_ecs_task_definition" "zms" {
  family                   = "${local.name}-zms"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.java_task_cpu
  memory                   = var.java_task_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn

  volume {
    name = "conf"
  }

  volume {
    name = "var"
  }

  container_definitions = jsonencode([
    {
      name             = "zms-schema"
      image            = local.images.zms_db
      essential        = false
      command          = ["sh", "-c", "mysql --host=\"$DB_HOST\" --user=\"$DB_USER\" --password=\"$DB_PASSWORD\" < /docker-entrypoint-initdb.d/zms_server.sql"]
      environment      = [for k, v in local.db_environment : { name = k, value = v }]
      secrets          = [{ name = "DB_PASSWORD", valueFrom = local.db_password_secret }]
      logConfiguration = { logDriver = "awslogs", options = merge(local.log_options, { awslogs-stream-prefix = "zms-schema" }) }
    },
    {
      name        = "zms-init"
      image       = local.images.zms # サーバーと同じイメージ (openssl と keytool が入っている)
      essential   = false
      user        = "root"
      entryPoint  = ["bash", "-c"]
      command     = ["printf '%s' \"$INIT_SCRIPT\" > /tmp/init.sh && bash /tmp/init.sh"]
      mountPoints = local.zms_mounts
      environment = [for k, v in merge(local.db_environment, local.ca_certs, {
        INIT_SCRIPT              = file("${path.module}/scripts/zms-init.sh")
        ATHENZ_PROPERTIES        = file("${path.module}/../local/zms/conf/athenz.properties")
        ZMS_PROPERTIES           = file("${path.module}/../local/zms/conf/zms.properties")
        LOGBACK_XML              = file("${path.module}/../local/zms/conf/logback.xml")
        AUTHORIZED_SERVICES_JSON = file("${path.module}/../local/zms/conf/authorized_services.json")
        SOLUTION_TEMPLATES_JSON  = file("${path.module}/../local/zms/conf/solution_templates.json")
        SERVER_CERT              = tls_locally_signed_cert.cert["zms_server"].cert_pem
      }) : { name = k, value = v }]
      secrets = [
        { name = "SERVER_KEY", valueFrom = local.secret_arn["zms/server-key"] },
        { name = "SIGNING_KEY", valueFrom = local.secret_arn["zms/signing-key"] },
        { name = "KEYSTORE_PASS", valueFrom = local.secret_arn["keystore-password"] },
      ]
      logConfiguration = { logDriver = "awslogs", options = merge(local.log_options, { awslogs-stream-prefix = "zms-init" }) }
    },
    {
      name      = "zms-server"
      image     = local.images.zms
      essential = true
      user      = "root" # イメージ内のディレクトリ権限の問題を避けるため (ローカルと同じ)
      dependsOn = [
        { containerName = "zms-schema", condition = "SUCCESS" },
        { containerName = "zms-init", condition = "SUCCESS" },
      ]
      mountPoints = local.zms_mounts
      secrets = [
        { name = "ZMS_DB_ADMIN_PASS", valueFrom = local.db_password_secret },
        { name = "ZMS_RODB_ADMIN_PASS", valueFrom = local.db_password_secret },
        { name = "ZMS_KEYSTORE_PASS", valueFrom = local.secret_arn["keystore-password"] },
        { name = "ZMS_TRUSTSTORE_PASS", valueFrom = local.secret_arn["keystore-password"] },
      ]
      portMappings = [{ containerPort = 4443, protocol = "tcp" }]
      healthCheck = { # HTTPS のポートが開いたら起動完了とみなす
        command     = ["CMD-SHELL", "bash -c 'exec 3<>/dev/tcp/127.0.0.1/4443'"]
        interval    = 10
        timeout     = 5
        retries     = 18
        startPeriod = 60
      }
      logConfiguration = { logDriver = "awslogs", options = merge(local.log_options, { awslogs-stream-prefix = "zms" }) }
    },
    {
      name       = "zms-bootstrap"
      image      = local.images.setup
      essential  = false
      dependsOn  = [{ containerName = "zms-server", condition = "HEALTHY" }]
      entryPoint = ["bash", "-c"]
      command    = ["printf '%s' \"$BOOTSTRAP_SCRIPT\" > /tmp/bootstrap.sh && bash /tmp/bootstrap.sh"]
      environment = [for k, v in {
        BOOTSTRAP_SCRIPT = file("${path.module}/scripts/zms-bootstrap.sh")
        ATHENZ_CA_CERT   = local.ca_certs.ATHENZ_CA_CERT
        ZTS_PUBLIC_KEY   = local.public_keys.ZTS_PUBLIC_KEY
        UI_PUBLIC_KEY    = tls_private_key.signing["ui"].public_key_pem
      } : { name = k, value = v }]
      logConfiguration = { logDriver = "awslogs", options = merge(local.log_options, { awslogs-stream-prefix = "zms-bootstrap" }) }
    },
  ])
}

# --------------------------------------------
# ZTS タスク (構成は ZMS と同じ。zts-init は ZMS が応答するまで待ってから終了する)
# --------------------------------------------
resource "aws_ecs_task_definition" "zts" {
  family                   = "${local.name}-zts"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.java_task_cpu
  memory                   = var.java_task_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn

  volume {
    name = "conf"
  }

  volume {
    name = "var"
  }

  container_definitions = jsonencode([
    {
      name             = "zts-schema"
      image            = local.images.zts_db
      essential        = false
      command          = ["sh", "-c", "mysql --host=\"$DB_HOST\" --user=\"$DB_USER\" --password=\"$DB_PASSWORD\" < /docker-entrypoint-initdb.d/zts_server.sql"]
      environment      = [for k, v in local.db_environment : { name = k, value = v }]
      secrets          = [{ name = "DB_PASSWORD", valueFrom = local.db_password_secret }]
      logConfiguration = { logDriver = "awslogs", options = merge(local.log_options, { awslogs-stream-prefix = "zts-schema" }) }
    },
    {
      name        = "zts-init"
      image       = local.images.zts
      essential   = false
      user        = "root"
      entryPoint  = ["bash", "-c"]
      command     = ["printf '%s' \"$INIT_SCRIPT\" > /tmp/init.sh && bash /tmp/init.sh"]
      mountPoints = local.zts_mounts
      environment = [for k, v in merge(local.db_environment, local.ca_certs, local.public_keys, {
        INIT_SCRIPT       = file("${path.module}/scripts/zts-init.sh")
        ATHENZ_PROPERTIES = file("${path.module}/../local/zts/conf/athenz.properties")
        ZTS_PROPERTIES    = file("${path.module}/../local/zts/conf/zts.properties")
        LOGBACK_XML       = file("${path.module}/../local/zts/conf/logback.xml")
        SERVER_CERT       = tls_locally_signed_cert.cert["zts_server"].cert_pem
        ZMS_CLIENT_CERT   = tls_locally_signed_cert.cert["zms_client"].cert_pem
        ZMS_URL           = local.zms_internal_url
        ZTS_URL           = local.zts_internal_url
      }) : { name = k, value = v }]
      secrets = [
        { name = "SERVER_KEY", valueFrom = local.secret_arn["zts/server-key"] },
        { name = "SIGNING_KEY", valueFrom = local.secret_arn["zts/signing-key"] },
        { name = "ZMS_CLIENT_KEY", valueFrom = local.secret_arn["zts/zms-client-key"] },
        { name = "SIGNER_CA_KEY", valueFrom = local.secret_arn["zts/signer-ca-key"] },
        { name = "KEYSTORE_PASS", valueFrom = local.secret_arn["keystore-password"] },
      ]
      logConfiguration = { logDriver = "awslogs", options = merge(local.log_options, { awslogs-stream-prefix = "zts-init" }) }
    },
    {
      name      = "zts-server"
      image     = local.images.zts
      essential = true
      user      = "root"
      dependsOn = [
        { containerName = "zts-schema", condition = "SUCCESS" },
        { containerName = "zts-init", condition = "SUCCESS" },
      ]
      mountPoints = local.zts_mounts
      secrets = [
        { name = "ZTS_DB_ADMIN_PASS", valueFrom = local.db_password_secret },
        { name = "ZTS_KEYSTORE_PASS", valueFrom = local.secret_arn["keystore-password"] },
        { name = "ZTS_TRUSTSTORE_PASS", valueFrom = local.secret_arn["keystore-password"] },
        { name = "ZTS_SIGNER_KEYSTORE_PASS", valueFrom = local.secret_arn["keystore-password"] },
        { name = "ZTS_SIGNER_TRUSTSTORE_PASS", valueFrom = local.secret_arn["keystore-password"] },
        { name = "ZMS_CLIENT_KEYSTORE_PASS", valueFrom = local.secret_arn["keystore-password"] },
        { name = "ZMS_CLIENT_TRUSTSTORE_PASS", valueFrom = local.secret_arn["keystore-password"] },
      ]
      portMappings = [{ containerPort = 8443, protocol = "tcp" }]
      healthCheck = {
        command     = ["CMD-SHELL", "bash -c 'exec 3<>/dev/tcp/127.0.0.1/8443'"]
        interval    = 10
        timeout     = 5
        retries     = 18
        startPeriod = 60
      }
      logConfiguration = { logDriver = "awslogs", options = merge(local.log_options, { awslogs-stream-prefix = "zts" }) }
    },
  ])
}

# --------------------------------------------
# UI タスク
#   ui-init   : 鍵・athenz.conf・users_data.json を書き出し、イメージ内の設定ディレクトリに extended-config.js を足す
#   ui-server : UI 本体
# --------------------------------------------
resource "aws_ecs_task_definition" "ui" {
  family                   = "${local.name}-ui"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.ui_task_cpu
  memory                   = var.ui_task_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn

  volume {
    name = "keys"
  }

  volume {
    name = "conf"
  }

  volume {
    name = "config"
  }

  container_definitions = jsonencode([
    {
      name       = "ui-init"
      image      = local.images.ui
      essential  = false
      user       = "root"
      entryPoint = ["sh", "-c"]
      command    = ["printf '%s' \"$INIT_SCRIPT\" > /tmp/init.sh && sh /tmp/init.sh"]
      mountPoints = [
        { sourceVolume = "keys", containerPath = "/opt/athenz/ui/keys" },
        { sourceVolume = "conf", containerPath = "/opt/athenz/ui/conf/ui_server" },
        { sourceVolume = "config", containerPath = "/shared/config" }, # ui-server では /opt/athenz/ui/src/config になる
      ]
      environment = [for k, v in merge(local.public_keys, {
        INIT_SCRIPT        = file("${path.module}/scripts/ui-init.sh")
        USERS_DATA_JSON    = file("${path.module}/../local/ui/users_data.json")
        EXTENDED_CONFIG_JS = file("${path.module}/../local/ui/extended-config.js")
        ATHENZ_CA_CERT     = local.ca_certs.ATHENZ_CA_CERT
        SERVER_CERT        = tls_locally_signed_cert.cert["ui_server"].cert_pem
        SIGNING_PUBLIC_KEY = tls_private_key.signing["ui"].public_key_pem
        ZMS_URL            = local.zms_internal_url
        ZTS_URL            = local.zts_internal_url
      }) : { name = k, value = v }]
      secrets = [
        { name = "SERVER_KEY", valueFrom = local.secret_arn["ui/server-key"] },
        { name = "SIGNING_KEY", valueFrom = local.secret_arn["ui/signing-key"] },
        { name = "COOKIE_SECRET", valueFrom = local.secret_arn["ui/cookie-secret"] },
      ]
      logConfiguration = { logDriver = "awslogs", options = merge(local.log_options, { awslogs-stream-prefix = "ui-init" }) }
    },
    {
      name      = "ui-server"
      image     = local.images.ui
      essential = true
      user      = "root"
      dependsOn = [{ containerName = "ui-init", condition = "SUCCESS" }]
      mountPoints = [
        { sourceVolume = "keys", containerPath = "/opt/athenz/ui/keys" },
        { sourceVolume = "conf", containerPath = "/opt/athenz/ui/conf/ui_server" },
        { sourceVolume = "config", containerPath = "/opt/athenz/ui/src/config" },
      ]
      environment = [for k, v in {
        PORT         = "443"
        UI_CONF_PATH = "/opt/athenz/ui/conf/ui_server"
        # UI サーバー (Node.js) から ZMS / ZTS へ接続する URL (内部 DNS)
        ZMS_SERVER_URL = "${local.zms_internal_url}zms/v1/"
        ZTS_LOGIN_URL  = "${local.zts_internal_url}zts/v1/"
        # ブラウザから ZMS へ直接アクセスする URL (ALB 経由)。ログイン時にユーザートークンを取りに行く
        ZMS_LOGIN_URL       = "https://${var.domain_name}:4443/zms/v1/"
        ZMS_CONNECT_SRC_URL = "https://${var.domain_name}:4443"
        # 自前 CA を信頼させる (ZMS / ZTS の証明書の検証用)
        NODE_EXTRA_CA_CERTS = "/opt/athenz/ui/keys/athenz_ca.pem"
        DEBUG               = "AthenzUI:*"
      } : { name = k, value = v }]
      portMappings     = [{ containerPort = 443, protocol = "tcp" }]
      logConfiguration = { logDriver = "awslogs", options = merge(local.log_options, { awslogs-stream-prefix = "ui" }) }
    },
  ])
}

# --------------------------------------------
# サービス (desired_count = *_count が動かす台数)
# --------------------------------------------
resource "aws_ecs_service" "zms" {
  name            = "${local.name}-zms"
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.zms.arn
  desired_count   = var.zms_count
  launch_type     = "FARGATE"

  enable_execute_command            = true
  health_check_grace_period_seconds = 300

  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.app.id]
    assign_public_ip = true # NAT Gateway なしでイメージを取得するため
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.this["zms"].arn
    container_name   = "zms-server"
    container_port   = 4443
  }

  service_registries {
    registry_arn = aws_service_discovery_service.this["athenz-zms-server"].arn
  }

  depends_on = [aws_lb_listener.this]
}

resource "aws_ecs_service" "zts" {
  name            = "${local.name}-zts"
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.zts.arn
  desired_count   = var.zts_count
  launch_type     = "FARGATE"

  enable_execute_command            = true
  health_check_grace_period_seconds = 600 # ZMS の起動を待つ時間を含む

  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.app.id]
    assign_public_ip = true
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.this["zts"].arn
    container_name   = "zts-server"
    container_port   = 8443
  }

  service_registries {
    registry_arn = aws_service_discovery_service.this["athenz-zts-server"].arn
  }

  depends_on = [aws_lb_listener.this, aws_ecs_service.zms]
}

resource "aws_ecs_service" "ui" {
  name            = "${local.name}-ui"
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.ui.arn
  desired_count   = var.ui_count
  launch_type     = "FARGATE"

  enable_execute_command            = true
  health_check_grace_period_seconds = 120

  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.app.id]
    assign_public_ip = true
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.this["ui"].arn
    container_name   = "ui-server"
    container_port   = 443
  }

  depends_on = [aws_lb_listener.this, aws_ecs_service.zms]
}
