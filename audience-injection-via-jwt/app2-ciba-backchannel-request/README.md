# アプリ② CIBA のバックチャネル認証リクエスト

クライアントが、CIBA（OpenID Connect Client-Initiated Backchannel Authentication Flow - Core 1.0）のバックチャネル認証エンドポイントに、private_key_jwt で認証した認証リクエストを送るアプリです。
資料の「Attacker Obtaining Private Key JWTs」の Example 2（Client-Initiated Backchannel Authentication Flow）が前提にしている正規の流れを動かします。
資料が述べる攻撃の部分は実装していません。
6 つのアプリの全体と、共通の準備は、リポジトリの [README](../../README.md) にあります。

## 何をしているか

| 参加者 | パッケージ | URL | すること |
|---|---|---|---|
| クライアント | [`client/`](./client/) | `http://localhost:4201` | `jwks_uri`（`/jwks.json`）で公開鍵を公開し、流れを一度動かす |
| 認可サーバー | [`authorization-server/`](./authorization-server/) | `http://localhost:4202` | CLI が生成した OP（`--enable ciba`）。起動時に、クライアント `app2-client`（poll モード、private_key_jwt）と、開発用ユーザー（`testuser` と `otheruser`）を登録する |

流れは、次の 2 つの区切りで進みます（記録の図の見出しと同じです）。

1. **認可サーバーのメタデータを読む**：`/.well-known/openid-configuration` から、`backchannel_authentication_endpoint` を読みます。
2. **バックチャネル認証リクエストを送る**：`scope` を `openid`、`login_hint` を `testuser` にして、ユーザーの認証を求めます（CIBA Core 1.0 §7.1）。`client_assertion` の `aud` は、メタデータの `backchannel_authentication_endpoint`（`http://localhost:4202/backchannel_authentication`）にします。認可サーバーは、クライアントの `jwks_uri` から公開鍵を取って署名とクレームを確かめ、`auth_req_id` を返します。

アプリ②は、`auth_req_id` を受け取ったところで終わります。
ユーザーが認証デバイスで承認し、クライアントが `auth_req_id` でトークンを受け取るまでの流れは、アプリ⑥で動かします。

## シーケンス図

```mermaid
sequenceDiagram
    autonumber
    participant Client as クライアント（4201）
    participant AS as 認可サーバー（4202）
    Note over AS: 起動時に app2-client（poll モード、private_key_jwt）と testuser を登録する
    Client->>AS: GET /.well-known/openid-configuration
    AS-->>Client: backchannel_authentication_endpoint ほか
    Note over Client: client_assertion に署名する（iss と sub は app2-client、aud は /backchannel_authentication の URL）
    Client->>AS: POST /backchannel_authentication（scope、login_hint、client_assertion）
    AS->>Client: GET /jwks.json
    Client-->>AS: JWK Set（クライアントの公開鍵）
    Note over AS: 署名とクレームを確かめて、クライアントを認証する
    AS-->>Client: 200 auth_req_id、expires_in、interval
```

## 動かし方

`audience-injection-via-jwt/` で実行します。

```bash
npm run app2
```

期待どおりなら、端末の最後に ✔ を表示して終了コード 0 で終わり、`traces/app2.html` に記録を書き出します。
次は端末の出力の例で、サーバーの起動の行を除いたものです（`auth_req_id` や `kid` は動かすたびに変わります）。

```text
[client] == アプリ② CIBA のバックチャネル認証リクエスト（private_key_jwt） ==
[client] 資料「Attacker Obtaining Private Key JWTs」Example 2（Client-Initiated Backchannel Authentication Flow）の正規の流れ
[client] 期待: バックチャネル認証エンドポイントが client_assertion を受け付けて auth_req_id を返す
[client] -- 1. 認可サーバーのメタデータを読む --
[as] GET /.well-known/openid-configuration（クライアントから） → 200 認可サーバーのメタデータ
[client] メタデータを読んだ: backchannel_authentication_endpoint http://localhost:4202/backchannel_authentication
[client] -- 2. バックチャネル認証リクエストを送る --
[as] POST /backchannel_authentication（クライアントから）
[as]   client_assertion を受け取った（署名はまだ確かめていない）: alg RS256、kid YPtFtPt4BjVos96k6usuVwK0VvpPySf1Xg7mVTh4Ka0、iss app2-client、sub app2-client、aud http://localhost:4202/backchannel_authentication、jti 15b760c8...、59 秒後に切れる
[as]   /backchannel_authentication では、client_assertion の aud に http://localhost:4202/backchannel_authentication か http://localhost:4202 があることを求める
[client] GET /jwks.json（認可サーバーから） → 200 JWK Set（鍵 1 個）
[as]   client_assertion の署名とクレームを確かめて、クライアント app2-client を認証した
[as]   → 200 auth_req_id
[client] auth_req_id を受け取った（120 秒有効。トークンを取りに行く間隔は 5 秒）
[client] → ✔ 期待どおり: バックチャネル認証エンドポイントが 200 で auth_req_id（JzX8MSQJDhBEOChUvpKn8h4owKsopAASTfiC4PdtWXI）を返した。この後は、ユーザーが認証デバイスで承認し、クライアントが auth_req_id でトークンを取りに行く（アプリ⑥）
```

## 記録で見るところ

`npm run trace` で起動したサーバーの `http://localhost:4000/app2.html` か、`traces/app2.html` を開きます。

- **起動時の設定**：最初の一歩です。認可サーバーが登録したクライアント（`grant_types` は CIBA、poll モード、`token_endpoint_auth_method` は `private_key_jwt`）が出ます。
- **`POST /backchannel_authentication` のリクエスト**：フォームの `client_assertion` を復号した表の `aud` の行に印が付き、宛先の URL と、メタデータの `backchannel_authentication_endpoint` と同じ値であることが添えられます。
- **`GET /jwks.json`**：認可サーバーからクライアントへの矢印です。認可サーバーが、認証リクエストを処理する途中で、クライアントの公開鍵を取りに行ったところです。
- **`200 auth_req_id` の応答**：認可サーバーのメモに、`/backchannel_authentication` が `aud` に求める値と、クライアントを認証したことが出ます。本文には、`auth_req_id` の有効期間（`expires_in`）と、トークンを取りに来る間隔（`interval`）があります。
