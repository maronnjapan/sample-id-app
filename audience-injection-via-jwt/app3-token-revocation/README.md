# アプリ③ トークンの取り消し

クライアントが、受け取ったアクセストークンを、取り消しエンドポイント（RFC 7009）に private_key_jwt で認証して取り消すアプリです。
資料の「Attacker Obtaining Private Key JWTs」の Example 3（Token Revocation）が前提にしている正規の流れを動かします。
資料が述べる攻撃の部分は実装していません。
6 つのアプリの全体と、共通の準備は、リポジトリの [README](../../README.md) にあります。

## 何をしているか

| 参加者 | パッケージ | URL | すること |
|---|---|---|---|
| クライアント | [`client/`](./client/) | `http://localhost:4301` | `jwks_uri`（`/jwks.json`）で公開鍵を公開し、流れを一度動かす |
| 認可サーバー | [`authorization-server/`](./authorization-server/) | `http://localhost:4302` | CLI が生成した OP（クライアントクレデンシャルズと取り消しは既定で入る。`--scope api:read` でスコープを足した）。起動時に、クライアント `app3-client`（`client_credentials`、スコープ `api:read`、private_key_jwt）を登録する |

流れは、次の 3 つの区切りで進みます（記録の図の見出しと同じです）。

1. **認可サーバーのメタデータを読む**：`/.well-known/openid-configuration` から、`token_endpoint` と `revocation_endpoint` を読みます。
2. **取り消すアクセストークンを受け取る（クライアントクレデンシャルズ）**：`client_assertion` の `aud` を、メタデータの `token_endpoint`（`http://localhost:4302/token`）にして、アクセストークンを求めます。認可サーバーは、このとき初めてクライアントの `jwks_uri` から公開鍵を取ります。
3. **アクセストークンを取り消す**：`token` に受け取ったアクセストークンを、`token_type_hint` に `access_token` を入れて、取り消しエンドポイントに送ります。`client_assertion` は作り直し、`aud` を、メタデータの `revocation_endpoint`（`http://localhost:4302/revoke`）にします。認可サーバーは、2 で取った公開鍵を覚えているので、`jwks_uri` を取りに行かずに署名を確かめ、200 を返します。

## シーケンス図

```mermaid
sequenceDiagram
    autonumber
    participant Client as クライアント（4301）
    participant AS as 認可サーバー（4302）
    Note over AS: 起動時に app3-client（client_credentials、api:read、private_key_jwt）を登録する
    Client->>AS: GET /.well-known/openid-configuration
    AS-->>Client: token_endpoint、revocation_endpoint ほか
    Client->>AS: POST /token（client_credentials、client_assertion の aud は /token の URL）
    AS->>Client: GET /jwks.json
    Client-->>AS: JWK Set（クライアントの公開鍵）
    AS-->>Client: 200 access_token
    Client->>AS: POST /revoke（token、token_type_hint、client_assertion の aud は /revoke の URL）
    Note over AS: 公開鍵は覚えているので、jwks_uri は取りに行かない
    AS-->>Client: 200
```

## 動かし方

`audience-injection-via-jwt/` で実行します。

```bash
npm run app3
```

期待どおりなら、端末の最後に ✔ を表示して終了コード 0 で終わり、`traces/app3.html` に記録を書き出します。
次は端末の出力の例で、サーバーの起動の行を除いたものです（`jti` や `kid` は動かすたびに変わります）。

```text
[client] == アプリ③ トークンの取り消し（private_key_jwt） ==
[client] 資料「Attacker Obtaining Private Key JWTs」Example 3（Token Revocation）の正規の流れ
[client] 期待: トークンエンドポイントがアクセストークンを発行し、取り消しエンドポイントが client_assertion を受け付けて 200 を返す
[client] -- 1. 認可サーバーのメタデータを読む --
[as] GET /.well-known/openid-configuration（クライアントから） → 200 認可サーバーのメタデータ
[client] メタデータを読んだ: token_endpoint http://localhost:4302/token、revocation_endpoint http://localhost:4302/revoke
[client] -- 2. 取り消すアクセストークンを受け取る（クライアントクレデンシャルズ） --
[as] POST /token（client_credentials）（クライアントから）
[as]   client_assertion を受け取った（署名はまだ確かめていない）: alg RS256、kid FzTQVLCiPGd5oQYuzFPaNkP63_7kYSoaFOkNHLa5sVs、iss app3-client、sub app3-client、aud http://localhost:4302/token、jti 9e3132bc...、60 秒後に切れる
[as]   /token では、client_assertion の aud に http://localhost:4302/token か http://localhost:4302 があることを求める
[client] GET /jwks.json（認可サーバーから） → 200 JWK Set（鍵 1 個）
[as]   client_assertion の署名とクレームを確かめて、クライアント app3-client を認証した
[as]   → 200 access_token
[client] アクセストークンを受け取った: sub app3-client、scope api:read、jti aEjjJO3-ca2Xw9dlasLScw、3600 秒後に切れる
[client] -- 3. アクセストークンを取り消す --
[as] POST /revoke（クライアントから）
[as]   client_assertion を受け取った（署名はまだ確かめていない）: alg RS256、kid FzTQVLCiPGd5oQYuzFPaNkP63_7kYSoaFOkNHLa5sVs、iss app3-client、sub app3-client、aud http://localhost:4302/revoke、jti 97888c84...、60 秒後に切れる
[as]   /revoke では、client_assertion の aud に http://localhost:4302/revoke か http://localhost:4302 があることを求める
[as]   client_assertion の署名とクレームを確かめて、クライアント app3-client を認証した
[as]   → 200
[client] 取り消しエンドポイントが 200 を返した
[client] → ✔ 期待どおり: トークンエンドポイントがアクセストークンを発行し、取り消しエンドポイントが client_assertion を受け付けて 200 を返した
```

## 記録で見るところ

`npm run trace` で起動したサーバーの `http://localhost:4000/app3.html` か、`traces/app3.html` を開きます。

- **`POST /token` と `POST /revoke` のリクエスト**：どちらも `client_assertion` を復号した表の `aud` の行に印が付きます。`/token` へは `token_endpoint` と同じ値、`/revoke` へは `revocation_endpoint` と同じ値で、送り先ごとに `aud` が変わることがわかります。
- **`GET /jwks.json`**：`POST /token` の処理の途中に一度だけ出ます。`POST /revoke` の処理では出ません。
- **`200 access_token` の応答**：本文のアクセストークンを復号した表で、`sub` が `app3-client`、`scope` が `api:read` であることがわかります。
- **`POST /revoke` の応答**：本文のない 200 です（RFC 7009 §2.2）。認可サーバーのメモに、`/revoke` が `aud` に求める値と、クライアントを認証したことが出ます。
