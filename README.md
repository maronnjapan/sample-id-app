# private_key_jwt を使う 6 つの流れを動かして記録するサンプル

このブランチは、OpenID Foundation が 2025 年 1 月に公開した「[Responsible Disclosure Notice on Security Vulnerability for private_key_jwt](https://openid.net/wp-content/uploads/2025/01/OIDF-Responsible-Disclosure-Notice-on-Security-Vulnerability-for-private_key_jwt.pdf)」（以下、資料）に挙がる 6 つの例を、アプリごとに手元で動かして記録するサンプルです。
動かすのは、それぞれの例が前提にしている、正規のクライアントと認可サーバーの流れだけです。
資料が述べる攻撃の部分（攻撃者が用意するサーバーや、入手したアサーションの流用）は実装していません。

どの例でも、クライアントは **private_key_jwt**（OpenID Connect Core 1.0 §9、RFC 7523）でクライアント認証をします。
クライアントは自分の秘密鍵で署名した JWT（`client_assertion`）をリクエストに付け、認可サーバーは、クライアントが `jwks_uri` で公開する公開鍵でその署名を確かめます。
このサンプルのクライアントは、`client_assertion` の `aud` を、リクエストを送るエンドポイントの URL（認可サーバーのメタデータから読んだ値）にします。
アプリを動かすと、どのリクエストがどんな値で送られ、認可サーバーが何を確かめて何を返したかを記録し、シーケンス図で一歩ずつ見られます（[動きを見る](#動きを見る)）。

| アプリ | 資料の例 | 動かす流れ |
|---|---|---|
| [アプリ①](./audience-injection-via-jwt/app1-par-with-dynamic-registration/README.md) | Attacker Obtaining Private Key JWTs の Example 1（OpenID Connect and Pushed Authorization Requests） | 動的クライアント登録で `jwks_uri` と private_key_jwt を登録し、PAR エンドポイントに認可リクエストを送る |
| [アプリ②](./audience-injection-via-jwt/app2-ciba-backchannel-request/README.md) | 同 Example 2（Client-Initiated Backchannel Authentication Flow） | CIBA のバックチャネル認証リクエストを送り、`auth_req_id` を受け取る |
| [アプリ③](./audience-injection-via-jwt/app3-token-revocation/README.md) | 同 Example 3（Token Revocation） | クライアントクレデンシャルズで受け取ったアクセストークンを、取り消しエンドポイントで取り消す |
| [アプリ④](./audience-injection-via-jwt/app4-par-authorization-code-flow/README.md) | Examples of Client Impersonation の Example 1（OpenID Connect and Pushed Authorization Requests） | PAR を使った認可コードフローで、ユーザーがログインし、クライアントが ID トークンを受け取る |
| [アプリ⑤](./audience-injection-via-jwt/app5-client-credentials-grant/README.md) | 同 Example 2（Client Credentials Grant） | クライアントクレデンシャルズで、アクセストークンを受け取る |
| [アプリ⑥](./audience-injection-via-jwt/app6-ciba-poll-mode/README.md) | 同 Example 3（Client-Initiated Backchannel Authentication Flow） | CIBA の poll モードで、ユーザーが認証デバイスで承認し、クライアントが ID トークンを受け取る |

アプリ①と②は、クライアント認証をするリクエスト（PAR とバックチャネル認証リクエスト）で止まります。
その先まで続く同じ種類の流れは、アプリ④と⑥で、ユーザーの操作を自動にして最後まで動かします。
アプリごとの README に、流れの手順、シーケンス図、動かし方、記録で見るところを書きました。

## 共通の流れ

6 つのアプリのクライアント認証は、どれも次の形です。
アプリ①だけは、起動時の登録の代わりに、動的クライアント登録（RFC 7591）でクライアントを登録します。

```mermaid
sequenceDiagram
    autonumber
    participant Client as クライアント
    participant AS as 認可サーバー
    Note over AS: 起動時にクライアントを登録する（client_id、jwks_uri、private_key_jwt）
    Client->>AS: GET /.well-known/openid-configuration
    AS-->>Client: メタデータ（各エンドポイントの URL）
    Note over Client: client_assertion に署名する（iss と sub は client_id、aud は送り先のエンドポイントの URL）
    Client->>AS: POST（PAR、バックチャネル認証、トークン、取り消しのどれか）。client_assertion を付ける
    AS->>Client: GET /jwks.json（その鍵をまだ持っていないときだけ）
    Client-->>AS: JWK Set（クライアントの公開鍵）
    Note over AS: 署名と、iss、sub、aud、exp、jti などを確かめる
    AS-->>Client: 応答
```

認可サーバーは、`jwks_uri` から取った鍵を 5 分（生成コードの既定）覚えておくので、同じクライアントの 2 度目からのリクエストでは取りに行きません。
`aud` は、呼ばれたエンドポイントの URL か、認可サーバーの issuer identifier を含んでいれば受け付けます（生成コードの既定の設定）。
`jti` は `client_assertion` の期限まで覚えておき、同じ値のアサーションは受け付けません。
そのため、クライアントは `client_assertion` をリクエストのたびに作り直します。

## 構成

サンプルは [`audience-injection-via-jwt/`](./audience-injection-via-jwt/) にあります。
アプリごとのディレクトリの下に、クライアントと認可サーバーのパッケージがあり、それぞれが別のプロセスで動いて、HTTP でだけやり取りします。

```text
audience-injection-via-jwt/
├── package.json                         npm workspaces のルート。起動のスクリプト
├── trace/                               動きの記録と、それを一歩ずつ見る HTML とサーバー。どの参加者の仕組みでもない、見るための道具
├── traces/                              動かすと作られる動きの記録（Git には入れない）
├── keys/                                クライアントの署名鍵（初めて動かしたときに作る。Git には入れない）
├── app1-par-with-dynamic-registration/  アプリ①
│   ├── client/                          クライアント。jwks_uri で公開鍵を公開し、流れを一度動かす
│   └── authorization-server/            認可サーバー。src/oidc-provider/ は CLI の生成コード
├── app2-ciba-backchannel-request/       アプリ②。アプリ①と同じ 2 つ
├── app3-token-revocation/               アプリ③
├── app4-par-authorization-code-flow/    アプリ④。client/ には、ユーザーの操作を自動にしたブラウザもいる
├── app5-client-credentials-grant/       アプリ⑤
└── app6-ciba-poll-mode/                 アプリ⑥。client/ には、ユーザーの操作を自動にした認証デバイスもいる
```

| アプリ | クライアント | 認可サーバー |
|---|---|---|
| ① | `http://localhost:4101` | `http://localhost:4102` |
| ② | `http://localhost:4201` | `http://localhost:4202` |
| ③ | `http://localhost:4301` | `http://localhost:4302` |
| ④ | `http://localhost:4401` | `http://localhost:4402` |
| ⑤ | `http://localhost:4501` | `http://localhost:4502` |
| ⑥ | `http://localhost:4601` | `http://localhost:4602` |

動きの記録を見るサーバー（`npm run trace`）は、`http://localhost:4000` で待ち受けます。

認可サーバーは、[maronn-openid-connect](https://github.com/maronnjapan/maronn-openid-connect) の CLI（`@maronn-openid-connect/cli` 0.24.0）が生成した OpenID Provider です。
アプリごとに、その例に要る機能だけを入れました。

| アプリ | 足した機能（`--enable`） | 使うエンドポイント |
|---|---|---|
| ① | `par`、`dynamic-client-registration` | 登録、PAR |
| ② | `ciba` | バックチャネル認証 |
| ③ | なし（クライアントクレデンシャルズと取り消しは既定で入る） | トークン、取り消し |
| ④ | `par` | PAR、認可、ログインと同意の画面、トークン |
| ⑤ | なし（クライアントクレデンシャルズは既定で入る） | トークン |
| ⑥ | `ciba` | バックチャネル認証、認証デバイスの画面、トークン |

使わない機能（リフレッシュトークン、イントロスペクションなど）は `--disable` で外しました。
生成のオプションは、各認可サーバーの `package.json` の `generate` スクリプトにあります。

`src/oidc-provider/` は生成したままのコードで、手を入れていません。
認可サーバーのパッケージで `npm run generate` を実行すると、同じ生成コードを `.generated/oidc-provider/` に作ります（Git には入れない）。
`src/oidc-provider/` は上書きしないので、CLI を更新したときは、`.generated/` と見比べて移してください。
各認可サーバーの `src/index.ts` は、クライアントとユーザーを登録し、設定と署名鍵を渡して生成コードを起動します。

## セットアップ

### 用意するもの

- Node.js 22 以上（npm を含む）
- 空いているポート 4101〜4102、4201〜4202、4301〜4302、4401〜4402、4501〜4502、4601〜4602（動きの記録をサーバーで見るときは 4000 も）

### 依存を入れる

```bash
git clone -b audience-injection-via-jwt https://github.com/maronnjapan/sample-id-app.git
```

```bash
cd sample-id-app/audience-injection-via-jwt
```

```bash
npm install
```

`npm install` は、npm workspaces で 13 個のパッケージ（記録の道具と、6 つのアプリのクライアントと認可サーバー）の依存をまとめて入れます。
以降のコマンドも、断りがなければ `audience-injection-via-jwt/` で実行します。
型の検査は `npm run typecheck` で、13 個のパッケージをまとめて実行できます。

## 動かし方

```bash
npm run app1
```

`app1` を `app2`〜`app6` に変えると、ほかのアプリを動かします。

`npm run app1` は認可サーバーを起動し、ポートが待ち受けを始めたらクライアントを動かします。
クライアントは流れを一度動かし、期待どおりなら ✔ を表示して、認可サーバーとともに止まり、終了コード 0 で終わります。
期待と違えば ✘ を表示し、終了コード 1 で終わります。
その間、各プロセスがしたことを端末に表示し、終わる前に `traces/app1.html` にまとめます。

6 つのアプリを順に動かすときは、次のコマンドを使います。

```bash
npm run all
```

アプリ⑥は、CIBA の poll の間隔（5 秒）を 2 回待つので、終わるまでに 10 秒あまりかかります。

## 動きを見る

```bash
npm run trace
```

`npm run trace` は、`http://localhost:4000/` で記録の一覧を出すサーバーを起動します。
一覧から開くと、その回に通った流れを、シーケンス図で一歩ずつ見られます。
アプリを動かし直したら、ブラウザで再読み込みすると最新の回が見られます。
サーバーを起動せずに、`traces/app1.html` などのファイルをブラウザで直接開いても、同じものが見られます。

画面の左はシーケンス図で、右は選んだ一歩の詳細です。
矢印を選ぶか、◀ ▶（キーボードの ← →）で一歩ずつ進めます。
図の列はアプリの参加者（クライアント、認可サーバー、アプリ④のブラウザ、アプリ⑥の認証デバイス）で、実線がリクエスト、破線が応答です。
流れの区切り（「1. 認可サーバーのメタデータを読む」など）は図の見出しとして出し、最後の行に、期待どおりだったか（✔ か ✘）を出します。
エラーの応答は赤い矢印にします（CIBA の poll で承認を待つ間の `authorization_pending` は、流れの途中の普通の答えなので、赤くしません）。

右の詳細には、次のものが出ます。

- **起動時の設定**：最初の一歩。各プロセスが起動したときに書き留めたこと（登録したクライアント、鍵の `kid`、開発用の設定など）
- **リクエスト**：送った側がそのリクエストでしようとしたこと、送ったコードの場所（ファイルと行）、クエリ、フォームの本文、ヘッダーの一部
- **client_assertion**：JWT を復号したヘッダーとクレーム。`aud` の行には印を付け、その値がリクエストの宛先やメタデータのどの値と同じかを添える
- **応答**：状態コード、受けた側がそのリクエストを処理しながら書き留めたメモ、ヘッダーの一部、本文（JWT は復号したもの）
- **画面**：HTML の応答の題、画面に出ている文、フォームの項目（隠し項目も含む）

認可サーバーのメモには、受け取った `client_assertion` のクレーム、そのエンドポイントが `aud` に求める値、クライアントを認証したことが出ます。

### 記録の仕組み

各プロセスは、受けたリクエストと応答、処理の途中のメモを `traces/<アプリ>/<プロセス>.jsonl` に書きます。
送る側はリクエストに、自分の名前と、そのリクエストでしようとしたことをヘッダー（`x-trace-from`、`x-trace-intent` など）で付け、受ける側はそれを読んで記録します。
クライアントは流れを動かし終えたら、すべてのプロセスの記録を時刻の順に並べ、[`trace/viewer.html`](./audience-injection-via-jwt/trace/viewer.html) に埋め込んで `traces/<アプリ>.html` に書き出します。
記録のためのヘッダーとミドルウェアは動きを見るためだけのもので、生成コードはこれらを使いません。

## 開発用の設定

このサンプルは手元で動かすためのもので、本番向けではない設定を使っています。

- **http**：どのサーバーも `http://localhost` で待ち受けます。
- **allowInsecureClientJwksUri**：生成コードは、既定では https の公開ホストの `jwks_uri` しか取りに行きません。認可サーバーの設定で、http の `localhost` の `jwks_uri` を取れるようにしました。
- **クライアントの署名鍵**：初めて動かしたときに RS256 の鍵を作り、`keys/app<番号>-client.pem` に保存します。次からは同じ鍵を使うので、`kid`（公開鍵の JWK Thumbprint、RFC 7638）は回をまたいでも変わりません。
- **認可サーバーの署名鍵**：起動のたびにメモリーに作ります。
- **ユーザー**：アプリ②④⑥の認可サーバーは、生成コードの開発用ユーザー（`testuser` と `otheruser`。パスワードはどちらも `password`）を登録します。
- **動的クライアント登録**：アプリ①の登録エンドポイントは、生成コードの既定のまま、初期アクセストークンなしで登録を受け付けます。
