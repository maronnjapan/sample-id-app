# Keycloak を試す

Keycloak をローカル (Docker Compose) と AWS (EC2 1 台) で動かすための構成です。

```
keycloak/
├── local/
│   ├── docker-compose.yml         # Keycloak + PostgreSQL
│   ├── realm/sample-realm.json    # 起動時に取り込まれるサンプル realm
│   └── setup.sh                   # 起動して使えるようになるまで待つ
└── cloud/                         # AWS (ECS Fargate + RDS + ALB) の Terraform
    ├── main.tf / network.tf / database.tf / loadbalancer.tf / ecs.tf / secrets.tf
    ├── variables.tf / outputs.tf
    └── terraform.tfvars.example
```

## ローカルで試す

前提: Docker (compose プラグイン込み)、curl

```bash
cd keycloak/local
./setup.sh
```

| 用途 | URL | ユーザー |
| --- | --- | --- |
| 管理コンソール | http://localhost:8080/admin/ | admin / admin |
| サンプル realm のアカウント画面 | http://localhost:8080/realms/sample/account/ | testuser / password |

サンプル realm (`sample`) には次が入っています。

- ユーザー `testuser` (パスワード `password`)
- パブリッククライアント `sample-app` (Authorization Code / パスワードグラント有効、リダイレクト先は `*`)

パスワードグラントでトークンを取ってみる例:

```bash
curl -s http://localhost:8080/realms/sample/protocol/openid-connect/token \
  -d grant_type=password -d client_id=sample-app \
  -d username=testuser -d password=password | jq .
```

管理者パスワードなどを変えたい場合は `local/.env` に書きます (compose の `${...:-デフォルト}` を上書きします)。

```
KEYCLOAK_ADMIN_PASSWORD=xxxx
DB_PASSWORD=xxxx
```

停止は `docker compose down`、DB のデータごと消す場合は `docker compose down -v` です。

## AWS にデプロイする

本番でも使える最小構成です。台数は変数で増やせますが、既定では各 1 台で動かします。

```
ブラウザ → Route53 → ALB (HTTPS / ACM 証明書) → ECS Fargate (Keycloak) → RDS (PostgreSQL)
```

前提: Terraform 1.5 以上、AWS CLI (認証済みプロファイル)、Route53 で管理しているドメイン

```bash
cd keycloak/cloud
cp terraform.tfvars.example terraform.tfvars   # domain_name と hosted_zone_id を埋める
terraform init
terraform apply
```

作られるもの (ファイルごとに分けています):

| ファイル | 内容 |
| --- | --- |
| `network.tf` | VPC (2 AZ)、パブリック / プライベートサブネット、セキュリティグループ |
| `database.tf` | RDS PostgreSQL 17 (暗号化、7 日分のバックアップ)。パスワードは RDS が生成して Secrets Manager に保存 |
| `loadbalancer.tf` | ACM 証明書 (DNS 検証)、ALB (HTTPS 終端、HTTP はリダイレクト)、Route53 の A レコード |
| `ecs.tf` | ECS クラスター、タスク定義 (本番モードの `start`)、サービス、IAM ロール、CloudWatch Logs |
| `secrets.tf` | 管理者パスワードを生成して Parameter Store に保存 |

`terraform apply` 完了後 5 分ほどで `https://<domain_name>/admin/` が開けます。
管理者は `admin`、パスワードは出力された `admin_password_command` で取り出します。

```bash
terraform output -raw admin_password_command | bash
```

### 冗長化するとき

`terraform.tfvars` の数字を変えて `terraform apply` するだけです。

| 変数 | 既定 | 変えると |
| --- | --- | --- |
| `app_count` | 1 | Keycloak のタスク数。2 以上にすると ALB 配下で複数台になり、DB 経由 (jdbc-ping) で自動的にクラスタを組む |
| `db_multi_az` | false | RDS をマルチ AZ にする |
| `db_protect` | false | RDS の削除保護と最終スナップショットを有効にする (本番では true) |
| `app_cpu` / `app_memory` | 1024 / 2048 | タスクのサイズ |
| `db_instance_class` | db.t4g.micro | RDS のサイズ |

### 運用メモ

- ログ: CloudWatch Logs の `/ecs/sample-id-app-keycloak`
- コンテナに入る: 出力された `ecs_exec_command` (ECS Exec)
- サンプル realm はローカル専用です。本番の realm は管理コンソールか Keycloak の Terraform プロバイダーで作ってください
- 片付けは `terraform destroy` (`db_protect = true` の場合は先に false にして apply が必要)

## 注意

- ローカルは `start-dev` (開発モード)、AWS は `start` (本番モード) で動かしています。
- ECS タスクはパブリックサブネットに置いています (NAT Gateway の費用を避けるため)。セキュリティグループで ALB からの通信しか受けませんが、プライベートサブネットに置きたい場合は NAT Gateway を足してください。
- Terraform の state には DB 接続先などが入るので、本番では S3 バックエンド (暗号化) に置いてください。
