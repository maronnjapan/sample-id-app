# アプリ⑥ CIBA の poll モード

CIBA（OpenID Connect Client-Initiated Backchannel Authentication Flow - Core 1.0）の poll モードで、ユーザーが認証デバイスで承認し、クライアントがトークンを受け取るアプリです。
クライアントは、バックチャネル認証エンドポイントとトークンエンドポイントで、private_key_jwt で認証します。
資料の「Examples of Client Impersonation」の Example 3（Client-Initiated Backchannel Authentication Flow）が題材にしている正規の流れを動かします。
資料が述べる攻撃の部分は実装していません。
6 つのアプリの全体と、共通の準備は、リポジトリの [README](../../README.md) にあります。

## 何をしているか

| 参加者 | パッケージ | URL | すること |
|---|---|---|---|
| クライアント | [`client/`](./client/) | `http://localhost:4601` | 認証を求め、ユーザーの承認を待ってトークンを受け取る（CIBA の consumption device）。`jwks_uri`（`/jwks.json`）で公開鍵を公開する |
| 認可サーバー | [`authorization-server/`](./authorization-server/) | `http://localhost:4602` | CLI が生成した OP（`--enable ciba`）。認証デバイスの画面（`/ciba`）も出す。起動時に、クライアント `app6-client`（poll モード、private_key_jwt）と、開発用ユーザー（`testuser` と `otheruser`）を登録する |
| 認証デバイス（ユーザー） | [`client/`](./client/) の `src/user-agent.ts` | なし | ユーザーの操作を自動にしたブラウザ。認可サーバーの `/ciba` を開いてログインし、リクエストを承認する |

流れは、次の 5 つの区切りで進みます（記録の図の見出しと同じです）。

1. **クライアントが、認可サーバーのメタデータを読む**：`backchannel_authentication_endpoint`、`token_endpoint`、`jwks_uri` を読みます。
2. **クライアントが、バックチャネル認証リクエストを送る**：`login_hint` を `testuser` に、`binding_message` を `APP6-` に 4 桁の数を付けた値にして、ユーザーの認証を求めます。`client_assertion` の `aud` は、メタデータの `backchannel_authentication_endpoint`（`http://localhost:4602/backchannel_authentication`）です。認可サーバーは `auth_req_id` と、トークンを取りに来る間隔（`interval`、5 秒）を返します。
3. **クライアントが、トークンを取りに行く（ユーザーはまだ承認していない）**：`interval` 秒待ってから、`grant_type` を `urn:openid:params:grant-type:ciba` に、`auth_req_id` を受け取った値にして、トークンエンドポイントに送ります。`client_assertion` は作り直し、`aud` を、メタデータの `token_endpoint`（`http://localhost:4602/token`）にします。ユーザーがまだ承認していないので、認可サーバーは 400 の `authorization_pending` を返します（CIBA Core 1.0 §11）。
4. **ユーザーが、認証デバイスで承認する**：認証デバイスが `/ciba` を開くとログイン画面が返り、`testuser` / `password` でログインすると、承認を待つリクエストの一覧が返ります。一覧に出ている `binding_message` が、クライアントが送った値と同じことを確かめて、「Approve」を押します。
5. **クライアントが、もう一度トークンを取りに行く**：また `interval` 秒待ってから、同じ `auth_req_id` で、`client_assertion` を作り直して送ります。今度は ID トークンとアクセストークンが返り、クライアントは ID トークンの署名を認可サーバーの公開鍵で確かめ、`iss`、`aud`、`exp` も確かめます。

## シーケンス図

```mermaid
sequenceDiagram
    autonumber
    participant Client as クライアント（4601）
    participant AS as 認可サーバー（4602）
    participant Device as 認証デバイス（ユーザー）
    Client->>AS: GET /.well-known/openid-configuration
    AS-->>Client: backchannel_authentication_endpoint、token_endpoint ほか
    Client->>AS: POST /backchannel_authentication（login_hint、binding_message、client_assertion の aud は /backchannel_authentication の URL）
    AS->>Client: GET /jwks.json
    Client-->>AS: JWK Set（クライアントの公開鍵）
    AS-->>Client: 200 auth_req_id、interval
    Note over Client: interval 秒待つ
    Client->>AS: POST /token（CIBA の grant_type、auth_req_id、client_assertion の aud は /token の URL）
    AS-->>Client: 400 authorization_pending
    Device->>AS: GET /ciba
    AS-->>Device: ログイン画面
    Device->>AS: POST /ciba/login（testuser / password）
    AS-->>Device: 承認を待つリクエストの一覧（binding_message を出す）
    Device->>AS: POST /ciba/approve（Approve）
    AS-->>Device: 完了の画面
    Note over Client: interval 秒待つ
    Client->>AS: POST /token（同じ auth_req_id。client_assertion は作り直す）
    AS-->>Client: 200 access_token、id_token
    Client->>AS: GET /.well-known/jwks.json
    AS-->>Client: JWK Set（認可サーバーの公開鍵）
    Note over Client: ID トークンの署名と、iss、aud、exp を確かめる
```

## 動かし方

`audience-injection-via-jwt/` で実行します。

```bash
npm run app6
```

`interval`（5 秒）を 2 回待つので、終わるまでに 10 秒あまりかかります。
期待どおりなら、端末の最後に ✔ を表示して終了コード 0 で終わり、`traces/app6.html` に記録を書き出します。
次は端末の出力の例で、サーバーの起動の行を除いたものです（`binding_message`、`kid`、`jti` は動かすたびに変わります）。

