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
└── cloud/
    ├── main.tf / variables.tf / outputs.tf   # EC2 + セキュリティグループ (Terraform)
    ├── terraform.tfvars.example
    └── bootstrap.sh             # EC2 上で Docker を入れて local/setup.sh を実行する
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

前提: Terraform 1.5 以上、AWS CLI (認証済みプロファイル)

```bash
cd athenz/cloud
cp terraform.tfvars.example terraform.tfvars   # allowed_cidr を埋める
terraform init
terraform apply
```

作られるもの:

- EC2 (Ubuntu 24.04, デフォルト `t3.large`) 1 台。デフォルト VPC に配置
- セキュリティグループ (`allowed_cidr` から 443 / 4443 / 8443 のみ許可)
- SSM Session Manager 用の IAM ロール (SSH 鍵なしでログインできる)

EC2 は起動時にこのリポジトリを clone し、`cloud/bootstrap.sh` で Docker のインストールと `local/setup.sh` の実行を行います。
パブリック IP は証明書の SAN と UI のログイン先 URL に自動で設定されます。

`terraform apply` 完了後、10 分ほど待ってから、出力された `zms_status_url` を開いて証明書の警告を許可し、`athenz_ui_url` で UI を開きます (admin / admin)。

進捗を見たい場合は出力された `ssm_session_command` でログインして確認できます。

```bash
sudo tail -f /var/log/cloud-init-output.log
sudo docker ps
```

片付けは `terraform destroy` です。

## 注意

- 検証用の構成です。誰でも「ユーザー名 == パスワード」でログインできるので、`allowed_cidr` は必ず自分の IP に絞ってください。
- 上流の docker セットアップとの主な違い: 認証をクライアント証明書ではなくユーザートークンで行う、CA を 2 つ (サーバー用 / ZTS 発行用) に絞る、ログを標準出力に出す、コンテナを root で起動する。
- Terraform はデフォルト VPC がある前提です (リージョンに無い場合は `aws ec2 create-default-vpc` で作れます)。
- EC2 では `repo_branch` のブランチにある `athenz/` を使います。ローカルで変更した内容を反映するには push が必要です。
