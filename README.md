# Workload Authorization Grant（draft-02）を 3 つのアプリで試すサンプル

このブランチは、Workload Authorization Grant（以下 WAG）の一連の流れを、3 つのアプリで手元で動かして試すサンプルです。
従っている仕様は、IETF の個人ドラフトの第 2 版 [draft-carleton-workload-authz-grant-02](https://www.ietf.org/archive/id/draft-carleton-workload-authz-grant-02.txt) です。
文中の「§」は、draft-02 の節の番号です。

WAG では、Agent を動かすプラットフォームの Workload Identity Provider（以下 WIP）が、Agent ごとに短命の JWT（WAG）を発行します。
認可サーバーは WIP を一度登録するだけで、初めて見る Agent にも、WAG と引き換えにアクセストークンを発行します。

| アプリ | 試すこと |
|---|---|
| [アプリ①](#アプリ-wag-を交換してリソースサーバーを呼ぶ) | Agent が WAG を作り、アクセストークンに交換して MCP サーバーを呼ぶ。合わない WAG を認可サーバーが拒否する |
| [アプリ②](#アプリ-アクセストークンが切れたら-wag-を作り直す) | MCP サーバーの 401 から認可サーバーを見つけ、アクセストークンが切れたら WAG を作り直して交換する |
| [アプリ③](#アプリ-中央-idp-がロールを-mcp-サーバーと-scope-に変換する) | 中央 IdP が、WAG のロールを、MCP サーバーごとの scope に変換する |

Agent は LLM を使わない MCP クライアントで、決まった順にツールを呼びます。
ロールの定義、Agent の proof-of-possession、本番向けの鍵の管理は扱いません。

## 構成

サンプルは [`wag-draft-2-app/`](./wag-draft-2-app/) にあります。
アプリごとのディレクトリの下に、ロールごとのパッケージがあり、それぞれが別のプロセスで動いて、HTTPS でだけやり取りします。

```text
wag-draft-2-app/
├── package.json                 npm workspaces のルート。起動のスクリプト
├── certs/                       npm run certs が作る証明書と、各サーバーが初回に作る署名鍵（Git には入れない）
├── app1-exchange/
│   ├── platform/                WIP（WAG の発行関数）、ランチャー、Agent のランタイム、確かめること
│   ├── authorization-server/    認可サーバー。src/oidc-provider/ は CLI の生成コード
│   └── resource-server/         MCP サーバー
├── app2-renewal/                アプリ①と同じ 3 つ
└── app3-central-idp/
    ├── platform/                プラットフォーム Acme と Globex
    ├── central-idp/             中央 IdP。src/oidc-provider/ は CLI の生成コード
    ├── mcp-server-x/            MCP サーバー X（チケット）
    └── mcp-server-y/            MCP サーバー Y（ログ）
```

| アプリ | ロール | URL |
|---|---|---|
| ① | WIP（platform の中） | `https://localhost:4101` |
| ① | 認可サーバー | `https://localhost:4102` |
| ① | MCP サーバー | `https://localhost:4103/mcp` |
| ② | WIP（platform の中） | `https://localhost:4201` |
| ② | 認可サーバー | `https://localhost:4202` |
| ② | MCP サーバー | `https://localhost:4203/mcp` |
| ③ | WIP Acme（platform の中） | `https://localhost:4301` |
| ③ | 中央 IdP | `https://localhost:4302` |
| ③ | MCP サーバー X | `https://localhost:4303/mcp` |
| ③ | MCP サーバー Y | `https://localhost:4304/mcp` |
| ③ | WIP Globex（platform の中） | `https://localhost:4305` |

確かめることの「未登録の iss」では、認可サーバーに登録していない issuer（アプリ①は `https://localhost:4109`、アプリ③は `https://localhost:4309`）の名前で WAG を作ります。このポートでは何も待ち受けません。

プラットフォームのパッケージ（`platform/`）は、WIP、ランチャー、Agent のランタイムを一つのプロセスに入れています。
WIP は、ランタイムから呼ばれる関数（WAG の発行関数）として WAG を発行し、issuer の URL の下で openid-configuration と JWK Set を HTTPS で公開します。
署名は、[Anthropic の実装例](https://platform.claude.com/docs/en/managed-agents/accept-workload-authorization-grants)と同じく ES256 で、WAG の有効期間も同じく 45 秒です（アプリ②だけは 10 秒）。

認可サーバーは、[maronn-openid-connect](https://github.com/maronnjapan/maronn-openid-connect) の CLI が生成した OpenID Provider です。
`--enable wag-draft-02` で WAG の機能を入れ、使わない機能（リフレッシュトークン、クライアントクレデンシャルなど）は外しました。
このサンプルで生成コードに入れた変更は、[生成コードに入れた変更](#生成コードに入れた変更)にまとめました。
認可サーバーのパッケージで `npm run generate` を実行すると、同じ生成コードを `.generated/oidc-provider/` に作ります（Git には入れない）。
`src/oidc-provider/` を上書きしないので、CLI を更新したときは、`.generated/` と見比べて変更を移してください。

## 動かし方

### 用意するもの

- Node.js 22 以上（npm を含む）
- `openssl`（証明書を作るため）
- macOS か Linux のシェル（`npm` のスクリプトが `VAR=value コマンド` の形を使うため。Windows では WSL を使う）
- 空いているポート 4101〜4103、4201〜4203、4301〜4305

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

`npm install` は、npm workspaces で 10 個のパッケージの依存をまとめて入れます。
以降のコマンドも、断りがなければ `wag-draft-2-app/` で実行します。

`npm run certs` は、`localhost` の自己署名証明書と秘密鍵を `certs/` に作ります（有効期間は 365 日）。
WAG の `iss` は https の URL でなければならない（§5.1）ので、どのサーバーもこの証明書で HTTPS を待ち受けます。
各パッケージの `npm start` は、`NODE_EXTRA_CA_CERTS` でこの証明書を信頼させます。

WIP と認可サーバーは、署名鍵を初めて起動したときに作り、`certs/` に PEM で保存します（`app1-wip-key.pem`、`app1-as-key.pem` など）。
次に起動したときも同じ鍵を使い、`kid` は公開鍵の JWK Thumbprint（RFC 7638）です。
起動したままの認可サーバーは WIP の JWK Set を 5 分キャッシュし、知らない `kid` でも取り直さないので、WIP が起動のたびに鍵を作り直すと、認可サーバーが検証に失敗するからです。
MCP サーバー（jose の `createRemoteJWKSet`）は知らない `kid` なら取り直しますが、前回の取得から 30 秒は取り直さないので、認可サーバーの鍵も同じように保存します。
鍵を作り直したいときは、サーバーを止めて `certs/` の `*-key.pem`（`localhost-key.pem` 以外）を消します。

型の検査は `npm run typecheck` で、10 個のパッケージをまとめて実行できます。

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

`npm run app1` は、認可サーバーと MCP サーバーを起動し、ポートが待ち受けを始めたらプラットフォームを動かします。
プラットフォームは、流れをひととおり動かして途中の値を表示したあと、「確かめること」を順に実行し、結果を ✔ と ✘ で表示します。
すべて期待どおりなら、`10/10 件が期待どおり` のように表示してサーバーを止め、終了コード 0 で終わります。
一つでも期待と違えば、終了コード 1 で終わります。
`app2`、`app3` も同じです。

`npm run app2` は、WAG の期限切れを確かめるために 70 秒あまり待つので、終わるまでに 1 分半ほどかかります（[アプリ②](#アプリ-アクセストークンが切れたら-wag-を作り直す)）。

### サーバーを起動したままにする

```bash
npm run app1:servers
```

`npm run app1:servers` は、認可サーバーと MCP サーバーを起動したままにします（`app2:servers`、`app3:servers` も同じ）。
別のターミナルでプラットフォームのディレクトリに入り、`npm start` を実行すると、プラットフォームだけを何度でも動かせます。

```bash
cd app1-exchange/platform && npm start
```

どのパッケージも証明書を `../../certs/` から読むので、パッケージのディレクトリの外からは `npm start` で起動できません（ルートからは `npm start -w @wag-app1/platform` のように `-w` を付けます）。

### うまく動かないとき

| 症状 | 原因と対処 |
|---|---|
| `Error: listen EADDRINUSE` | そのポートを、ほかのプロセスが使っている。前に起動したサーバーが残っていれば止める。 |
| `Error: ENOENT: no such file or directory, open '../../certs/localhost-key.pem'` | 証明書がない。`wag-draft-2-app/` で `npm run certs` を実行する。 |
| `fetch failed` と `self-signed certificate` が出る | `NODE_EXTRA_CA_CERTS` が付いていない。パッケージは `npm start` で起動する。 |
| `:servers` で起動したまま WIP の鍵（`*-wip-key.pem`）を消したあと、トークンの交換が `invalid_grant`（`the assertion signature cannot be verified ...`）になる | 認可サーバーは WIP の JWK Set を 5 分キャッシュし、知らない `kid` でも取り直さない。認可サーバーも起動し直す。 |

## アプリ① WAG を交換してリソースサーバーを呼ぶ

### 流れ

```mermaid
sequenceDiagram
    autonumber
    participant Launcher as ランチャー
    participant WIP as WAG の発行関数（WIP、4101）
    participant Agent as Agent（ランタイム）
    participant AS as 認可サーバー（4102）
    participant RS as MCP サーバー（4103）
    Note over WIP: 署名用の鍵（ES256）を certs/ から読む（なければ作って保存する）
    Note over AS: 起動時に WIP を登録する（issuer と jwks_uri）
    Launcher->>Agent: Agent を作り、sub（agent/UUID）を割り当てる
    Agent->>WIP: 発行関数を呼ぶ（aud は認可サーバー、scope）
    WIP-->>Agent: WAG（typ は oauth-wag+jwt）
    Agent->>AS: POST /token（jwt-bearer、assertion、resource）。クライアント認証なし
    AS->>WIP: GET /jwks.json
    AS-->>Agent: アクセストークン（JWT、aud は MCP サーバー）。リフレッシュトークンなし
    Agent->>RS: POST /mcp（Authorization: Bearer）
    RS->>AS: GET /.well-known/jwks.json
    RS-->>Agent: ツールの結果
```

- **ランチャー**（[`launcher.ts`](./wag-draft-2-app/app1-exchange/platform/src/launcher.ts)）：Agent を作るたびに `agent/<UUID>` を割り当て、割り当てた値を二度と使いません（§4）。
- **WAG の発行関数**（[`wip.ts`](./wag-draft-2-app/app1-exchange/platform/src/wip.ts)）：署名鍵は WIP だけが使い（`certs/app1-wip-key.pem` から読む）、Agent には渡しません。ランチャーに設定した認可サーバーにだけ WAG を発行します。
- **Agent**（[`agent.ts`](./wag-draft-2-app/app1-exchange/platform/src/agent.ts)）：MCP サーバーを呼ぶ前に WAG を作り、`grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`、`assertion`、`resource` でトークンエンドポイントに出します。`client_id` もクライアント認証も送りません（§5）。
- **認可サーバー**（[`index.ts`](./wag-draft-2-app/app1-exchange/authorization-server/src/index.ts)）：WIP を設定で登録します（§6。登録の方法は仕様が決めていない）。WAG の `iss` に一致する登録の `jwks_uri` の鍵でだけ署名を確かめ（§6.1）、`typ`、`aud`、期限を確かめて、登録の方針が許可する範囲でアクセストークンを発行します。
- **MCP サーバー**（[`index.ts`](./wag-draft-2-app/app1-exchange/resource-server/src/index.ts)）：認可サーバーの JWK Set で署名を確かめ、`iss`、`aud`、期限、`typ`（`at+jwt`）を確かめます。WAG も WIP も知りません。トークンがなければ `WWW-Authenticate: Bearer realm="…"`（`error` なし）を、検証に落ちれば `error="invalid_token"` も付けた 401 を返します（RFC 6750 §3、§3.1）。

WAG の中身は次のとおりです（`npm run app1` の表示から）。

```text
header: { typ: 'oauth-wag+jwt', alg: 'ES256', kid: 'Hh43NJYAkbcEMzAnYSpjvJQj5f9Vxe7OawWz4YH5Zbo' }
claims: {
  iss: 'https://localhost:4101',
  sub: 'agent/c7ac9095-a074-4d0d-8b9e-0d0dbd947c15',
  aud: 'https://localhost:4102',
  iat: 1797151102,
  exp: 1797151147,
  jti: '99802e2a-875c-4540-970a-f3b4c3ea494e',
  nickname: 'Ticket triage',
  scope: 'tickets:read'
}
```

交換したアクセストークンの `sub` は、認可サーバーでの登録の id と WAG の `sub` を `:` でつないだ `acme-platform:agent/c7ac9095-…` です（§4）。
`aud` は求めた `resource`（`https://localhost:4103/mcp`）だけで、応答にリフレッシュトークンはありません（§5）。
`expires_in` は 105 秒で、アクセストークンは WAG の期限（45 秒）に、認可サーバーが許す時刻のずれ（60 秒）を足した時刻より後まで使えません。

### 確かめること

| 確かめること | 作り方 | 結果 |
|---|---|---|
| 正常 | そのまま交換して MCP サーバーを呼ぶ | 200。応答に `refresh_token` がなく、アクセストークンの `aud` が MCP サーバー |
| 未登録の iss | 認可サーバーに登録していない WIP（4109）が発行した WAG | 400 `invalid_grant` |
| 署名の不一致 | `iss` と `kid` は正しいまま、別の鍵で署名した WAG | 400 `invalid_grant` |
| typ 違い | `typ` を `JWT` にした WAG | 400 `invalid_grant` |
| aud 違い | `aud` をほかの認可サーバーにした WAG | 400 `invalid_grant` |
| 期限切れ | `exp` を 120 秒前にした WAG | 400 `invalid_grant` |
| jti の再利用 | 同じ WAG を 2 回交換する | 1 回目は 200、2 回目は 400 `invalid_grant` |
| 許可していない resource | `resource` を `https://localhost:4103/admin` にする | 400 `invalid_target` |
| （追加）許可していない scope | 登録の方針が許可しない `tickets:write` も `scope` に入れた WAG | 400 `invalid_scope` |
| （追加）client_id に意味を持たせない | トークンリクエストに `client_id=some-client` を付ける | 200。アクセストークンの `client_id` は `acme-platform:agent/…` のまま |

「（追加）」の 2 件は、求められた「確かめること」にはありませんが、仕様部分の実装として挙げた `invalid_scope` と `client_id` の扱いを確かめるために足しました。

`npm run app1` の「確かめること」の表示は次のとおりです。

```text
== 確かめること ==
✔ 正常: 交換して RS を呼べる。トークン応答に refresh_token がない。アクセストークンの aud が RS
    → 200。応答のキーは access_token, token_type, expires_in, scope。aud は ["https://localhost:4103/mcp"]。RS の whoami は {"sub":"acme-platform:agent/d9b07545-708d-4d2b-a4fc-e460cdd5caba","scope":"tickets:read"}
✔ 未登録の iss: invalid_grant
    → 400 invalid_grant（An administrator of the authorization server must act: no Workload Identity Provider registration matches the assertion）
✔ 署名の不一致: invalid_grant
    → 400 invalid_grant（The platform must act: the assertion signature cannot be verified with the keys registered for its issuer）
✔ typ 違い: invalid_grant
    → 400 invalid_grant（The platform must act: the assertion typ must be oauth-wag+jwt）
✔ aud 違い: invalid_grant
    → 400 invalid_grant（The platform must act: the assertion aud must be the issuer identifier of this authorization server, as a single value）
✔ 期限切れ: invalid_grant
    → 400 invalid_grant（The platform must act: the assertion has expired）
✔ jti の再利用: invalid_grant
    → 1 回目は 200、2 回目は 400 invalid_grant（The platform must act: the assertion jti has already been used）
✔ 許可していない resource: invalid_target
    → 400 invalid_target（An administrator of the authorization server must act: the agent holds no permission for the requested resource）
✔ （追加）許可していない scope: invalid_scope
    → 400 invalid_scope（An administrator of the authorization server must act: the agent holds no permission for the requested scope: tickets:write）
✔ （追加）client_id に意味を持たせない: 送っても無視して発行する
    → client_id=some-client を付けても 200。アクセストークンの client_id は acme-platform:agent/d9b07545-708d-4d2b-a4fc-e460cdd5caba

10/10 件が期待どおり
```

`error_description` は、誰が対処すべきか（認可サーバーの管理者か、プラットフォームか）で始まります（§7）。

## アプリ② アクセストークンが切れたら WAG を作り直す

### 流れ

アプリ②の Agent が最初に知っているのは、MCP サーバーの URL だけです。
認可サーバーは、MCP サーバーが返す 401 から見つけます。
アクセストークンが切れたら、リフレッシュトークンの代わりに WAG を作り直して交換します（§5 はリフレッシュトークンの発行を禁じている）。

```mermaid
sequenceDiagram
    autonumber
    participant Agent as Agent（ランタイム）
    participant WIP as WAG の発行関数（WIP、4201）
    participant AS as 認可サーバー（4202）
    participant RS as MCP サーバー（4203）
    Agent->>RS: POST /mcp（トークンなし）
    RS-->>Agent: 401。WWW-Authenticate: Bearer resource_metadata="…"
    Agent->>RS: GET /.well-known/oauth-protected-resource/mcp
    RS-->>Agent: authorization_servers、scopes_supported
    Note over Agent: 認可サーバーがランチャーに設定したものか確かめる
    Agent->>AS: GET /.well-known/oauth-authorization-server（404）、openid-configuration
    AS-->>Agent: grant_types_supported、authorization_grant_profiles_supported
    Agent->>WIP: 発行関数を呼ぶ
    WIP-->>Agent: WAG
    Agent->>AS: POST /token（jwt-bearer、resource は MCP サーバー）
    AS-->>Agent: アクセストークン（5 秒）
    Agent->>RS: POST /mcp（再試行は 1 回だけ）
    RS-->>Agent: 200
    Note over Agent,RS: アクセストークンが切れた
    Agent->>RS: POST /mcp
    RS-->>Agent: 401。error="invalid_token"
    Note over Agent: 見つけ直さず、WAG を作り直して交換し、1 回だけ再試行する
```

- **MCP サーバー**（[`index.ts`](./wag-draft-2-app/app2-renewal/resource-server/src/index.ts)）：アプリ①に、保護リソースメタデータ（RFC 9728）を足しました。URL は、リソースのパス（`/mcp`）の前に `/.well-known/oauth-protected-resource` を入れたものです（RFC 9728 §3.1）。401 の `WWW-Authenticate` には `resource_metadata` を入れ、トークンがないときは `error` を付けず、無効か期限切れのときは `error="invalid_token"` を付けます（RFC 6750 §3.1）。セッションも SSE のストリームも持たないので、`/mcp` への GET と DELETE には 405 を返します（MCP の Streamable HTTP。アプリ①③の MCP サーバーも同じ）。
- **Agent**（[`agent.ts`](./wag-draft-2-app/app2-renewal/platform/src/agent.ts)）：MCP の SDK に渡す `fetch` の中で、アクセストークンを付け、401 が返ったら取り直して 1 回だけ再試行します。認可サーバーを見つけるのは最初の 401 のときだけで、次からは前回確かめた認可サーバーを使います。見つけた認可サーバーは、ランチャーに設定したものか（信頼してよいか）と、メタデータの `authorization_grant_profiles_supported` に `urn:ietf:params:oauth:grant-profile:wag`、`grant_types_supported` に jwt-bearer があるかを確かめます（§8）。WAG で主張する scope は、401 の `scope` か、保護リソースメタデータの `scopes_supported` から選びます。期限の前に作り直す設定（`renewBeforeExpirySeconds`）もあります。
- **認可サーバー**：アプリ①と同じで、アクセストークンの有効期間だけを 5 秒にしました。

認可サーバーのメタデータは、MCP の Authorization 仕様が挙げる順に、RFC 8414 の `/.well-known/oauth-authorization-server`、OpenID Connect Discovery の `/.well-known/openid-configuration` を試します。
この認可サーバーは前者を公開していない（404 になる）ので、後者で見つかります。

### 確かめること

| 確かめること | 作り方 | 結果 |
|---|---|---|
| 初回 | トークンを持たない Agent がツールを呼ぶ | 401（`error` なし、`resource_metadata` あり）→ その URL から認可サーバーを見つける → 交換 → 再試行で 200 |
| アクセストークン切れ | 期限の前に作り直さない Agent で、期限の 1 秒後に呼ぶ | 401（`invalid_token`）→ 見つけ直さずに交換 → 再試行で 200 |
| 期限前の作り直し | 残りが 2 秒を切ったら作り直す Agent で、期限の 1.5 秒前に呼ぶ | 呼ぶ前に作り直し、401 が出ない |
| WAG 切れ | 作ってから 71 秒たった WAG を交換する | 400 `invalid_grant` |

WAG の有効期間は 10 秒ですが、認可サーバーは時刻のずれを 60 秒まで許すので、WAG が拒否されるのは `exp` から 60 秒を過ぎてから（`exp` の 61 秒後から）です。
そのため「WAG 切れ」は、WAG を作ってから 10 + 60 + 1 = 71 秒待って交換します（待つ間に、ほかの 3 件を確かめます）。

```text
[Agent Ticket triage] 401 を受け取った（resource_metadata="https://localhost:4203/.well-known/oauth-protected-resource/mcp"）
[Agent Ticket triage] 保護リソースメタデータ https://localhost:4203/.well-known/oauth-protected-resource/mcp から認可サーバー https://localhost:4202 を見つけ、メタデータ https://localhost:4202/.well-known/openid-configuration で WAG への対応を確かめた
[Agent Ticket triage] 401 を受けて、WAG を作って交換した（expires_in=5, scope=tickets:read）
[Agent Ticket triage] 1 回だけ再試行した → 200
…
== 確かめること ==
✔ 初回: トークンなしで 401（error なし）→ AS を見つける → 交換 → 再試行で成功
    → 401（error なし） → AS を発見（https://localhost:4202） → WAG を作って交換 → 再試行 200
✔ アクセストークン切れ: 401（invalid_token）→ 見つけ直さずに交換 → 再試行で成功
    → 期限の 1 秒後に呼んだ: 401（invalid_token） → WAG を作って交換 → 再試行 200
✔ 期限前の作り直し: 期限の前に作り直し、401 が出ない
    → 残りが 2 秒を切ってから呼んだ: 期限前に WAG を作って交換（401 なし）
✔ WAG 切れ: 作ってから交換するまでを WAG の期限より長く空けると、AS が 400（invalid_grant）を返す
    → 作ってから 71 秒後に交換した: 400 invalid_grant（The platform must act: the assertion has expired）

4/4 件が期待どおり
```

## アプリ③ 中央 IdP がロールを MCP サーバーと scope に変換する

### 流れ

MCP サーバーごとに認可サーバーを持たず、中央 IdP が、どの MCP サーバーのアクセストークンも発行します。
MCP サーバー X と Y は、保護リソースメタデータの `authorization_servers` に中央 IdP だけを書きます。
Agent の見つけ方と作り直し方は、アプリ②と同じです。

```mermaid
sequenceDiagram
    autonumber
    participant Agent as Agent（roles: databases-team）
    participant WIP as WIP Acme（4301）
    participant IdP as 中央 IdP（4302）
    participant X as MCP サーバー X（4303）
    participant Y as MCP サーバー Y（4304）
    Agent->>X: POST /mcp（トークンなし）
    X-->>Agent: 401（resource_metadata）
    Note over Agent: X の保護リソースメタデータから中央 IdP を見つけ、確かめる
    Agent->>WIP: 発行関数を呼ぶ（WAG に roles が入る）
    Agent->>IdP: POST /token（resource は X）
    Note over IdP: Acme の変換表で roles を X の scope に変換し、判定を記録する
    IdP-->>Agent: X 向けのアクセストークン
    Agent->>X: 再試行 → 200
    Agent->>Y: POST /mcp（トークンなし）
    Y-->>Agent: 401（resource_metadata）
    Note over Agent: Y が案内する中央 IdP は確かめ済みなので、その情報を使う
    Agent->>WIP: 新しい WAG を作る（jti は別の値）
    Agent->>IdP: POST /token（resource は Y）
    IdP-->>Agent: Y 向けのアクセストークン
    Agent->>Y: 再試行 → 200
```

- **ランチャー**（[`launcher.ts`](./wag-draft-2-app/app3-central-idp/platform/src/launcher.ts)）：Agent ごとにロールを設定で持ちます（[`index.ts`](./wag-draft-2-app/app3-central-idp/platform/src/index.ts) の `ACME_AGENTS`）。WIP（[`wip.ts`](./wag-draft-2-app/app3-central-idp/platform/src/wip.ts)）が、それを WAG の `roles` クレームに入れます。`roles` は仕様が意味を定めないクレームで（§5.1 は追加のクレームを許す）、名前は §6.2.1 の例に合わせました。ロールそのものの定義は扱いません。
- **Agent**（[`agent.ts`](./wag-draft-2-app/app3-central-idp/platform/src/agent.ts)）：アプリ②の Agent に、確かめた認可サーバーの情報を MCP サーバーの間で共有する仕組みを足しました。Y の保護リソースメタデータが案内する認可サーバーが確かめ済みなら、メタデータを取り直しません。

アクセストークンの `aud` は MCP サーバー一つだけなので、Agent は MCP サーバーごとにアクセストークンを持ちます。
jti の再提示を拒否するので、MCP サーバーごとに新しい WAG を作ります。

### 中央 IdP の判定

中央 IdP（[`index.ts`](./wag-draft-2-app/app3-central-idp/central-idp/src/index.ts)、[`policy.ts`](./wag-draft-2-app/app3-central-idp/central-idp/src/policy.ts)）は、WIP の登録ごとに変換表を持ち、WAG の `roles` を、MCP サーバーと scope に変換します。

| 登録 | ロールの値 | MCP サーバー X | MCP サーバー Y |
|---|---|---|---|
| `acme-platform`（4301） | `databases-team` | `tickets:read comments:write` | `logs:read logs:write` |
| `acme-platform`（4301） | `frontend-team` | `tickets:read` | （なし） |
| `globex-platform`（4305） | `auditors` | （なし） | `logs:read` |

1. `resource` がなければ `invalid_target` で拒否します。
2. その Agent（登録と `sub` の組）に個別設定があれば、それを使い、変換表は見ません。管理者は `PUT /admin/agent-permissions` で個別設定を入れます。
3. 個別設定がなければ、WAG の `roles` のうち、その登録の変換表にある値について、そのリソースの scope を合わせます。表にない値は無視します。
4. そのリソースで許可する scope がなければ、`invalid_target` で拒否します。
5. WAG が `scope` を主張していて、トークンリクエストの `scope` にそこにない値があれば、`invalid_scope` で拒否します。WAG の `scope` は、WIP がそのリクエストに主張するもので（§5.1）、生成コードの照合も同じ扱いです。WAG に `scope` がなければ、トークンリクエストの `scope` を次の 6. で絞ります（生成コードは、この場合も `invalid_scope` にする）。
6. 求められた scope（トークンリクエストの `scope`、なければ WAG の `scope`）のうち、許可した分だけを発行します（§5.1 の MAY）。求められていなければ、許可した分をすべて発行します。許可した分が一つもなければ `invalid_scope` で拒否します。

ロールの値は、それを出した WIP の中でだけ意味を持つので、変換表は登録ごとに持ちます（§6.2）。
Globex が `databases-team` を出しても、Globex の変換表にはないので、何も許可されません。

中央 IdP は、発行したときも拒否したときも、判定を記録します（[`decision-log.ts`](./wag-draft-2-app/app3-central-idp/central-idp/src/decision-log.ts)）。
記録には、WAG の `iss`、`sub`、`roles`、署名を確かめたか、一致した登録、求めた `resource` と scope、根拠（個別設定か変換表か、使ったロールと無視したロール）、結果が入ります。
管理者は `GET /admin/decisions` で読めます（`Authorization: Bearer local-admin-token`）。

```json
{"at":"2026-12-13T08:09:41.312Z","verified":true,"iss":"https://localhost:4301","sub":"agent/df0b806c-6a31-4ce5-8bdd-87cbbd55bf42","roles":["databases-team"],"resource":"https://localhost:4303/mcp","requestedScope":"tickets:read comments:write tickets:write","registration":"acme-platform","basis":{"source":"role-table","usedRoles":["databases-team"],"ignoredRoles":[]},"result":"granted","scope":"tickets:read comments:write"}
```

MCP サーバー X と Y（[X](./wag-draft-2-app/app3-central-idp/mcp-server-x/src/index.ts)、[Y](./wag-draft-2-app/app3-central-idp/mcp-server-y/src/index.ts)）は、アプリ②の MCP サーバーに、ツールごとの scope の確認を足しました。
scope が足りないツールを呼ぶと、403 と `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` を返します（RFC 6750 §3.1）。
JSON-RPC の batch（配列）で送られても、中のツールの呼び出しをすべて確かめます。念のため、ツールの中でも同じ確認をします。

| MCP サーバー | ツール | 要る scope |
|---|---|---|
| X | `whoami` | なし |
| X | `list_tickets` | `tickets:read` |
| X | `add_comment` | `comments:write` |
| X | `close_ticket` | `tickets:write` |
| Y | `whoami` | なし |
| Y | `search_logs` | `logs:read` |
| Y | `delete_logs` | `logs:write` |

### 確かめること

| 確かめること | 作り方 | 結果 |
|---|---|---|
| 変換表で許可した scope だけが入る | `databases-team` の Agent が、X の `scopes_supported` の 3 つを WAG で主張する | アクセストークンの scope は `tickets:read comments:write`。`close_ticket` は 403 `insufficient_scope` |
| 個別設定が変換表より先に効く | `databases-team` の Agent に、X で `tickets:read tickets:write` の個別設定を入れる | X は `tickets:read tickets:write`。Y は 400 `invalid_target`（変換表は見ない） |
| 未登録の issuer | 登録していない WIP（4309）の WAG | 400 `invalid_grant` |
| 期限切れ | `exp` を過去にした WAG | 400 `invalid_grant` |
| jti の再利用 | 同じ WAG を X と Y に使う | X は 200、Y は 400 `invalid_grant` |
| 許可のない resource | `frontend-team` の Agent が Y を求める | 400 `invalid_target` |
| 表にないロール値 | `marketing` の Agent が X を求める | 400 `invalid_target` |
| 別の issuer が出した同名ロール | Globex の `databases-team` の Agent が X を求める | 400 `invalid_target`（Globex の `auditors` は Y で 200） |
| X 向けのトークンを Y で使う | X 向けのアクセストークンで Y を呼ぶ | Y が 401 `invalid_token` |
| （追加）WAG が主張していない scope を求める | WAG は `tickets:read` だけを主張し、トークンリクエストで `tickets:read comments:write` を求める | 400 `invalid_scope` |
| （追加）batch で scope の確認を素通りしない | `frontend-team`（X は `tickets:read` だけ）のトークンで、`close_ticket` を配列に入れて送る | 403 `insufficient_scope` |
| 判定の記録が残る | `GET /admin/decisions` を読む | 発行も拒否も、根拠とともに残っている |

「（追加）」の 2 件は、求められた「確かめること」にはありませんが、レビューで見つけて直した問題が戻らないように足しました。

```text
== 確かめること ==
✔ 変換表で許可した scope だけがアクセストークンに入る
    → WAG で X の scopes_supported（tickets:read comments:write tickets:write）を主張し、アクセストークンの scope は「tickets:read comments:write」。close_ticket（tickets:write）は 403 insufficient_scope
✔ (iss, sub) の個別設定が、変換表より先に効く
    → 個別設定 {"https://localhost:4303/mcp":["tickets:read","tickets:write"]} を入れた Agent は、X で 200（scope「tickets:read tickets:write」）、Y で 400 invalid_target（An administrator of the authorization server must act: the agent holds no permission for the requested resource）
✔ 未登録の issuer: invalid_grant
    → 400 invalid_grant（An administrator of the authorization server must act: no Workload Identity Provider registration matches the assertion）
✔ 期限切れ: invalid_grant
    → 400 invalid_grant（The platform must act: the assertion has expired）
✔ jti の再利用: invalid_grant
    → 1 回目（X）は 200（scope「tickets:read comments:write」）、同じ WAG の 2 回目（Y）は 400 invalid_grant（The platform must act: the assertion jti has already been used）
✔ 許可のない resource: invalid_target
    → X は 200（scope「tickets:read」）、Y は 400 invalid_target（An administrator of the authorization server must act: the agent holds no permission for the requested resource）
✔ 表にないロール値: 許可にならない（invalid_target）
    → 400 invalid_target（An administrator of the authorization server must act: the agent holds no permission for the requested resource）
✔ 別の issuer が出した同名ロール: 許可にならない（invalid_target）
    → Globex の databases-team は X で 400 invalid_target（An administrator of the authorization server must act: the agent holds no permission for the requested resource）。Globex の auditors は Y で 200（scope「logs:read」）
✔ X 向けのアクセストークンを Y で使う: Y が 401（invalid_token）
    → 401（WWW-Authenticate: Bearer error="invalid_token", error_description="the access token is invalid", resource_metadata="https://localhost:4304/.well-known/oauth-protected-resource/mcp"）
✔ （追加）WAG が主張していない scope を、トークンリクエストで求める: invalid_scope
    → 400 invalid_scope（The platform must act: the assertion does not assert the requested scope: comments:write）
✔ （追加）JSON-RPC の batch で送っても、ツールの scope の確認を素通りしない: 403
    → scope「tickets:read」のトークンで batch を送ると 403（WWW-Authenticate: Bearer error="insufficient_scope", scope="tickets:write", error_description="the tool close_ticket needs tickets:write", resource_metadata="https://localhost:4303/.well-known/oauth-protected-resource/mcp"）
✔ 判定の記録が残る
    → 17 件（発行 9 件、拒否 8 件）。…

12/12 件が期待どおり
```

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