```text
[client] == アプリ⑥ CIBA の poll モード（private_key_jwt） ==
[client] 資料「Examples of Client Impersonation」Example 3（Client-Initiated Backchannel Authentication Flow）の正規の流れ
[client] 期待: バックチャネル認証エンドポイントとトークンエンドポイントが、それぞれ client_assertion を受け付け、ユーザーが承認した後に、クライアントがユーザーの ID トークンを受け取る
[client] -- 1. クライアントが、認可サーバーのメタデータを読む --
[as] GET /.well-known/openid-configuration（クライアントから） → 200 認可サーバーのメタデータ
[client] クライアント: メタデータを読んだ: backchannel_authentication_endpoint http://localhost:4602/backchannel_authentication、token_endpoint http://localhost:4602/token
[client] -- 2. クライアントが、バックチャネル認証リクエストを送る --
[as] POST /backchannel_authentication（クライアントから）
[as]   client_assertion を受け取った（署名はまだ確かめていない）: alg RS256、kid iWDIc9rTdISScCXj7plwTp2NJnsOf88CKtlj54K7Trc、iss app6-client、sub app6-client、aud http://localhost:4602/backchannel_authentication、jti 81ba93a0...、60 秒後に切れる
[as]   /backchannel_authentication では、client_assertion の aud に http://localhost:4602/backchannel_authentication か http://localhost:4602 があることを求める
[client] クライアント: GET /jwks.json（認可サーバーから） → 200 JWK Set（鍵 1 個）
[as]   client_assertion の署名とクレームを確かめて、クライアント app6-client を認証した
[as]   → 200 auth_req_id
[client] クライアント: auth_req_id を受け取った（120 秒有効。トークンを取りに行く間隔は 5 秒）。ユーザーには、binding_message の APP6-1197 を見せる
[client] -- 3. クライアントが、トークンを取りに行く（ユーザーはまだ承認していない） --
[client] クライアント: interval（5 秒）だけ待ってから、トークンを取りに行く
[as] POST /token（CIBA）（クライアントから）
[as]   client_assertion を受け取った（署名はまだ確かめていない）: alg RS256、kid iWDIc9rTdISScCXj7plwTp2NJnsOf88CKtlj54K7Trc、iss app6-client、sub app6-client、aud http://localhost:4602/token、jti 93d28eec...、60 秒後に切れる
[as]   /token では、client_assertion の aud に http://localhost:4602/token か http://localhost:4602 があることを求める
[as]   client_assertion の署名とクレームを確かめて、クライアント app6-client を認証した
[as]   → 400 authorization_pending（The authentication request is still pending）
[client] クライアント: ユーザーがまだ承認していない（authorization_pending）ので、間を空けて、もう一度取りに行く
[client] -- 4. ユーザーが、認証デバイスで承認する --
[as] GET /ciba（認証デバイス（ユーザー）から） → 200 HTML（Sign in）
[as] POST /ciba/login（認証デバイス（ユーザー）から） → 200 HTML（Sign-in Requests）
[as] POST /ciba/approve（認証デバイス（ユーザー）から） → 200 HTML（Sign-in Requests）
[client] -- 5. クライアントが、もう一度トークンを取りに行く --
[client] クライアント: interval（5 秒）だけ待ってから、もう一度トークンを取りに行く
[as] POST /token（CIBA）（クライアントから）
[as]   client_assertion を受け取った（署名はまだ確かめていない）: alg RS256、kid iWDIc9rTdISScCXj7plwTp2NJnsOf88CKtlj54K7Trc、iss app6-client、sub app6-client、aud http://localhost:4602/token、jti 37e6207e...、60 秒後に切れる
[as]   /token では、client_assertion の aud に http://localhost:4602/token か http://localhost:4602 があることを求める
[as]   client_assertion の署名とクレームを確かめて、クライアント app6-client を認証した
[as]   → 200 access_token、id_token
[as] GET /.well-known/jwks.json（クライアントから） → 200 JWK Set（鍵 1 個）
[client] クライアント: ID トークンの署名と、iss、aud、exp を確かめた。承認したユーザーは testuser
[client] → ✔ 期待どおり: ユーザー testuser が認証デバイスで承認し、クライアントはバックチャネル認証エンドポイントとトークンエンドポイントで private_key_jwt で認証して、ID トークンを受け取った
```

## 記録で見るところ

`npm run trace` で起動したサーバーの `http://localhost:4000/app6.html` か、`traces/app6.html` を開きます。
図の列は、左からクライアント、認可サーバー、認証デバイスです。

- **`POST /backchannel_authentication` と `POST /token` のリクエスト**：どれも `client_assertion` を復号した表の `aud` の行に印が付きます。`/backchannel_authentication` へは `backchannel_authentication_endpoint` と同じ値、`/token` へは `token_endpoint` と同じ値です。2 回の `POST /token` は、`jti` の違う `client_assertion` を付けています。
- **`400 authorization_pending` の応答**：ユーザーの承認を待つ間の、流れの途中の普通の答えなので、赤い矢印にはしません。トークンエンドポイントはクライアントを認証してから `auth_req_id` の状態を見るので、この応答でも、認可サーバーのメモにクライアントを認証したことが出ます。
- **`200 HTML（Sign-in Requests）` の応答（`POST /ciba/login` の後）**：「画面の文」に承認を待つリクエストが出て、クライアントがバックチャネル認証リクエストで送った `binding_message` の行に印が付きます。フォームの表には、隠し項目の `auth_req_id` と、「Approve」と「Deny」のボタンが出ます。
- **2 回目の `POST /token` の応答**：本文の ID トークンを復号した表で、`sub` が `testuser`、`aud` が `app6-client` であることがわかります。
