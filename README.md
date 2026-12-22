# Workload Authorization Grant（draft-02）を 3 つのアプリで試すサンプル

このブランチは、Workload Authorization Grant（以下 WAG）の一連の流れを、3 つのアプリで手元で動かして試すサンプルです。
従っている仕様は、IETF の個人ドラフトの第 2 版 [draft-carleton-workload-authz-grant-02](https://www.ietf.org/archive/id/draft-carleton-workload-authz-grant-02.txt) です。
文中の「§」は、draft-02 の節の番号です。

WAG では、Agent を動かすプラットフォームの Workload Identity Provider（以下 WIP）が、Agent ごとに短命の JWT（WAG）を発行します。
認可サーバーは WIP を一度登録するだけで、初めて見る Agent にも、WAG と引き換えにアクセストークンを発行します。

| アプリ | ディレクトリ | 試すこと |
|---|---|---|
| [アプリ①](./wag-draft-2-app/app1-exchange-wag-and-call-mcp/README.md) | `app1-exchange-wag-and-call-mcp/` | Agent が WAG を作り、アクセストークンに交換して MCP サーバーを呼ぶ。合わない WAG を認可サーバーが拒否する |
| [アプリ②](./wag-draft-2-app/app2-renew-token-with-new-wag/README.md) | `app2-renew-token-with-new-wag/` | MCP サーバーの 401 から認可サーバーを見つけ、アクセストークンが切れたら WAG を作り直して交換する |
| [アプリ③](./wag-draft-2-app/app3-central-idp-maps-roles-to-scopes/README.md) | `app3-central-idp-maps-roles-to-scopes/` | 中央 IdP が、WAG のロールを、MCP サーバーごとの scope に変換する |

アプリごとの README に、何をしているか、シーケンス図、動かし方、ケース（設定を変えた動かし方）を書きました。
共通の準備は、この README の[セットアップ](#セットアップ)にあります。

Agent は LLM を使わない MCP クライアントで、決まった順にツールを呼びます。
ロールの定義、Agent の proof-of-possession、本番向けの鍵の管理は扱いません。

## 全体の流れ

3 つのアプリに共通する流れは次のとおりです。
アプリ②③では、Agent は最初に MCP サーバーを呼び、401 から認可サーバーを見つけます（それぞれの README のシーケンス図を参照）。

```mermaid
sequenceDiagram
    autonumber
    participant Launcher as ランチャー
    participant WIP as WAG の発行関数（WIP）
    participant Agent as Agent（MCP クライアント）
    participant AS as 認可サーバー
    participant MCP as MCP サーバー
    Note over AS: WIP を一度だけ登録する（issuer と jwks_uri）
    Launcher->>Agent: Agent を作り、sub を割り当てる
    Agent->>AS: 認可サーバーのメタデータを取る（RFC 8414 の /.well-known/oauth-authorization-server）
    AS-->>Agent: token_endpoint、WAG への対応（authorization_grant_profiles_supported）
    Agent->>WIP: 発行関数を呼ぶ（aud は認可サーバー）
    WIP-->>Agent: WAG（Agent ごとの短命の JWT）
    Agent->>AS: POST /token（jwt-bearer グラント、assertion は WAG、resource は MCP サーバー）
    AS->>WIP: JWK Set を取り、WAG の署名を確かめる
    AS-->>Agent: アクセストークン（aud は MCP サーバー）。リフレッシュトークンなし
    Agent->>MCP: ツールを呼ぶ（Authorization: Bearer）
    MCP-->>Agent: ツールの結果
```

## 構成

サンプルは [`wag-draft-2-app/`](./wag-draft-2-app/) にあります。
アプリごとのディレクトリの下に、ロールごとのパッケージがあり、それぞれが別のプロセスで動いて、HTTPS でだけやり取りします。

```text
wag-draft-2-app/
├── package.json                 npm workspaces のルート。起動のスクリプト
├── op-flow.json                 認可サーバーに生成させる機能とステップ。3 つのアプリで共通
├── certs/                       npm run certs が作る証明書と、各サーバーが初回に作る署名鍵（Git には入れない）
├── trace/                       動きの記録と、それを一歩ずつ見る HTML とサーバー。どのロールの仕組みでもない、見るための道具
├── traces/                      動かすと作られる動きの記録（Git には入れない）
├── app1-exchange-wag-and-call-mcp/          アプリ①
│   ├── agent-platform/                     WIP（WAG の発行関数）、ランチャー、Agent のランタイム、ケース
│   ├── authorization-server/               認可サーバー。src/oidc-provider/ は CLI の生成コード（core を含む）
│   └── mcp-server/                         MCP サーバー
├── app2-renew-token-with-new-wag/           アプリ②。アプリ①と同じ 3 つ
└── app3-central-idp-maps-roles-to-scopes/   アプリ③
    ├── agent-platform/                     プラットフォーム Acme と Globex
    ├── central-idp/                        中央 IdP。src/oidc-provider/ は CLI の生成コード（core を含む）
    ├── mcp-server-x-tickets/               MCP サーバー X（チケット）
    └── mcp-server-y-logs/                  MCP サーバー Y（ログ）
```

| アプリ | ロール | URL |
|---|---|---|
| ① | WIP（agent-platform の中） | `https://localhost:4101` |
| ① | 認可サーバー | `https://localhost:4102` |
| ① | MCP サーバー | `https://localhost:4103/mcp` |
| ② | WIP（agent-platform の中） | `https://localhost:4201` |
| ② | 認可サーバー | `https://localhost:4202` |
| ② | MCP サーバー | `https://localhost:4203/mcp` |
| ③ | WIP Acme（agent-platform の中） | `https://localhost:4301` |
| ③ | 中央 IdP | `https://localhost:4302` |
| ③ | MCP サーバー X | `https://localhost:4303/mcp` |
| ③ | MCP サーバー Y | `https://localhost:4304/mcp` |
| ③ | WIP Globex（agent-platform の中） | `https://localhost:4305` |

WIP の URL は、ふつうの設定のときのものです。
[ケース](#ケースを選ぶ)によっては、ほかの URL で待ち受けます。
アプリ①の `unregistered-iss` は `https://localhost:4109`、アプリ③の `unregistered-issuer` は `https://localhost:4309` で、どちらも認可サーバーに登録していない issuer です。
アプリ③の WIP Globex は、ケース `globex` でだけ待ち受けます（そのとき WIP Acme は待ち受けません）。

プラットフォームのパッケージ（`agent-platform/`）は、WIP、ランチャー、Agent のランタイムを一つのプロセスに入れています。
WIP は、ランタイムから呼ばれる関数（WAG の発行関数）として WAG を発行し、issuer の URL の下で openid-configuration と JWK Set を HTTPS で公開します。
署名は、[Anthropic の実装例](https://platform.claude.com/docs/en/managed-agents/accept-workload-authorization-grants)と同じく ES256 で、WAG の有効期間も同じく 45 秒です（アプリ②だけは 10 秒）。

認可サーバーは、[maronn-openid-connect](https://github.com/maronnjapan/maronn-openid-connect) の CLI が生成した OpenID Provider です。
`src/oidc-provider/` は、`package.json` の CLI 0.24.0 で生成したコードに、[少しの変更](#生成コードに入れた変更)を入れたものです。
以前は npm のパッケージ `@maronn-openid-connect/core` にあった処理も、生成コードの `src/oidc-provider/core/` に入っています。
実行時に使う maronn-openid-connect のパッケージは、WAG の検証の関数を持つ `@maronn-openid-connect/experimental` だけです。

生成させるものは、WAG を試すのに要る最小限にしました。
[`op-flow.json`](./wag-draft-2-app/op-flow.json)（CLI のフロー文書）に書き、3 つのアプリで共通に使います。

| | 内容 |
|---|---|
| 有効にした機能 | `wag-draft-02`（WAG の引き換え）と `oauth-authorization-server-metadata`（Agent が最初に読む RFC 8414 のメタデータ） |
| 外した機能 | 既定で有効な残りの機能すべて（PKCE の必須化、リフレッシュトークン、クライアントクレデンシャル、イントロスペクション、失効、Request Object、`form_post`、Implicit Flow、Hybrid Flow） |
| 外したステップ | `/token` の ID トークンの発行と `acr`・`amr` の決定、`/authorize` の `id_token_hint` の検証、`prompt=none`、SSO |

`/authorize`、`/login`、`/consent`、`/userinfo` と、`core/` のうち外した機能の分は、WAG では使いませんが、CLI では外せないので残っています。
メタデータにも、これらのエンドポイントや ID トークンの項目が載ります。
クライアントもユーザーも登録していないので、`/authorize` からトークンを得ることはできません。

CLI を更新したときは、認可サーバーのパッケージで次を実行します。

- `npm run generate` は、`src/oidc-provider/` を生成し直します（CLI の `--update`）。このサンプルが変えたファイルは上書きせずに残し、一覧で示します。
- `npm run generate:fresh` は、手を入れていない生成コードを `.generated/oidc-provider/` に作ります（Git には入れない）。残したファイルに新しい版の変更を移すときに、見比べます。

新しい CLI で必須のステップやエンドポイントが増えていると、`op-flow.json` に足りないものを示すエラーで止まるので、書き足します。

認可サーバーは、メタデータを RFC 8414 の `/.well-known/oauth-authorization-server` と、OpenID Connect Discovery の `/.well-known/openid-configuration` の両方で、同じ文書として返します。
前者は、機能 `oauth-authorization-server-metadata`（[maronn-openid-connect#309](https://github.com/maronnjapan/maronn-openid-connect/pull/309)）が生成したエンドポイントです。

## セットアップ

### 用意するもの

- Node.js 22 以上（npm を含む）
- `openssl`（証明書を作るため）
- macOS か Linux のシェル（`npm` のスクリプトが `VAR=value コマンド` の形を使うため。Windows では WSL を使う）
- 空いているポート 4101〜4103、4109、4201〜4203、4301〜4305、4309（動きの記録をサーバーで見るときは 4000 も）

### 依存と証明書の準備

```bash
git clone -b wag-draft-2-app https://github.com/maronnjapan/sample-id-app.git
```

```bash
cd sample-id-app/wag-draft-2-app
```

```bash
npm install
```

```bash
npm run certs
```

`npm install` は、npm workspaces で 11 個のパッケージの依存をまとめて入れます。
以降のコマンドも、断りがなければ `wag-draft-2-app/` で実行します。

`npm run certs` は、`localhost` の自己署名証明書と秘密鍵を `certs/` に作ります（有効期間は 365 日）。
WAG の `iss` は https の URL でなければならない（§5.1）ので、どのサーバーもこの証明書で HTTPS を待ち受けます。
各パッケージの `npm start` は、`NODE_EXTRA_CA_CERTS` でこの証明書を信頼させます。

WIP と認可サーバーは、署名鍵を初めて起動したときに作り、`certs/` に PEM で保存します（`app1-wip-key.pem`、`app1-as-key.pem` など）。
次に起動したときも同じ鍵を使い、`kid` は公開鍵の JWK Thumbprint（RFC 7638）です。
起動したままの認可サーバーは WIP の JWK Set を 5 分キャッシュし、知らない `kid` でも取り直さないので、WIP が起動のたびに鍵を作り直すと、認可サーバーが検証に失敗するからです。
MCP サーバー（jose の `createRemoteJWKSet`）は知らない `kid` なら取り直しますが、前回の取得から 30 秒は取り直さないので、認可サーバーの鍵も同じように保存します。
鍵を作り直したいときは、サーバーを止めて `certs/` の `*-key.pem`（`localhost-key.pem` 以外）を消します。

型の検査は `npm run typecheck` で、11 個のパッケージをまとめて実行できます。

## 動かし方

### アプリを動かす

```bash
npm run app1
```

```bash
npm run app2
```

```bash
npm run app3
```

`npm run app1` は、認可サーバーと MCP サーバーを起動し、ポートが待ち受けを始めたら `agent-platform` を動かします。
`agent-platform` は、ふつうの設定で流れを一度動かし、期待どおりなら ✔ を表示してサーバーを止め、終了コード 0 で終わります。
期待と違えば、終了コード 1 で終わります。
その間、どのロールが何をしたかを端末に表示し、終わる前に、その回に通った経路を、ブラウザで一歩ずつ見られる HTML にまとめます（[動きを見る](#動きを見る)）。
`app2`、`app3` も同じです。

### ケースを選ぶ

合わない WAG を拒否するところなどは、ふつうの設定から設定を変えた動かし方（ケース）で見ます。
ケースは、引数で選びます。

```bash
npm run app1 wrong-key
```

`wrong-key` は、WIP が JWK Set に載せていない鍵で WAG に署名するケースで、認可サーバーは 400 `invalid_grant` で断ります。
選べるケースと、それぞれの設定と期待は、アプリごとの README の「ケース」にあります（[アプリ①](./wag-draft-2-app/app1-exchange-wag-and-call-mcp/README.md#ケース)、[アプリ②](./wag-draft-2-app/app2-renew-token-with-new-wag/README.md#ケース)、[アプリ③](./wag-draft-2-app/app3-central-idp-maps-roles-to-scopes/README.md#ケース)）。
一覧にないケースを付けると、選べるケースを表示して、終了コード 1 で終わります。

`all` を付けると、すべてのケースを一つずつ動かし、最後に結果をまとめて表示します。
すべて期待どおりなら `10/10 件が期待どおり` のように表示して、終了コード 0 で終わります。

```bash
npm run app1 all
```

`npm run app2 all` は、WAG の期限切れのケースで 71 秒待つので、終わるまでに 1 分半ほどかかります。

### サーバーを起動したままにする

```bash
npm run app1:servers
```

`npm run app1:servers` は、認可サーバーと MCP サーバーを起動したままにします（`app2:servers`、`app3:servers` も同じ）。
別のターミナルで `agent-platform` のディレクトリに入り、`npm start` を実行すると、`agent-platform` だけを何度でも動かせます。
ケースは `npm start` の引数で選びます（`npm start wrong-key`、`npm start all`）。

```bash
cd app1-exchange-wag-and-call-mcp/agent-platform && npm start
```

どのパッケージも証明書を `../../certs/` から読むので、パッケージのディレクトリの外からは `npm start` で起動できません（ルートからは `npm start -w @wag-app1/agent-platform` のように `-w` を付けます）。

### 動きを見る

`npm run app1` などは、どのロールが何をしたか、どのリクエストを送り、どう応答したかを、起きた順に端末に表示します。
次は、アプリ①で Agent が WAG をアクセストークンに引き換えるところです。

```text
[agent-platform] Agent「Ticket triage」: WAG を jwt-bearer グラントでトークンエンドポイントに出す（resource は https://localhost:4103/mcp）。client_id もクライアント認証も送らない
[as] POST /token（Agent「Ticket triage」から）
[as]   WAG を受け取った（署名はまだ確かめていない）: typ oauth-wag+jwt、iss https://localhost:4101、sub agent/09d1458b...、aud https://localhost:4102、scope tickets:read、jti 1e28b259...、45 秒後に切れる
[agent-platform] WIP: GET /jwks.json（認可サーバーから） → 200 JWK Set（鍵 1 個）
[as]   WAG は登録 acme-platform に一致し、その登録の鍵で署名を確かめた。typ、aud、期限などのクレームも合っている
[as]   jti 1e28b259... を使用済みとして覚えた
[as]   登録 acme-platform の方針: この WIP の Agent には、どれにも scope tickets:read と resource https://localhost:4103/mcp を許可する
[as]   アクセストークンを発行した: sub acme-platform:agent/09d1458b...、aud https://localhost:4103/mcp、scope tickets:read、105 秒後に切れる
[as]   → 200 access_token
```

- 先頭の `[as]` などは、その行を出したプロセスです。`agent-platform` の行には、続けて、どのロール（WIP、ランチャー、Agent。アプリ③では中央 IdP の管理者も）の行かを書きます。
- `POST /token（Agent「Ticket triage」から）` は、サーバーが受けたリクエストと、それを送ったロールです。字下げした行は、応答するまでにそのサーバーがしたことで、`→` の行が応答です。途中に何もない短いやり取りは、`GET /jwks.json（認可サーバーから） → 200 JWK Set（鍵 1 個）` のように 1 行にします。
- UUID は、端末では先頭の 8 文字に縮めます（`09d1458b...`）。記録には元の値が残ります。

端末では、流れが速すぎて追いにくく、リクエストの中身も見えません。
そこで `agent-platform` は、ケースを一つ動かすごとに、その回のすべてのプロセスの動きを HTML にまとめ、その場所を表示します。
ふつうの設定の回は `traces/app1.html` に、ケースを選んだ回は `traces/app1-<ケース>.html`（例: `traces/app1-wrong-key.html`）に書きます。
アプリ②③も同じです。

```text
動きの記録: http://localhost:4000/app1.html（npm run trace で起動したサーバー）
  ファイル: file:///…/wag-draft-2-app/traces/app1.html
```

ファイルをそのままブラウザで開くか、記録を見せるサーバーを起動して開きます。

```bash
npm run trace
```

`npm run trace` は、`traces/` の記録を `http://localhost:4000/` で見せるサーバーを起動します。
`/` は一覧で、アプリごとに、記録のあるケースが、変えた設定、結果（✔、✘）、記録した時刻とともに並びます。
サーバーは開くたびに `traces/` を読み直すので、起動したままアプリを動かし直し、ブラウザで再読み込みすれば、最新の回が見られます。
ブラウザから開くので、証明書の要らない HTTP で待ち受けます。

どちらで開いても、シーケンス図の上で、一歩ずつ進めて見られます。

- 図には、リクエスト（実線）、応答（破線。400 以上は赤）、同じプロセスの中の関数の呼び出し（紫。WAG の発行関数など）を、起きた順に並べます。MCP の SDK が裏で送る `notifications/initialized` と、SSE を開く GET は省きます。
- 選んだ一歩について、何をしたかを 1〜2 行で説明し、実際の値を出します。値は、URL、`Authorization` と `WWW-Authenticate` のヘッダー、フォームと JSON の本文、WAG とアクセストークンを復号したヘッダーとクレーム（`exp` などには、何秒後かを添える）です。400 以上の応答では、`error_description` を理由として添えます。
- 図に出るのは、その回に実際に通った経路だけです。上にケースの名前、変えた設定、期待を出し、図の最後に結果（✔、✘）の行があります。

← → で一歩ずつ進みます。
図の行を押しても移れます。

記録の元は、各プロセスが書く `traces/<アプリ>/<プロセス>.jsonl`（1 行に 1 つの JSON）です。
`traces/` は Git に入れず、動かすたびに作り直します。
`:servers` でサーバーを起動したままにしたときも、ケースを動かすたびに、その回の動きと、サーバーの起動時の設定だけをまとめます。
記録は動きを見るためだけのもので、どのロールの仕組みにも関わりません（[`trace/`](./wag-draft-2-app/trace/)）。

### うまく動かないとき

| 症状 | 原因と対処 |
|---|---|
| `Error: listen EADDRINUSE` | そのポートを、ほかのプロセスが使っている。前に起動したサーバーが残っていれば止める。 |
| `Error: ENOENT: no such file or directory, open '../../certs/localhost-key.pem'` | 証明書がない。`wag-draft-2-app/` で `npm run certs` を実行する。 |
| `fetch failed` と `self-signed certificate` が出る | `NODE_EXTRA_CA_CERTS` が付いていない。パッケージは `npm start` で起動する。 |
| `:servers` で起動したまま WIP の鍵（`*-wip-key.pem`）を消したあと、トークンの交換が `invalid_grant`（`the assertion signature cannot be verified ...`）になる | 認可サーバーは WIP の JWK Set を 5 分キャッシュし、知らない `kid` でも取り直さない。認可サーバーも起動し直す。 |

## 生成コードに入れた変更

認可サーバーの WAG の処理は、生成コードの `src/oidc-provider/features/wag-draft-02/redemption.ts` にあります。
ライブラリのドキュメントは、段を差し替えたり、間に独自の確認を挟んだりするときは、生成された `redemption.ts` を編集するよう勧めています。
このサンプルが変えたところには、どれも `[このサンプルで足したところ]` か `[このサンプルで変えたところ]` のコメントを付けました。

| ファイル | 変更 | 理由 |
|---|---|---|
| アプリ①②の `redemption.ts` | 署名とクレームを確かめた直後に、`src/replay.ts` の `rejectReplayedWagDraft02` を呼ぶ | 生成コードは `jti` を覚えない（§9 の未決の論点）。このサンプルでは、同じ WAG の再提示を `invalid_grant` で拒否すると決めた |
| アプリ③の `redemption.ts` | 上と同じ jti の確認に加えて、登録の方針（`permissions`）とリソース・scope の照合を、`src/policy.ts` の `decideCentralIdpGrant` に差し替え、判定を記録する | 中央 IdP の変換表と個別設定で決め、許可した分だけの scope を発行できるようにする（生成コードは、一部でも許可していなければ `invalid_scope` にする）。WAG が主張していない scope を求められたときに `invalid_scope` にするのは、生成コードと同じ |
| アプリ③の `config.ts` | 登録の型の `permissions` を `roleTable` に差し替える | 登録ごとに変換表を持たせる |

`jti` は、登録の id と組にして、WAG を受け付けられる間（`exp` に時刻のずれの 60 秒を足した時刻まで）だけメモリーに覚えます。
署名とクレームを確かめてから覚えるので、偽の WAG で他人の `jti` を使用済みにすることはできません。
覚えるのはリソースと scope を判定する前なので、`invalid_target` や `invalid_scope` で拒否した WAG も使用済みになります。
盗まれた WAG で、どのリソースや scope なら通るかを何度も試されないようにするためです。

## 手元で動かすための割り切り

- 鍵（WIP の ES256、認可サーバーの RS256）は、`certs/` に暗号化せずに PEM で保存します。鍵の入れ替え（ローテーション）もしません。
- WIP の登録と変換表はコードに書きます。個別設定、使った `jti`、判定の記録はメモリーにだけあり、再起動すると消えます。
- 管理者の API のトークンは、固定の値（`local-admin-token`）です。
- 証明書は自己署名で、`localhost` だけに使えます。
- 認可サーバーが許す時刻のずれ（60 秒）は、ライブラリの定数（`WAG_DRAFT_02_CLOCK_SKEW_SEC`）で、設定では変えられません。
