# OpenFGA を試す

OpenFGA をローカル (Docker Compose) と AWS (EC2 1 台) で動かすための構成です。

```
openfga/
├── local/
│   ├── docker-compose.yml   # OpenFGA + PostgreSQL (+ CLI 用の fga サービス)
│   ├── store.fga.yaml       # サンプルの認可モデル・タプル・テスト
│   └── setup.sh             # 起動してサンプルストアを取り込む
└── cloud/
    ├── main.tf / variables.tf / outputs.tf   # EC2 + セキュリティグループ (Terraform)
    ├── terraform.tfvars.example
    └── bootstrap.sh         # EC2 上で Docker を入れて setup.sh を実行する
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

前提: Terraform 1.5 以上、AWS CLI (認証済みプロファイル)

```bash
cd openfga/cloud
cp terraform.tfvars.example terraform.tfvars   # allowed_cidr と preshared_key を埋める
terraform init
terraform apply
```

作られるもの:

- EC2 (Ubuntu 24.04, デフォルト `t3.small`) 1 台。デフォルト VPC に配置
- セキュリティグループ (`allowed_cidr` から 8080/8081 のみ許可)
- SSM Session Manager 用の IAM ロール (SSH 鍵なしでログインできる)

EC2 は起動時にこのリポジトリを clone し、`cloud/bootstrap.sh` で Docker のインストールと `local/setup.sh` の実行を行います。
クラウドでは API を事前共有キー認証 (`preshared_key`) にし、Playground は無効にしています。

`terraform apply` 完了後、5 分ほど待ってから出力された `openfga_api_url` にアクセスします。

```bash
curl -s -H "Authorization: Bearer <preshared_key>" http://<IP>:8080/stores
```

進捗を見たい場合は出力された `ssm_session_command` でログインして確認できます。

```bash
sudo tail -f /var/log/cloud-init-output.log
sudo docker ps
```

片付けは `terraform destroy` です。

## 注意

- 検証用の構成です。API は平文 HTTP なので、`allowed_cidr` は必ず自分の IP に絞ってください。
- Terraform はデフォルト VPC がある前提です (リージョンに無い場合は `aws ec2 create-default-vpc` で作れます)。
- `preshared_key` は EC2 の user_data に埋め込まれるため、EC2 の設定を読める人には見えます。検証が終わったら `terraform destroy` してください。
- EC2 では `repo_branch` のブランチにある `openfga/` を使います。ローカルで変更した内容を反映するには push が必要です。
