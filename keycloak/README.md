# Keycloak を試す

Keycloak をローカル (Docker Compose) と AWS (EC2 1 台) で動かすための構成です。

```
keycloak/
├── local/
│   ├── docker-compose.yml         # Keycloak + PostgreSQL
│   ├── realm/sample-realm.json    # 起動時に取り込まれるサンプル realm
│   └── setup.sh                   # 起動して使えるようになるまで待つ
└── cloud/
    ├── main.tf / variables.tf / outputs.tf   # EC2 + セキュリティグループ (Terraform)
    ├── terraform.tfvars.example
    ├── bootstrap.sh               # EC2 上で Docker を入れて compose を起動する
    └── docker-compose.https.yml   # EC2 用に自己署名証明書で HTTPS を有効にする上書き設定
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

前提: Terraform 1.5 以上、AWS CLI (認証済みプロファイル)

```bash
cd keycloak/cloud
cp terraform.tfvars.example terraform.tfvars   # allowed_cidr と admin_password を埋める
terraform init
terraform apply
```

作られるもの:

- EC2 (Ubuntu 24.04, デフォルト `t3.small`) 1 台。デフォルト VPC に配置
- セキュリティグループ (`allowed_cidr` から 8443/tcp のみ許可)
- SSM Session Manager 用の IAM ロール (SSH 鍵なしでログインできる)

EC2 は起動時にこのリポジトリを clone し、`cloud/bootstrap.sh` で Docker のインストールと `docker compose up` を行います。
`terraform apply` 完了後、5 分ほど待ってから出力された `keycloak_url` (`https://<IP>:8443/`) を開いてください。
自己署名証明書なのでブラウザの警告が出ます。管理者は `admin` / `admin_password` に設定した値です。

進捗を見たい場合は出力された `ssm_session_command` でログインして確認できます。

```bash
sudo tail -f /var/log/cloud-init-output.log
sudo docker ps
```

片付けは `terraform destroy` です。

## 注意

- 検証用の構成です。`start-dev` (開発モード) で動かしており、本番用の設定ではありません。
- Terraform はデフォルト VPC がある前提です (リージョンに無い場合は `aws ec2 create-default-vpc` で作れます)。
- `admin_password` は EC2 の user_data に埋め込まれるため、EC2 の設定を読める人には見えます。検証が終わったら `terraform destroy` してください。
- EC2 では `repo_branch` のブランチにある `keycloak/` を使います。ローカルで変更した内容を反映するには push が必要です。
