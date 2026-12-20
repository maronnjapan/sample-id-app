# アプリ① 動的クライアント登録と PAR

クライアントが、動的クライアント登録（RFC 7591）で private_key_jwt と `jwks_uri` を登録し、PAR エンドポイント（RFC 9126）に、private_key_jwt で認証した認可リクエストを送るアプリです。
資料の「Attacker Obtaining Private Key JWTs」の Example 1（OpenID Connect and Pushed Authorization Requests）が前提にしている正規の流れを動かします。
資料が述べる攻撃の部分は実装していません。
6 つのアプリの全体と、共通の準備は、リポジトリの [README](../../README.md) にあります。

## 何をしているか

| 参加者 | パッケージ | URL | すること |
|---|---|---|---|
| クライアント | [`client/`](./client/) | `http://localhost:4101` | `jwks_uri`（`/jwks.json`）で公開鍵を公開し、流れを一度動かす |
| 認可サーバー | [`authorization-server/`](./authorization-server/) | `http://localhost:4102` | CLI が生成した OP（`--enable par,dynamic-client-registration`）。クライアントを事前に登録せず、登録エンドポイントで受け付ける |

流れは、次の 3 つの区切りで進みます（記録の図の見出しと同じです）。

1. **認可サーバーのメタデータを読む**：`/.well-known/openid-configuration` から、`registration_endpoint` と `pushed_authorization_request_endpoint` を読みます。
2. **クライアントを登録する（動的クライアント登録）**：`token_endpoint_auth_method` を `private_key_jwt`、`token_endpoint_auth_signing_alg` を `RS256`、`jwks_uri` を `http://localhost:4101/jwks.json` にして登録し、`client_id` を受け取ります。
3. **認可リクエストを PAR エンドポイントに送る**：`client_assertion` の `aud` を、メタデータの `pushed_authorization_request_endpoint`（`http://localhost:4102/par`）にして送ります。認可サーバーはこのとき初めてクライアントの `jwks_uri` から公開鍵を取り、署名とクレームを確かめて `request_uri` を返します。

アプリ①は、`request_uri` を受け取ったところで終わります。
ブラウザを認可エンドポイントへ送ってからの流れは、アプリ④で動かします。

## シーケンス図

```mermaid
sequenceDiagram
    autonumber
    participant Client as クライアント（4101）
    participant AS as 認可サーバー（4102）
    Client->>AS: GET /.well-known/openid-configuration
    AS-->>Client: registration_endpoint、pushed_authorization_request_endpoint ほか
    Client->>AS: POST /register（private_key_jwt、RS256、jwks_uri）
    AS-->>Client: 201 client_id
    Note over Client: client_assertion に署名する（iss と sub は client_id、aud は /par の URL）
    Client->>AS: POST /par（認可リクエスト、PKCE、client_assertion）
    AS->>Client: GET /jwks.json
    Client-->>AS: JWK Set（クライアントの公開鍵）
    Note over AS: 署名とクレームを確かめて、クライアントを認証する
    AS-->>Client: 201 request_uri
```

## 動かし方

`audience-injection-via-jwt/` で実行します。

```bash
npm run app1
```

期待どおりなら、端末の最後に ✔ を表示して終了コード 0 で終わり、`traces/app1.html` に記録を書き出します。
次は端末の出力の例で、サーバーの起動の行を除いたものです（`client_id` や `kid` は動かすたびに変わります）。

```text
[client] == アプリ① 動的クライアント登録と PAR（private_key_jwt） ==
[client] 資料「Attacker Obtaining Private Key JWTs」Example 1（OpenID Connect and Pushed Authorization Requests）の正規の流れ
[client] 期待: 登録エンドポイントが client_id を返し、PAR エンドポイントが client_assertion を受け付けて request_uri を返す
[client] -- 1. 認可サーバーのメタデータを読む --
[as] GET /.well-known/openid-configuration（クライアントから） → 200 認可サーバーのメタデータ
[client] メタデータを読んだ: registration_endpoint http://localhost:4102/register、pushed_authorization_request_endpoint http://localhost:4102/par
[client] -- 2. クライアントを登録する（動的クライアント登録） --
[as] POST /register（クライアントから） → 201 client_id
[client] 登録できた。client_id は dcr-wNQ2JCoPU-2MbpItlyGa9w
[client] -- 3. 認可リクエストを PAR エンドポイントに送る --
[as] POST /par（クライアントから）
[as]   client_assertion を受け取った（署名はまだ確かめていない）: alg RS256、kid 2puo69uy82ZhfdZdgSD7CMJ7k61vhCKO3ThWc4Myebs、iss dcr-wNQ2JCoPU-2MbpItlyGa9w、sub dcr-wNQ2JCoPU-2MbpItlyGa9w、aud http://localhost:4102/par、jti 760c8540...、60 秒後に切れる
[as]   /par では、client_assertion の aud に http://localhost:4102/par か http://localhost:4102 があることを求める
[client] GET /jwks.json（認可サーバーから） → 200 JWK Set（鍵 1 個）
[as]   client_assertion の署名とクレームを確かめて、クライアント dcr-wNQ2JCoPU-2MbpItlyGa9w を認証した
[as]   → 201 request_uri
[client] request_uri を受け取った。ブラウザを http://localhost:4102/authorize?client_id=dcr-wNQ2JCoPU-2MbpItlyGa9w&request_uri=urn%3Aietf%3Aparams%3Aoauth%3Arequest_uri%3AbELBs9PYwZyI6FuKojgVQym52aI12cPYIwVSXiwQNiI へ送れば、認可コードフローが続く
[client] → ✔ 期待どおり: 登録で client_id dcr-wNQ2JCoPU-2MbpItlyGa9w を受け取り、PAR エンドポイントが 201 で request_uri（urn:ietf:params:oauth:request_uri:bELBs9PYwZyI6FuKojgVQym52aI12cPYIwVSXiwQNiI）を返した。この後は、ブラウザを http://localhost:4102/authorize?client_id=dcr-wNQ2JCoPU-2MbpItlyGa9w&request_uri=urn%3Aietf%3Aparams%3Aoauth%3Arequest_uri%3AbELBs9PYwZyI6FuKojgVQym52aI12cPYIwVSXiwQNiI へ送れば認可コードフローが続く（アプリ④）
```

## 記録で見るところ

`npm run trace` で起動したサーバーの `http://localhost:4000/app1.html` か、`traces/app1.html` を開きます。

- **`POST /register` のリクエスト**：JSON の本文で、クライアント認証の方式（`token_endpoint_auth_method`）と、公開鍵の場所（`jwks_uri`）を登録していることがわかります。
- **`POST /par` のリクエスト**：フォームの `client_assertion` を復号した表の `aud` の行に印が付き、宛先の URL と、メタデータの `pushed_authorization_request_endpoint` と同じ値であることが添えられます。
- **`GET /jwks.json`**：認可サーバーからクライアントへの矢印です。認可サーバーが `POST /par` を処理する途中で、クライアントの公開鍵を取りに行ったところで、詳細の「送ったコード」は生成コードの中を指します。
- **`201 request_uri` の応答**：認可サーバーのメモに、受け取った `client_assertion` のクレーム、`/par` が `aud` に求める値（`http://localhost:4102/par` か `http://localhost:4102`）、クライアントを認証したことが出ます。
