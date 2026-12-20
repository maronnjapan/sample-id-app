# アプリ④ PAR を使った認可コードフロー

PAR（RFC 9126）を使った認可コードフローで、ユーザーがクライアントにログインするアプリです。
クライアントは、PAR エンドポイントとトークンエンドポイントで、private_key_jwt で認証します。
資料の「Examples of Client Impersonation」の Example 1（OpenID Connect and Pushed Authorization Requests）が題材にしている正規の流れを動かします。
資料が述べる攻撃の部分は実装していません。
6 つのアプリの全体と、共通の準備は、リポジトリの [README](../../README.md) にあります。

## 何をしているか

| 参加者 | パッケージ | URL | すること |
|---|---|---|---|
| ブラウザ（ユーザー） | [`client/`](./client/) の `src/user-agent.ts` | なし | ユーザーの操作を自動にしたもの。リダイレクトをたどり、返った HTML のフォームを読んで送る |
| クライアント | [`client/`](./client/) | `http://localhost:4401` | `/start` でログインを始め、`/callback` で認可コードを引き換える。`jwks_uri`（`/jwks.json`）で公開鍵を公開する |
| 認可サーバー | [`authorization-server/`](./authorization-server/) | `http://localhost:4402` | CLI が生成した OP（`--enable par`）。起動時に、クライアント `app4-client`（`redirect_uri` は `http://localhost:4401/callback`、private_key_jwt）と、開発用ユーザー（`testuser` と `otheruser`）を登録する |

流れは、次の 4 つの区切りで進みます（記録の図の見出しと同じです）。

1. **クライアントが、認可サーバーのメタデータを読む**：`pushed_authorization_request_endpoint`、`authorization_endpoint`、`token_endpoint`、`jwks_uri` を読みます。
2. **ログインを始める（クライアントが PAR で認可リクエストを送る）**：ブラウザが `/start` を開くと、クライアントは `state`、`nonce`、PKCE（S256）を付けた認可リクエストを PAR エンドポイントに送ります。`client_assertion` の `aud` は、メタデータの `pushed_authorization_request_endpoint`（`http://localhost:4402/par`）です。受け取った `request_uri` を付けて、ブラウザを認可エンドポイントへリダイレクトします。
3. **認可サーバーでログインし、同意する**：ブラウザが認可エンドポイントを開くと、認可サーバーはログイン画面へ、ログインすると同意画面へ移します。ユーザーは `testuser` / `password` でログインし、「Approve」で同意します。認可サーバーは、`code`、`state`、`iss`（RFC 9207）を付けて、ブラウザを `redirect_uri` へ戻します。
4. **認可コードをトークンに引き換える**：クライアントは `state` と `iss` を確かめてから、認可コードと `code_verifier` をトークンエンドポイントに送ります。`client_assertion` は作り直し、`aud` を、メタデータの `token_endpoint`（`http://localhost:4402/token`）にします。受け取った ID トークンは、認可サーバーの公開鍵で署名を確かめ、`iss`、`aud`、`exp`、`nonce` も確かめます。

## シーケンス図

```mermaid
sequenceDiagram
    autonumber
    participant Browser as ブラウザ（ユーザー）
    participant Client as クライアント（4401）
    participant AS as 認可サーバー（4402）
    Client->>AS: GET /.well-known/openid-configuration
    AS-->>Client: pushed_authorization_request_endpoint、authorization_endpoint、token_endpoint ほか
    Browser->>Client: GET /start
    Client->>AS: POST /par（認可リクエスト、PKCE、client_assertion の aud は /par の URL）
    AS->>Client: GET /jwks.json
    Client-->>AS: JWK Set（クライアントの公開鍵）
    AS-->>Client: 201 request_uri
    Client-->>Browser: 302（/authorize へ。client_id と request_uri を付ける）
    Browser->>AS: GET /authorize
    AS-->>Browser: 302（/login へ）
    Browser->>AS: ログイン画面でログインし（testuser / password）、同意画面で同意する
    AS-->>Browser: 302（/callback へ。code、state、iss を付ける）
    Browser->>Client: GET /callback
    Client->>AS: POST /token（authorization_code、code_verifier、client_assertion の aud は /token の URL）
    AS-->>Client: 200 access_token、id_token
    Client->>AS: GET /.well-known/jwks.json
    AS-->>Client: JWK Set（認可サーバーの公開鍵）
    Note over Client: ID トークンの署名と、iss、aud、exp、nonce を確かめる
    Client-->>Browser: 200（ログインしました）
```

ログインと同意の画面のやり取り（`GET /login`、`POST /login`、`GET /consent`、`POST /consent`）は、図では 2 本の矢印にまとめました。
記録には、一つずつ残ります。

## 動かし方

`audience-injection-via-jwt/` で実行します。

```bash
npm run app4
```

期待どおりなら、端末の最後に ✔ を表示して終了コード 0 で終わり、`traces/app4.html` に記録を書き出します。
次は端末の出力の例で、サーバーの起動の行を除いたものです（`kid`、`request_uri`、認可コードなどは動かすたびに変わります）。

