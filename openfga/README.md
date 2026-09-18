# OpenFGA を試す

OpenFGA をローカル (Docker Compose) と AWS (EC2 1 台) で動かすための構成です。

```
openfga/
├── local/
│   ├── docker-compose.yml   # OpenFGA + PostgreSQL (+ CLI 用の fga サービス)
│   ├── store.fga.yaml       # サンプルの認可モデル・タプル・テスト
│   └── setup.sh             # 起動してサンプルストアを取り込む
└── cloud/                   # AWS (ECS Fargate + RDS + ALB) の Terraform
    ├── main.tf / network.tf / database.tf / loadbalancer.tf / ecs.tf / secrets.tf
    ├── variables.tf / outputs.tf
    └── terraform.tfvars.example
```

## ローカルで試す

前提: Docker (compose プラグイン込み)、curl、jq

```bash
cd openfga/local
./setup.sh
```

`setup.sh` は OpenFGA を起動したあと、`store.fga.yaml` のモデルとタプルをストア `sample-store` として取り込み、
最後に `user:bob` が `document:roadmap` を閲覧できるかを check します。

| 用途 | URL |
| --- | --- |
| HTTP API | http://localhost:8080 |
| Playground (ブラウザ UI) | http://localhost:3000/playground |

### CLI (fga コマンド) を使う

`fga` サービスとして OpenFGA CLI を用意しているので、`docker compose run --rm fga ...` で使えます。

```bash
# ストア一覧
docker compose run --rm fga store list

# check / list-objects (STORE_ID は setup.sh の出力か store list で確認)
docker compose run --rm fga query check --store-id <STORE_ID> user:carol viewer document:roadmap
docker compose run --rm fga query list-objects --store-id <STORE_ID> user:carol viewer document

# タプルを追加
docker compose run --rm fga tuple write --store-id <STORE_ID> user:dave viewer document:roadmap

# store.fga.yaml のテストを実行 (サーバー不要。CLI 内蔵の OpenFGA で動く)
docker compose run --rm fga model test --tests store.fga.yaml
```

curl で直接 API を叩く例:

```bash
curl -s http://localhost:8080/stores/<STORE_ID>/check \
  -H 'Content-Type: application/json' \
  -d '{"tuple_key":{"user":"user:carol","relation":"viewer","object":"document:roadmap"}}'
```

停止は `docker compose down`、DB のデータごと消す場合は `docker compose down -v` です。

## AWS にデプロイする

本番でも使える最小構成です。台数は変数で増やせますが、既定では各 1 台で動かします。

```
クライアント → Route53 → ALB (HTTPS / ACM 証明書) → ECS Fargate (OpenFGA) → RDS (PostgreSQL)
```

前提: Terraform 1.5 以上、AWS CLI (認証済みプロファイル)、Route53 で管理しているドメイン

```bash
cd openfga/cloud
cp terraform.tfvars.example terraform.tfvars   # domain_name, hosted_zone_id, allowed_cidr を埋める
terraform init
terraform apply
```

作られるもの (ファイルごとに分けています):

| ファイル | 内容 |
| --- | --- |
| `network.tf` | VPC (2 AZ)、パブリック / プライベートサブネット、セキュリティグループ |
| `database.tf` | RDS PostgreSQL 17 (暗号化、7 日分のバックアップ)。パスワードは RDS が生成して Secrets Manager に保存 |
| `loadbalancer.tf` | ACM 証明書 (DNS 検証)、ALB (HTTPS 終端)、Route53 の A レコード |
| `ecs.tf` | ECS クラスター、タスク定義 (`migrate` → `run` の順に起動)、サービス、IAM ロール、CloudWatch Logs |
| `secrets.tf` | API の事前共有キーを生成して Parameter Store に保存 |

API は事前共有キー認証 (`Authorization: Bearer <キー>`) で、Playground は無効です。

```bash
KEY=$(terraform output -raw preshared_key_command | bash)
curl -s -H "Authorization: Bearer $KEY" https://<domain_name>/stores

# ローカルと同じ store.fga.yaml を取り込む (fga CLI はローカルの compose のものを流用)
cd ../local
docker compose run --rm -e FGA_API_URL=https://<domain_name> -e FGA_API_TOKEN="$KEY" fga store import --file store.fga.yaml
```

### 冗長化するとき

`terraform.tfvars` の数字を変えて `terraform apply` するだけです。

| 変数 | 既定 | 変えると |
| --- | --- | --- |
| `app_count` | 1 | OpenFGA のタスク数 (ステートレスなので増やすだけでよい) |
| `db_multi_az` | false | RDS をマルチ AZ にする |
| `db_protect` | false | RDS の削除保護と最終スナップショットを有効にする (本番では true) |
| `app_cpu` / `app_memory` | 512 / 1024 | タスクのサイズ |
| `db_instance_class` | db.t4g.micro | RDS のサイズ |

### 運用メモ

- ログ: CloudWatch Logs の `/ecs/sample-id-app-openfga`
- 片付けは `terraform destroy` (`db_protect = true` の場合は先に false にして apply が必要)

## 注意

- ECS タスクはパブリックサブネットに置いています (NAT Gateway の費用を避けるため)。セキュリティグループで ALB からの通信しか受けませんが、プライベートサブネットに置きたい場合は NAT Gateway を足してください。
- gRPC (8081) は公開していません。必要なら ALB の gRPC 対応リスナーを追加してください。
- Terraform の state には DB 接続先などが入るので、本番では S3 バックエンド (暗号化) に置いてください。
