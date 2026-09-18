# Athenz を試す

Athenz (ZMS / ZTS / UI) をローカル (Docker Compose) と AWS (EC2 1 台) で動かすための構成です。
公式の docker 向けセットアップ (https://github.com/AthenZ/athenz/tree/master/docker) を、検証用に読みやすく組み直したものです。

| コンポーネント | 役割 | ポート |
| --- | --- | --- |
| ZMS | ドメイン / ロール / ポリシーを管理するサーバー (認可の正本) | 4443 |
| ZTS | ZMS のデータをもとにロールトークン・アクセストークン・証明書を発行するサーバー | 8443 |
| UI | ブラウザから ZMS を操作する画面 | 443 |

```
athenz/
├── local/
│   ├── docker-compose.yml       # ZMS + ZTS + UI + それぞれの MariaDB (+ セットアップ用の cli サービス)
│   ├── setup.sh                 # 証明書作成 → ZMS 起動 → サービス登録 → ZTS/UI 起動 を一括で行う
│   ├── scripts/
│   │   ├── generate-certs.sh    # 自己署名 CA / 証明書 / 署名鍵 / Java キーストアを generated/ に作る
│   │   └── bootstrap-zms.sh     # ZMS に ZTS / UI のサービスと検証用ドメインを登録する
│   ├── zms/conf/                # ZMS の設定 (zms.properties, athenz.properties など)
│   ├── zts/conf/                # ZTS の設定
│   ├── ui/                      # UI の設定 (ユーザー一覧、設定上書き)
│   └── generated/               # setup.sh が作る証明書や鍵 (git 管理外)
└── cloud/                       # AWS (ECS Fargate + RDS + ALB) の Terraform
    ├── main.tf / network.tf / database.tf / pki.tf / secrets.tf / loadbalancer.tf / ecs.tf
    ├── variables.tf / outputs.tf / terraform.tfvars.example
    └── scripts/                 # init コンテナ用 (zms-init.sh, zts-init.sh, ui-init.sh, zms-bootstrap.sh)
```

## ローカルで試す

前提: Docker (compose プラグイン込み)、curl

```bash
cd athenz/local
./setup.sh
```

`setup.sh` は次のことを行います (初回はイメージの取得もあるので数分かかります)。

1. `scripts/generate-certs.sh` を `athenz-setup-env` コンテナ内で実行し、`generated/` に証明書や鍵を作る
2. ZMS (と MariaDB) を起動し、応答するまで待つ
3. `scripts/bootstrap-zms.sh` で ZMS に ZTS のサービス `sys.auth.zts`、UI 用のドメイン `athenz` とサービス `athenz.ui-server`、検証用のドメイン `sample` を登録する
4. ZTS と UI を起動する

| 用途 | URL | ユーザー |
| --- | --- | --- |
| UI | https://localhost/ | admin / admin |
| ZMS ステータス | https://localhost:4443/zms/v1/status | - |
| ZTS ステータス | https://localhost:8443/zts/v1/status | - |

すべて自己署名証明書なのでブラウザの警告が出ます。
UI のログインではブラウザから ZMS (4443) に直接アクセスするため、**先に https://localhost:4443/zms/v1/status を開いて警告を許可**してから UI を開いてください。

### 認証について

ZMS には検証用の `TestUserAuthority` を設定しており、Basic 認証で「ユーザー名 == パスワード」なら誰でもログインできます。
`admin` はシステム管理者 (`zms.properties` の `athenz.zms.domain_admin=user.admin`) です。
他のユーザー (例: `alice` / `alice`) でもログインでき、ロールのメンバーに `user.alice` として追加できます。

### API を curl で叩く

まず管理者のユーザートークンを取得し、以降は `Athenz-Principal-Auth` ヘッダーに付けます。

```bash
CA=generated/ca/athenz_ca.pem
TOKEN=$(curl -s --cacert $CA -u admin:admin https://localhost:4443/zms/v1/user/_self_/token | jq -r .token)

# ドメイン一覧
curl -s --cacert $CA -H "Athenz-Principal-Auth: $TOKEN" https://localhost:4443/zms/v1/domain | jq .

# sample ドメインにロール readers (メンバー user.alice) を作る
curl -s --cacert $CA -H "Athenz-Principal-Auth: $TOKEN" -H 'Content-Type: application/json' \
  -X PUT https://localhost:4443/zms/v1/domain/sample/role/readers \
  -d '{"name":"sample:role.readers","roleMembers":[{"memberName":"user.alice"}]}'

# readers に document への read を許可するポリシーを作る
curl -s --cacert $CA -H "Athenz-Principal-Auth: $TOKEN" -H 'Content-Type: application/json' \
  -X PUT https://localhost:4443/zms/v1/domain/sample/policy/readers \
  -d '{"name":"sample:policy.readers","assertions":[{"role":"sample:role.readers","resource":"sample:document","action":"read","effect":"ALLOW"}]}'

# user.alice が sample:document を read できるか (granted: true になる)
curl -s --cacert $CA -H "Athenz-Principal-Auth: $TOKEN" \
  "https://localhost:4443/zms/v1/access/read/sample:document?principal=user.alice"
```

ZTS からロールトークンを取る例 (ZTS は 5 秒おきに ZMS の変更を取り込むので、少し待ってから):

```bash
ALICE_TOKEN=$(curl -s --cacert $CA -u alice:alice https://localhost:4443/zms/v1/user/_self_/token | jq -r .token)
curl -s --cacert $CA -H "Athenz-Principal-Auth: $ALICE_TOKEN" \
  "https://localhost:8443/zts/v1/domain/sample/token?role=readers" | jq .
```

`zms-cli` を使いたい場合は `cli` サービスから実行できます (パスワードを聞かれたらユーザー名と同じものを入力)。

```bash
docker compose run --rm cli zms-cli -z https://athenz-zms-server:4443/zms/v1 -c generated/ca/athenz_ca.pem -i user.admin -d sample show-domain
```

### 停止 / 初期化

```bash
docker compose down                          # 停止 (DB のデータと generated/ は残る)
docker compose down -v && rm -rf generated   # DB のデータと証明書も消して最初からやり直す
```

ログは `docker compose logs -f athenz-zms-server` のように見られます。

## AWS にデプロイする

本番でも使える最小構成です。台数は変数で増やせますが、既定では各 1 台で動かします。

```
ブラウザ / クライアント → Route53 → ALB (HTTPS / ACM 証明書)
    ├─ :443  → ECS Fargate (UI)
    ├─ :4443 → ECS Fargate (ZMS) → RDS (MariaDB, zms_server)
    └─ :8443 → ECS Fargate (ZTS) → RDS (MariaDB, zts_store)
ZTS / UI → ZMS の内部通信は Cloud Map の DNS (athenz-zms-server.athenz.local) と自前 CA の証明書で TLS
```

前提: Terraform 1.5 以上、AWS CLI (認証済みプロファイル)、Route53 で管理しているドメイン

```bash
cd athenz/cloud
cp terraform.tfvars.example terraform.tfvars   # domain_name, hosted_zone_id, allowed_cidr を埋める
terraform init
terraform apply
```

作られるもの (ファイルごとに分けています):

| ファイル | 内容 |
| --- | --- |
| `network.tf` | VPC (2 AZ)、パブリック / プライベートサブネット、セキュリティグループ |
| `database.tf` | RDS MariaDB 11.4 (暗号化、7 日分のバックアップ)。ZMS 用と ZTS 用の 2 つの DB を 1 インスタンスに置く |
| `pki.tf` | 自前 CA と各サーバーの証明書・署名鍵 (Terraform の tls プロバイダーで生成) |
| `secrets.tf` | 秘密鍵とパスワードを Parameter Store (SecureString) に保存 |
| `loadbalancer.tf` | ACM 証明書、ALB (443 / 4443 / 8443 を UI / ZMS / ZTS へ振り分け)、Route53 の A レコード |
| `ecs.tf` | ECS クラスター、Cloud Map、タスク定義 3 つ、サービス 3 つ、IAM ロール、CloudWatch Logs |
| `scripts/` | タスク起動時に動く init コンテナ用のスクリプト |

タスクは「init コンテナが設定ファイルとキーストアを組み立て、サーバー本体がそれを読む」形にしています。
ローカルの `local/*/conf` と同じ設定ファイルを Terraform の `file()` で渡しているので、設定の実体は 1 か所です。

| タスク | コンテナ | 役割 |
| --- | --- | --- |
| ZMS | `zms-schema` | RDS にスキーマを作る (`CREATE TABLE IF NOT EXISTS` なので毎回実行) |
| | `zms-init` | Parameter Store の鍵と設定ファイルから Java キーストアを組み立てる |
| | `zms-server` | ZMS 本体 |
| | `zms-bootstrap` | ZMS 起動後に ZTS / UI のサービスと検証用ドメインを登録して終了 (ローカルの `bootstrap-zms.sh` と同じ内容) |
| ZTS | `zts-schema` / `zts-init` / `zts-server` | 同上。`zts-init` は ZMS が応答するまで待ってから終了する |
| UI | `ui-init` / `ui-server` | 鍵と `athenz.conf` を書き出してから UI を起動 |

`terraform apply` 完了後 10 分ほどで `https://<domain_name>/` が開けます (admin / admin)。
証明書は ACM の正規のものなので、ローカルのような警告の許可は不要です。

```bash
# 動作確認 (ローカルの curl 例と同じ API。CA の指定は不要)
TOKEN=$(curl -s -u admin:admin https://<domain_name>:4443/zms/v1/user/_self_/token | jq -r .token)
curl -s -H "Athenz-Principal-Auth: $TOKEN" https://<domain_name>:4443/zms/v1/domain | jq .
```

### 冗長化するとき

`terraform.tfvars` の数字を変えて `terraform apply` するだけです。

| 変数 | 既定 | 変えると |
| --- | --- | --- |
| `zms_count` / `zts_count` / `ui_count` | 1 | 各サービスのタスク数。同じ RDS と同じ署名鍵を使うので、増やすだけで ALB 配下で複数台になる |
| `db_multi_az` | false | RDS をマルチ AZ にする |
| `db_protect` | false | RDS の削除保護と最終スナップショットを有効にする (本番では true) |
| `java_task_cpu` / `java_task_memory` | 1024 / 2048 | ZMS / ZTS タスクのサイズ |
| `ui_task_cpu` / `ui_task_memory` | 512 / 1024 | UI タスクのサイズ |
| `db_instance_class` | db.t4g.micro | RDS のサイズ |

### 運用メモ

- ログ: 出力された `logs_command` (CloudWatch Logs の `/ecs/sample-id-app-athenz`。コンテナごとにストリームが分かれる)
- コンテナに入る: 出力された `ecs_exec_command` (ECS Exec)
- 証明書の更新: 内部用の証明書は 1 年有効です。`terraform taint` などで `tls_locally_signed_cert` を作り直して apply すると、タスクが入れ替わって新しい証明書になります
- 片付けは `terraform destroy` (`db_protect = true` の場合は先に false にして apply が必要)

## 注意

- ユーザー認証は検証用の `TestUserAuthority` (ユーザー名 == パスワード) のままです。インフラは本番相当ですが、本番で使うには `zms.properties` の `athenz.zms.user_authority_class` を自組織の ID 基盤に合わせた Authority に差し替える必要があります。それまでは `allowed_cidr` を必ず絞ってください。
- 外部からの TLS は ALB で終端するため、外部クライアントからのクライアント証明書 (mTLS) 認証は通りません。VPC 内のサービスは Cloud Map の内部 DNS 経由で mTLS を使えます。
- 上流の docker セットアップとの主な違い: 認証をクライアント証明書ではなくユーザートークンで行う、CA を 2 つ (サーバー用 / ZTS 発行用) に絞る、ログを標準出力に出す、コンテナを root で起動する。
- ECS タスクはパブリックサブネットに置いています (NAT Gateway の費用を避けるため)。セキュリティグループで ALB と他タスクからの通信しか受けませんが、プライベートサブネットに置きたい場合は NAT Gateway を足してください。
- Terraform の state には自前 CA の秘密鍵が入ります。本番では S3 バックエンド (暗号化) に置いてください。