```text
[client] == アプリ④ PAR を使った認可コードフロー（private_key_jwt） ==
[client] 資料「Examples of Client Impersonation」Example 1（OpenID Connect and Pushed Authorization Requests）の正規の流れ
[client] 期待: PAR エンドポイントとトークンエンドポイントが、それぞれ client_assertion を受け付け、クライアントがユーザーの ID トークンを受け取る
[client] -- 1. クライアントが、認可サーバーのメタデータを読む --
[as] GET /.well-known/openid-configuration（クライアントから） → 200 認可サーバーのメタデータ
[client] クライアント: メタデータを読んだ: pushed_authorization_request_endpoint http://localhost:4402/par、authorization_endpoint http://localhost:4402/authorize、token_endpoint http://localhost:4402/token
[client] -- 2. ログインを始める（クライアントが PAR で認可リクエストを送る） --
[as] POST /par（クライアントから）
[as]   client_assertion を受け取った（署名はまだ確かめていない）: alg RS256、kid 6uTE6VGRxjxjDd1oCDD6vKmqZg2bwaXayZRR96ahj28、iss app4-client、sub app4-client、aud http://localhost:4402/par、jti 5eb1d287...、60 秒後に切れる
[as]   /par では、client_assertion の aud に http://localhost:4402/par か http://localhost:4402 があることを求める
[client] クライアント: GET /jwks.json（認可サーバーから） → 200 JWK Set（鍵 1 個）
[as]   client_assertion の署名とクレームを確かめて、クライアント app4-client を認証した
[as]   → 201 request_uri
[client] クライアント: GET /start（ブラウザ（ユーザー）から）
[client]   request_uri を受け取ったので、それを付けて、ブラウザを認可エンドポイントへリダイレクトする
[client]   → 302（/authorize へ）（Location: http://localhost:4402/authorize?client_id=app4-client&request_uri=urn%3Aietf%3Aparams%3Aoauth%3Arequest_uri%3AKX4NdYZe8t7PSnchABvNla-IiuHixtw8RPvQ20K89iE）
[client] -- 3. 認可サーバーでログインし、同意する --
[as] GET /authorize（ブラウザ（ユーザー）から） → 302（/login へ）（Location: http://localhost:4402/login?transaction_id=ulaQWEWfzQz9hUYQEsyUrH0vDBFruMCAXpIcDcvzs1E）
[as] GET /login（ブラウザ（ユーザー）から） → 200 HTML（Login）
[as] POST /login（ブラウザ（ユーザー）から） → 302（/consent へ）（Location: http://localhost:4402/consent?transaction_id=ulaQWEWfzQz9hUYQEsyUrH0vDBFruMCAXpIcDcvzs1E）
[as] GET /consent（ブラウザ（ユーザー）から） → 200 HTML（Consent）
[as] POST /consent（ブラウザ（ユーザー）から） → 302（/callback へ）（Location: http://localhost:4401/callback?code=KO6mlz6QTj2jqsCQfAY20ONmdayRPq1Hh4Zwe3A4aMA&state=e8f977e7...&iss=http%3A%2F%2Flocalhost%3A4402）
[client] -- 4. 認可コードをトークンに引き換える --
[client] クライアント: GET /callback（ブラウザ（ユーザー）から）
[client]   state が /start で作ったものと同じで、iss が使っている認可サーバーなので、認可コードを引き換える
[as] POST /token（authorization_code）（クライアントから）
[as]   client_assertion を受け取った（署名はまだ確かめていない）: alg RS256、kid 6uTE6VGRxjxjDd1oCDD6vKmqZg2bwaXayZRR96ahj28、iss app4-client、sub app4-client、aud http://localhost:4402/token、jti 6127e8f0...、60 秒後に切れる
[as]   /token では、client_assertion の aud に http://localhost:4402/token か http://localhost:4402 があることを求める
[as]   client_assertion の署名とクレームを確かめて、クライアント app4-client を認証した
[as]   → 200 access_token、id_token
[as] GET /.well-known/jwks.json（クライアントから） → 200 JWK Set（鍵 1 個）
[client]   ID トークンの署名と、iss、aud、exp、nonce を確かめた。ログインしたユーザーは testuser
[client]   → 200 HTML（ログインしました）
[client] → ✔ 期待どおり: ユーザー testuser がログインし、クライアントは PAR エンドポイントとトークンエンドポイントで private_key_jwt で認証して、ID トークンを受け取った
```

## 記録で見るところ

`npm run trace` で起動したサーバーの `http://localhost:4000/app4.html` か、`traces/app4.html` を開きます。
図の列は、左からブラウザ、クライアント、認可サーバーです。

- **`POST /par` と `POST /token` のリクエスト**：どちらも `client_assertion` を復号した表の `aud` の行に印が付きます。`/par` へは `pushed_authorization_request_endpoint` と同じ値、`/token` へは `token_endpoint` と同じ値です。
- **`302（/authorize へ）` の応答**：`Location` に付いているのは `client_id` と `request_uri` だけで、認可リクエストの中身は、認可サーバーが PAR で預かっています。
- **`200 HTML（Login）` と `200 HTML（Consent）` の応答**：画面の題、画面の文、フォームの項目（隠し項目の `transaction_id` と `csrf_token` も含む）が表になります。次の `POST /login` と `POST /consent` のリクエストで、そのフォームに値を入れて送ったことがわかります。
- **`302（/callback へ）` の応答**：`Location` のクエリに、`code`、`state`、`iss` が付いています。
- **`200 access_token、id_token` の応答**：本文の ID トークンを復号した表で、`sub` が `testuser`、`aud` が `app4-client` であることがわかります。
