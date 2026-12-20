# アプリ⑤ クライアントクレデンシャルズ

クライアントが、クライアントクレデンシャルズ（RFC 6749 §4.4）のトークンリクエストを、private_key_jwt で認証して送るアプリです。
資料の「Examples of Client Impersonation」の Example 2（Client Credentials Grant）が題材にしている正規の流れを動かします。
資料が述べる攻撃の部分は実装していません。
6 つのアプリの全体と、共通の準備は、リポジトリの [README](../../README.md) にあります。

## 何をしているか

| 参加者 | パッケージ | URL | すること |
|---|---|---|---|
| クライアント | [`client/`](./client/) | `http://localhost:4501` | `jwks_uri`（`/jwks.json`）で公開鍵を公開し、流れを一度動かす |
| 認可サーバー | [`authorization-server/`](./authorization-server/) | `http://localhost:4502` | CLI が生成した OP（クライアントクレデンシャルズは既定で入る。`--scope api:read` でスコープを足した）。起動時に、クライアント `app5-client`（`client_credentials`、スコープ `api:read`、private_key_jwt）を登録する |

流れは、次の 2 つの区切りで進みます（記録の図の見出しと同じです）。

1. **認可サーバーのメタデータを読む**：`/.well-known/openid-configuration` から、`token_endpoint` を読みます。
2. **アクセストークンを受け取る（クライアントクレデンシャルズ）**：`scope` を `api:read` にし、`client_assertion` の `aud` を、メタデータの `token_endpoint`（`http://localhost:4502/token`）にして送ります。認可サーバーは、クライアントの `jwks_uri` から公開鍵を取って署名とクレームを確かめ、クライアント自身のためのアクセストークン（`sub` は `app5-client`）を発行します。クライアントは、アクセストークンの `sub` が自分の `client_id` であることを確かめます。

## シーケンス図

```mermaid
sequenceDiagram
    autonumber
    participant Client as クライアント（4501）
    participant AS as 認可サーバー（4502）
    Note over AS: 起動時に app5-client（client_credentials、api:read、private_key_jwt）を登録する
    Client->>AS: GET /.well-known/openid-configuration
    AS-->>Client: token_endpoint ほか
    Note over Client: client_assertion に署名する（iss と sub は app5-client、aud は /token の URL）
    Client->>AS: POST /token（client_credentials、scope api:read、client_assertion）
    AS->>Client: GET /jwks.json
    Client-->>AS: JWK Set（クライアントの公開鍵）
    Note over AS: 署名とクレームを確かめて、クライアントを認証する
    AS-->>Client: 200 access_token（sub は app5-client）
```

## 動かし方

`audience-injection-via-jwt/` で実行します。

```bash
npm run app5
```

期待どおりなら、端末の最後に ✔ を表示して終了コード 0 で終わり、`traces/app5.html` に記録を書き出します。
次は端末の出力の例で、サーバーの起動の行を除いたものです（`kid` や `jti` は動かすたびに変わります）。

```text
[client] == アプリ⑤ クライアントクレデンシャルズ（private_key_jwt） ==
[client] 資料「Examples of Client Impersonation」Example 2（Client Credentials Grant）の正規の流れ
[client] 期待: トークンエンドポイントが client_assertion を受け付けて、クライアント自身のアクセストークン（sub は client_id）を発行する
[client] -- 1. 認可サーバーのメタデータを読む --
[as] GET /.well-known/openid-configuration（クライアントから） → 200 認可サーバーのメタデータ
[client] メタデータを読んだ: token_endpoint http://localhost:4502/token
[client] -- 2. アクセストークンを受け取る（クライアントクレデンシャルズ） --
[as] POST /token（client_credentials）（クライアントから）
[as]   client_assertion を受け取った（署名はまだ確かめていない）: alg RS256、kid -I9XkHBK-C9STMx1ZKGkRpa3toeTLeJdlQOS04t5JuA、iss app5-client、sub app5-client、aud http://localhost:4502/token、jti 90c4b5d1...、59 秒後に切れる
[as]   /token では、client_assertion の aud に http://localhost:4502/token か http://localhost:4502 があることを求める
[client] GET /jwks.json（認可サーバーから） → 200 JWK Set（鍵 1 個）
[as]   client_assertion の署名とクレームを確かめて、クライアント app5-client を認証した
[as]   → 200 access_token
[client] アクセストークンを受け取った: sub app5-client、aud http://localhost:4502、scope api:read、3599 秒後に切れる
[client] → ✔ 期待どおり: トークンエンドポイントが client_assertion を受け付けて、アクセストークンを発行した（sub app5-client、scope api:read）
```

## 記録で見るところ

`npm run trace` で起動したサーバーの `http://localhost:4000/app5.html` か、`traces/app5.html` を開きます。

- **`POST /token` のリクエスト**：フォームの `grant_type` に説明が添えられ、`client_assertion` を復号した表の `aud` の行に印が付きます。`aud` は、宛先の URL と、メタデータの `token_endpoint` と同じ値です。
- **`GET /jwks.json`**：認可サーバーからクライアントへの矢印です。認可サーバーが、トークンリクエストを処理する途中で、クライアントの公開鍵を取りに行ったところです。
- **`200 access_token` の応答**：本文のアクセストークンを復号した表で、`sub` が `app5-client`、`scope` が `api:read` であることがわかります。認可サーバーのメモには、`/token` が `aud` に求める値と、クライアントを認証したことが出ます。
