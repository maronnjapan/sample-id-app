# Workload Authorization Grant（draft-02）を全ロールで動かすサンプル

このブランチは、Workload Authorization Grant（以下 WAG）の全部のロールを、ロールごとに分けた別々のアプリとして手元で動かすサンプルです。
従っている仕様は、IETF の個人ドラフトの第 2 版 [draft-carleton-workload-authz-grant-02](https://www.ietf.org/archive/id/draft-carleton-workload-authz-grant-02.txt) です。

WAG は、Agent を動かすプラットフォームの Workload Identity Provider が Agent ごとに短命の JWT を発行し、認可サーバーはその Workload Identity Provider を一度登録するだけで、初めて見る Agent にもアクセストークンを発行する、という仕組みです。
Agent を一つずつ認可サーバーに登録する必要がなく、それでいてどの Agent の操作かを追えます。

動かすだけなら[動かし方](#動かし方)を、各ロールが何を送り、何を確かめているかは[中で何をしているか](#中で何をしているか)を読んでください。
文中の「§」は、draft-02 の節の番号です。

## 構成

サンプルは [`wag-draft-2-app/`](./wag-draft-2-app/) にあり、その下のロールごとのディレクトリが、それぞれ別のアプリです。
どのアプリも自分の `package.json`、`tsconfig.json`、`src/index.ts` を持ち、別のプロセスで動き、ほかのロールとは HTTPS でだけやり取りします。

| ロール | アプリ | URL | 役目 |
|---|---|---|---|
| Platform と Workload Identity Provider | [`platform/`](./wag-draft-2-app/platform/src/index.ts) | `https://localhost:4001` | Agent を作り、Agent ごとに WAG を発行する |
| Authorization Server | [`authorization-server/`](./wag-draft-2-app/authorization-server/src/index.ts) | `https://localhost:4002` | WAG を検証し、Agent のアクセストークンを発行する |
| Resource Server（MCP サーバー） | [`resource-server/`](./wag-draft-2-app/resource-server/src/index.ts) | `https://localhost:4003/mcp` | アクセストークンを検証し、チケットを扱うツールを提供する |
| Agent（疑似的なもの） | [`agent/`](./wag-draft-2-app/agent/src/index.ts) | なし（サーバーではない） | WAG をアクセストークンに引き換え、MCP のツールを呼ぶ |

Workload Identity Provider は、仕様が「Platform の一部で、WAG を発行するもの」と定義している（§2）ので、Platform と同じアプリに入れています。
Agent は実際の AI エージェントではなく、決まった順にリクエストを送って終わるスクリプトです。
どのロールも、WAG を満たすのに要る最小限だけを実装しています。

```text
wag-draft-2-app/
├── package.json             npm workspaces のルート。起動とデモのスクリプト
├── demo.mjs                 デモの筋書き（どのロールでもない）
├── certs/                   npm run certs が作る証明書（Git には入れない）
├── platform/
├── authorization-server/
│   ├── src/index.ts         Workload Identity Provider の登録と起動（このサンプルが書いたところ）
│   ├── src/oidc-provider/   @maronn-openid-connect/cli の生成コード
│   └── vendor/              公開前の実験的なパッケージの写し
├── resource-server/
└── agent/
```

ほかのロールの URL は、それぞれのアプリの `src/index.ts` の先頭に定数で書いています。

## 動かし方

### 用意するもの

- Node.js 22 以上（npm を含む）
- `openssl`（証明書を作るため）
- 空いているポート 4001、4002、4003
- `curl`（[curl で一歩ずつ試す](#curl-で一歩ずつ試す)ときだけ）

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

`wag-draft-2-app/` は npm workspaces のルートで、`npm install` が 4 つのアプリの依存をまとめて入れます。
以降のコマンドも、断りがなければこのディレクトリで実行します。
型の検査は、`npm run typecheck` で 4 つのアプリをまとめて実行できます。

`npm run certs` は、`localhost` の自己署名証明書と秘密鍵を `certs/` に作ります（有効期間は 365 日）。
WAG の `iss` は https の URL でなければならない（§5.1）ので、どのサーバーもこの証明書で HTTPS を待ち受けます。
ほかのロールを呼ぶアプリ（認可サーバー、リソースサーバー、Agent）は、`npm start` のスクリプトが `NODE_EXTRA_CA_CERTS` でこの証明書を信頼させます。

### npm run demo で全部を動かす

```bash
npm run demo
```

`npm run demo` は、3 つのサーバーをそれぞれ別のプロセスで起動し、3 つのポートが待ち受けを始めたら [`demo.mjs`](./wag-draft-2-app/demo.mjs) の筋書きを動かして、最後に全部を止めます。
筋書きは、Platform に Agent を 3 つ作らせ、Agent ごとに Agent のアプリを 1 回起動します。

1. 役割 `databases-team` を持つ Agent が 2 つ。どちらも認可サーバーには登録していないが、アクセストークンを得て、MCP サーバーのチケットにコメントする（§6.2.1 の例）。
2. 役割のない Agent が 1 つ。認可サーバーの方針が何も許可しないので、アクセストークンを得られない（§7）。

筋書きが期待どおりに終わると、`npm run scenario exited with code 0` と表示されたあとでサーバーが止まり、`npm run demo` も終了コード 0 で終わります。
出力の各行の先頭には、どのプロセスの出力かが `[servers]` や `[scenario]` で付きます。
Agent の出力は次のようになります（UUID と時刻は実行のたびに変わります）。

```text
[scenario] [Database Migration helper] agent/79b87b46-b27c-4f53-98f5-f71ef7a4331f
[scenario] {
[scenario]   token: {
[scenario]     access_token: {
[scenario]       iss: 'https://localhost:4002',
[scenario]       sub: 'acme-platform:agent/79b87b46-b27c-4f53-98f5-f71ef7a4331f',
[scenario]       aud: [ 'https://localhost:4003/mcp' ],
[scenario]       exp: 1796859961,
[scenario]       iat: 1796859601,
[scenario]       jti: 'UPmaddFO44x1XFG29Ifhmw',
[scenario]       scope: 'tickets:read comments:write',
[scenario]       client_id: 'acme-platform:agent/79b87b46-b27c-4f53-98f5-f71ef7a4331f',
[scenario]       nbf: 1796859601
[scenario]     },
[scenario]     token_type: 'Bearer',
[scenario]     expires_in: 360,
[scenario]     scope: 'tickets:read comments:write'
[scenario]   },
[scenario]   tickets: [
[scenario]     {
[scenario]       id: 'DB-1',
[scenario]       title: 'Migrate the orders table',
[scenario]       comments: [
[scenario]         {
[scenario]           by: 'acme-platform:agent/79b87b46-b27c-4f53-98f5-f71ef7a4331f',
[scenario]           text: 'The migration plan is ready.'
[scenario]         }
[scenario]       ]
[scenario]     }
[scenario]   ]
[scenario] }
（2 つ目の Agent の出力は略）
[scenario] [Agent without a role] agent/0db4402d-bdc6-4e8d-b0cd-faa32193ec62
[scenario] refused: invalid_target | An administrator of the authorization server must act: the agent holds no permission for the requested resource | https://localhost:4002/help/wag
```

`access_token` は、読めるようにクレームを復号して表示しています。

- **`sub` と `client_id`**：どちらも、認可サーバーでの登録の id（`acme-platform`）と Agent Identifier（`agent/...`）を `:` でつないだ値。Agent を認可サーバーに登録していなくても、どの Agent のトークンかが分かる（§4）。
- **`aud`**：求めたリソース（MCP サーバー）だけ（§5）。
- **`expires_in: 360`**：アクセストークンが、WAG を受け付けられる時刻（WAG の `exp` の 60 秒後）より後まで使えないよう、短くした有効期間。発行直後の WAG を提示したので、WAG の有効期間 300 秒に 60 秒を足した 360 秒になる（[発行するアクセストークン](#発行するアクセストークン)）。
- **リフレッシュトークン**：応答にない。WAG では発行してはならない（§5）。
- **コメントの `by`**：リソースサーバーが、アクセストークンの `sub` を書き手として記録した値。2 つ目の Agent のコメントは、別の値で記録される。
- **3 つ目の Agent**：エラーコード、誰が対処すべきか（ここでは認可サーバーの管理者）、手がかりのリンク（`error_uri`）を、`|` で区切って表示している（§7）。

### サーバーを起動したままにして試す

```bash
npm start
```

`npm start` は、3 つのサーバーを起動したままにします。
止めるときは Ctrl+C を押します。
起動している間は、別のターミナルから、筋書きだけを何度でも動かせます。

```bash
npm run scenario
```

チケットのコメントは、リソースサーバーを止めるまで積み重なります。

アプリを一つずつ起動するときは、そのアプリのディレクトリで `npm start` を実行します。
どのアプリも証明書を `../certs/` から読むので、アプリのディレクトリの外からは起動できません。
起動の順番は問いません。
認可サーバーは Platform の鍵を、リソースサーバーは認可サーバーの鍵を、最初にリクエストを受けたときに取りに行くからです。

```bash
cd platform && npm start
```

Agent のアプリは、Platform が `POST /agents` の応答で返す `credential` を、環境変数 `AGENT_CREDENTIAL` で受け取ります。

```bash
cd agent && AGENT_CREDENTIAL=<Platform が返した credential> npm start
```

`<Platform が返した credential>` は、`POST /agents` の応答の `credential` の値に置き換えます（[curl で一歩ずつ試す](#curl-で一歩ずつ試す)の 2.）。

### curl で一歩ずつ試す

`npm run demo` の中で筋書きと Agent がしていることを、curl で一歩ずつ実行します。
`npm start` でサーバーを起動したまま、別のターミナルの `wag-draft-2-app/` で、上から順に実行してください。
値を次のコマンドに渡すために、シェルの変数と、JSON から値を取り出す `node -p` を使います。

#### 1. 認可サーバーが WAG に対応しているかを確かめる

```bash
curl -sS --cacert certs/localhost.pem https://localhost:4002/.well-known/openid-configuration
```

応答はメタデータの JSON です。
そのうち WAG に関係するのは、次の 4 つです（抜粋）。

```json
{
  "issuer": "https://localhost:4002",
  "token_endpoint": "https://localhost:4002/token",
  "grant_types_supported": ["authorization_code", "refresh_token", "client_credentials", "urn:ietf:params:oauth:grant-type:jwt-bearer", "implicit"],
  "authorization_grant_profiles_supported": ["urn:ietf:params:oauth:grant-profile:wag"]
}
```

`authorization_grant_profiles_supported` の `urn:ietf:params:oauth:grant-profile:wag` が、この認可サーバーが WAG を処理することを示します（§8）。
WAG は `jwt-bearer` グラント（RFC 7523）で提示するので、`grant_types_supported` にも `urn:ietf:params:oauth:grant-type:jwt-bearer` が入っています。

#### 2. Platform に Agent を作らせる

```bash
AGENT=$(curl -sS --cacert certs/localhost.pem https://localhost:4001/agents \
  -H 'content-type: application/json' \
  -d '{"nickname":"Manual agent","roles":["databases-team"]}')
echo "$AGENT"
```

```json
{"id":"agent/4caf8e2b-e5ea-40e7-8fac-c6e40136c868","nickname":"Manual agent","roles":["databases-team"],"credential":"b258895b-3dab-4feb-b1d4-f11fab8ab6f5"}
```

`id` が Agent Identifier で、`credential` は、Agent が Workload Identity Provider に自分を示すための値です。
この時点で、認可サーバーにもリソースサーバーにも、何も送っていません（§3 の 2）。
次の手順のために、`credential` を変数に入れます。

```bash
CREDENTIAL=$(node -p 'JSON.parse(process.argv[1]).credential' "$AGENT")
```

#### 3. Workload Identity Provider から WAG を得る

Agent は、認可サーバーに宛てた WAG を、Token Exchange（RFC 8693）の形で Workload Identity Provider に求めます。

```bash
WAG_RESPONSE=$(curl -sS --cacert certs/localhost.pem https://localhost:4001/token \
  --data-urlencode grant_type=urn:ietf:params:oauth:grant-type:token-exchange \
  --data-urlencode requested_token_type=urn:ietf:params:oauth:token-type:wag \
  --data-urlencode subject_token="$CREDENTIAL" \
  --data-urlencode subject_token_type=urn:ietf:params:oauth:token-type:access_token \
  --data-urlencode audience=https://localhost:4002 \
  --data-urlencode 'scope=tickets:read comments:write')
echo "$WAG_RESPONSE"
```

```json
{"access_token":"eyJ0eXAiOiJvYXV0aC13YWcrand0IiwiYWxnIjoiRVMyNTYi...（略）","issued_token_type":"urn:ietf:params:oauth:token-type:wag","token_type":"N_A","expires_in":300}
```

`access_token` に入っているのが WAG です。
Token Exchange の応答の形なので `access_token` という名前ですが、アクセストークンとしては使えません（`token_type` が `N_A` なのはそのためです）。
WAG を変数に入れ、中身を復号して見ます。

```bash
WAG=$(node -p 'JSON.parse(process.argv[1]).access_token' "$WAG_RESPONSE")
```

```bash
node -p 'process.argv[1].split(".").slice(0, 2).map((part) => JSON.parse(Buffer.from(part, "base64url")))' "$WAG"
```

```text
[
  {
    typ: 'oauth-wag+jwt',
    alg: 'ES256',
    kid: 'key-f8a59d42-44df-445c-b3e6-9659757fcdba'
  },
  {
    nickname: 'Manual agent',
    roles: [ 'databases-team' ],
    scope: 'tickets:read comments:write',
    iss: 'https://localhost:4001',
    sub: 'agent/4caf8e2b-e5ea-40e7-8fac-c6e40136c868',
    aud: 'https://localhost:4002',
    iat: 1796883510,
    exp: 1796883810,
    jti: '6fc1fa00-fd94-4647-a463-f548d83cf170'
  }
]
```

1 つ目が JOSE ヘッダー、2 つ目がクレームです。
それぞれの値の意味は、[WAG の中身](#wag-の中身)にまとめています。

#### 4. WAG をアクセストークンに引き換える

```bash
TOKEN_RESPONSE=$(curl -sS --cacert certs/localhost.pem https://localhost:4002/token \
  --data-urlencode grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer \
  --data-urlencode assertion="$WAG" \
  --data-urlencode resource=https://localhost:4003/mcp)
echo "$TOKEN_RESPONSE"
```

```json
{"access_token":"eyJhbGciOiJSUzI1NiIsInR5cCI6ImF0K2p3dCIs...（略）","token_type":"Bearer","expires_in":360,"scope":"tickets:read comments:write"}
```

送っているのは、`grant_type`、`assertion`（WAG）、`resource`（使いたいリソース）の 3 つだけです。
クライアント認証も `client_id` も送りません（§5）。
アクセストークンを変数に入れ、中身を復号して見ます。

```bash
ACCESS_TOKEN=$(node -p 'JSON.parse(process.argv[1]).access_token' "$TOKEN_RESPONSE")
```

```bash
node -p 'process.argv[1].split(".").slice(0, 2).map((part) => JSON.parse(Buffer.from(part, "base64url")))' "$ACCESS_TOKEN"
```

```text
[
  { alg: 'RS256', typ: 'at+jwt', kid: 'authorization-server-key' },
  {
    iss: 'https://localhost:4002',
    sub: 'acme-platform:agent/4caf8e2b-e5ea-40e7-8fac-c6e40136c868',
    aud: [ 'https://localhost:4003/mcp' ],
    exp: 1796883870,
    iat: 1796883510,
    jti: 'XLrmWNQH7qTtG1ZCn3zeKw',
    scope: 'tickets:read comments:write',
    client_id: 'acme-platform:agent/4caf8e2b-e5ea-40e7-8fac-c6e40136c868',
    nbf: 1796883510
  }
]
```

WAG の `sub`（`agent/...`）の前に、認可サーバーでの登録の id（`acme-platform:`）が付いています。
`exp` は、WAG の `exp` の 60 秒後です。

#### 5. アクセストークンで MCP のツールを呼ぶ

MCP のツールは、JSON-RPC のリクエスト（`tools/call`）を `POST /mcp` に送って呼びます。
このリソースサーバーはリクエストごとに MCP サーバーを作り直す（セッションを持たない）ので、curl では `initialize` を省いて、最初からツールを呼べます。
Agent のアプリは、MCP の SDK に従って `initialize` から送ります。

```bash
curl -sS --cacert certs/localhost.pem https://localhost:4003/mcp \
  -H "authorization: Bearer $ACCESS_TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"add_comment","arguments":{"ticket":"DB-1","text":"Hello from curl"}}}'
```

```json
{"result":{"content":[{"type":"text","text":"commented"}]},"jsonrpc":"2.0","id":1}
```

```bash
curl -sS --cacert certs/localhost.pem https://localhost:4003/mcp \
  -H "authorization: Bearer $ACCESS_TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_tickets","arguments":{}}}'
```

```json
{"result":{"content":[{"type":"text","text":"[{\"id\":\"DB-1\",\"title\":\"Migrate the orders table\",\"comments\":[{\"by\":\"acme-platform:agent/4caf8e2b-e5ea-40e7-8fac-c6e40136c868\",\"text\":\"Hello from curl\"}]}]"}]},"jsonrpc":"2.0","id":2}
```

コメントの `by` に、アクセストークンの `sub` が残ります。
先に `npm run scenario` を動かしていれば、その Agent たちのコメントも並びます。

### 拒否される例

上の手順の WAG を使い、リクエストを少し変えると、認可サーバーとリソースサーバーがどこで拒否するかを確かめられます。
認可サーバーのエラーの `error_description` は、誰が対処すべきか（`The platform must act` か `An administrator of the authorization server must act`）で始まります（§7）。

| 4. のリクエストから変えること | 結果 |
|---|---|
| `resource` を送らない | `invalid_target`。`The platform must act: the resource parameter is required` |
| `resource` を、許可していない `https://localhost:4003/admin` にする | `invalid_target`。`An administrator of the authorization server must act: the agent holds no permission for the requested resource` |
| `scope=tickets:delete` を足す（WAG が主張していないスコープ） | `invalid_scope`。`The platform must act: the assertion does not assert the requested scope: tickets:delete` |
| WAG のクレームを書き換える（`roles` を `["admins"]` にするなど。署名はそのまま） | `invalid_grant`。`The platform must act: the assertion signature cannot be verified with the keys registered for its issuer` |

たとえば、`resource` を送らないリクエストは次のようになります。

```bash
curl -sS --cacert certs/localhost.pem https://localhost:4002/token \
  --data-urlencode grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer \
  --data-urlencode assertion="$WAG"
```

```json
{"error":"invalid_target","error_description":"The platform must act: the resource parameter is required","error_uri":"https://localhost:4002/help/wag"}
```

認可サーバーが発行したアクセストークンでも、スコープが足りなければ、リソースサーバーがツールの呼び出しを断ります。
`scope=tickets:read` だけを求めて、読むだけのアクセストークンを得ます。

```bash
READ_ONLY_RESPONSE=$(curl -sS --cacert certs/localhost.pem https://localhost:4002/token \
  --data-urlencode grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer \
  --data-urlencode assertion="$WAG" \
  --data-urlencode resource=https://localhost:4003/mcp \
  --data-urlencode scope=tickets:read)
READ_ONLY_TOKEN=$(node -p 'JSON.parse(process.argv[1]).access_token' "$READ_ONLY_RESPONSE")
```

このアクセストークンで `add_comment` を呼ぶと、ツールの結果がエラー（`isError: true`）になります。

```bash
curl -sS --cacert certs/localhost.pem https://localhost:4003/mcp \
  -H "authorization: Bearer $READ_ONLY_TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"add_comment","arguments":{"ticket":"DB-1","text":"Can I write?"}}}'
```

```json
{"result":{"content":[{"type":"text","text":"insufficient_scope: comments:write"}],"isError":true},"jsonrpc":"2.0","id":1}
```

アクセストークンを付けずに `POST /mcp` を送ると、リソースサーバーは 401 と `WWW-Authenticate: Bearer error="invalid_token"` を返します。

### うまく動かないとき

| 症状 | 原因と対処 |
|---|---|
| `Error: listen EADDRINUSE: address already in use 0.0.0.0:4001` | そのポートを、ほかのプロセスが使っている。前に起動した `npm start` が残っていれば止める。 |
| `Error: ENOENT: no such file or directory, open '../certs/localhost-key.pem'` | 証明書がないか、アプリのディレクトリの外から起動している。`wag-draft-2-app/` で `npm run certs` を実行し、アプリは `npm start` で起動する。 |
| Agent が `refused: fetch failed` で終わる | サーバーが起動していないか、Agent が証明書を信頼していない。Agent は `agent/` で `npm start` を使って起動する（このスクリプトが `NODE_EXTRA_CA_CERTS` を付ける）。 |
| `curl: (60) SSL certificate problem: self-signed certificate` | curl に `--cacert certs/localhost.pem` を付けていない。 |
| Platform だけを再起動したあと、トークンリクエストが `invalid_grant`（`the assertion signature cannot be verified with the keys registered for its issuer`）になる | Platform は起動のたびに鍵を作り直すが、認可サーバーは取得した Platform の鍵を 5 分キャッシュする。認可サーバーも再起動する。 |
| 認可サーバーだけを再起動したあと、リソースサーバーが 401 を返す | 認可サーバーは起動のたびに鍵を作り直す（`kid` は変わらない）が、リソースサーバーは取得した認可サーバーの鍵を最大 10 分キャッシュする。リソースサーバーも再起動する。 |

サーバーを一つだけ再起動すると、上の二つのように、ほかのサーバーが古い鍵で検証して失敗することがあります。
迷ったら、`npm start` を止めて、全部を起動し直してください。

## 中で何をしているか

### 全体の流れ

```mermaid
sequenceDiagram
    autonumber
    participant Platform as Platform と Workload Identity Provider（ポート 4001）
    participant Agent
    participant AuthServer as Authorization Server（ポート 4002）
    participant Resource as Resource Server（ポート 4003）
    Note over AuthServer: 起動時に、Workload Identity Provider を登録する（管理者の作業）
    Note over Platform: Agent を作る。認可サーバーにもリソースサーバーにも何も送らない
    Agent->>Platform: POST /token（Token Exchange。資格情報、audience、scope）
    Platform-->>Agent: WAG（typ が oauth-wag+jwt の JWT）
    Agent->>AuthServer: GET /.well-known/openid-configuration
    AuthServer-->>Agent: メタデータ（authorization_grant_profiles_supported）
    Agent->>AuthServer: POST /token（jwt-bearer グラント。assertion に WAG、resource）
    AuthServer->>Platform: GET /jwks.json（取得した鍵は 5 分キャッシュする）
    Platform-->>AuthServer: Workload Identity Provider の公開鍵
    AuthServer-->>Agent: アクセストークン（sub は acme-platform:agent/…）
    Agent->>Resource: POST /mcp（Authorization: Bearer アクセストークン）
    Resource->>AuthServer: GET /.well-known/jwks.json（取得した鍵は最大 10 分キャッシュする）
    AuthServer-->>Resource: 認可サーバーの公開鍵
    Resource-->>Agent: ツールの結果
```

図の番号ごとに、次のことをしています。

- **1〜2**：Agent が、Platform から渡された資格情報を Workload Identity Provider に見せ、認可サーバーに宛てた WAG を得る。Agent が WAG を得る方法は仕様の範囲外（§5）なので、このサンプルでは §5 が例に挙げる Token Exchange（RFC 8693）の形にした。
- **3〜4**：Agent が、認可サーバーが WAG に対応していることを、メタデータで確かめる（§8）。
- **5〜8**：Agent が、WAG をトークンエンドポイントに提示する。認可サーバーは、WAG の `iss` に一致する登録から鍵の取得先を決め、Workload Identity Provider の公開鍵で署名を確かめ、登録の方針が許可した範囲でアクセストークンを発行する。
- **9〜12**：Agent が、アクセストークンで MCP のツールを呼ぶ。リソースサーバーは、認可サーバーの公開鍵でアクセストークンを確かめる。

リソースサーバーは、WAG も Workload Identity Provider も知りません。
認可サーバーが発行した普通のアクセストークンを受け取るだけで、どの Agent の操作かは、アクセストークンの `sub` で分かります。

### Platform と Workload Identity Provider

[`platform/src/index.ts`](./wag-draft-2-app/platform/src/index.ts) は、起動すると、WAG に署名する ES256 の鍵の組を作り、公開鍵を `GET /jwks.json` で公開します（§6.1）。
鍵はメモリーにだけあり、起動のたびに作り直します（`kid` も変わります）。

| エンドポイント | 呼ぶ側 | すること |
|---|---|---|
| `GET /jwks.json` | 認可サーバー | WAG の署名を確かめる公開鍵を、JWK Set で返す（§6.1） |
| `POST /agents` | デモの筋書き（Platform の利用者の代わり） | Agent を作り、Agent Identifier と資格情報を返す（§3 の 2、§4） |
| `POST /token` | Agent | Token Exchange の形で WAG を発行する（§5） |

`POST /agents` は、JSON で `nickname` と `roles` を受け取り、Agent を作ります。
Agent Identifier（`agent/<UUID>`）は Platform だけが乱数で採番し、別の Agent に使い回しません（§4）。
`nickname` は 64 文字に切り詰めます（§5.1）。
資格情報（`credential`）も乱数で、Platform のメモリーの中で Agent と対応づけます。

`POST /token` は、次をすべて満たすときに WAG を発行します。
初めの三つのどれかを満たさなければ `invalid_request` を、`audience` が違えば `invalid_target` を、400 で返します。

- `grant_type` が `urn:ietf:params:oauth:grant-type:token-exchange` である
- `requested_token_type` が、WAG を表すトークンタイプ `urn:ietf:params:oauth:token-type:wag` である（§5）
- `subject_token` が、`POST /agents` が返した資格情報のどれかである
- `audience` が、知っている認可サーバー（`https://localhost:4002`）である

#### WAG の中身

| 場所 | 名前 | このサンプルの値 | 意味 |
|---|---|---|---|
| ヘッダー | `typ` | `oauth-wag+jwt` | WAG であることを示す（§5.1）。認可サーバーは、この値で WAG をほかの JWT と区別する |
| ヘッダー | `alg`、`kid` | `ES256`、`key-<UUID>` | 署名の方式と、`/jwks.json` のどの鍵で署名したか |
| クレーム | `iss` | `https://localhost:4001` | Workload Identity Provider の issuer identifier。https の URL である（§5.1） |
| クレーム | `sub` | `agent/<UUID>` | Agent Identifier（§4） |
| クレーム | `aud` | `https://localhost:4002` | 宛先の認可サーバーの issuer identifier を一つだけ入れる（§5.1） |
| クレーム | `iat`、`exp` | 発行した時刻と、その 300 秒後 | WAG は短命にする（§5） |
| クレーム | `jti` | UUID | WAG ごとに違う識別子（§5.1） |
| クレーム | `nickname` | `POST /agents` で受け取った名前 | 表示のためだけの値。認可には使わない（§5.1、§10） |
| クレーム | `roles` | `["databases-team"]` | この Platform が意味を決めたクレーム。認可サーバーの方針が読む（§6.2） |
| クレーム | `scope` | Token Exchange で求めたスコープ | このリクエストに主張するスコープ（§5.1） |

### Authorization Server

認可サーバーは、[maronn-openid-connect](https://github.com/maronnjapan/maronn-openid-connect) の CLI が生成したコード（`src/oidc-provider/`）を、このサンプルが書いた [`authorization-server/src/index.ts`](./wag-draft-2-app/authorization-server/src/index.ts) が起動する形です。
生成コードには、認可エンドポイントなど OpenID Provider のほかのエンドポイントもありますが、このサンプルで使うのは、メタデータ、JWK Set（`/.well-known/jwks.json`）、トークンエンドポイントの三つです。

#### 起動時の登録

`src/index.ts` は起動時に、管理者の作業にあたる Workload Identity Provider の登録をします（§3 の 1、§6）。
登録の部分は次のとおりです（コメントは省いています）。

```ts
wagDraft02Config.registrations.push({
  id: 'acme-platform',
  issuer: PLATFORM,
  jwksUri: `${PLATFORM}/jwks.json`,
  permissions: (claims) =>
    Array.isArray(claims.roles) && claims.roles.includes('databases-team')
      ? { scopes: ['tickets:read', 'comments:write'], resources: [RESOURCE] }
      : { scopes: [], resources: [] },
});
```

- **`id`**：登録の名前。アクセストークンの `sub` の前半（`acme-platform:`）になる。
- **`issuer`**：WAG の `iss` と、文字列としてそのまま比べる値。
- **`jwksUri`**：署名を確かめる鍵の取得先。鍵の場所は登録からだけ決め、WAG の中身からは決めない（§6.1）。
- **`permissions`**：この登録の方針（§6.2）。WAG のクレームを受け取り、許可するスコープとリソースを返す。ここでは §6.2.1 の例と同じく、`roles` に `databases-team` がある Agent に、チケットの参照（`tickets:read`）とコメントの書き込み（`comments:write`）を、リソース `https://localhost:4003/mcp` について許可する。

登録はこの一つだけで、Agent ごとの登録はしません（§5）。
この登録があれば、Platform が後から作る Agent も、方針の範囲でアクセストークンを得られます。

起動時には、ほかに次のこともします。

- 失敗したときの手がかりのリンク（`errorUris`）を `https://localhost:4002/help/wag` にする（§7）。`/help/wag` は、管理者とプラットフォームがそれぞれ何をすべきかを書いたテキストを返す。
- アクセストークンに署名する RS256 の鍵の組を作る（`kid` は `authorization-server-key`）。鍵はメモリーにだけあり、起動のたびに作り直す。
- 生成コードを `applyOidc()` で Hono のアプリに組み込み、HTTPS で待ち受ける。

#### 生成コードの中の WAG

WAG の処理は、生成コードの次のファイルにあります。

| ファイル（`authorization-server/src/oidc-provider/` から） | 中身 |
|---|---|
| [`features/wag-draft-02/feature.ts`](./wag-draft-2-app/authorization-server/src/oidc-provider/features/wag-draft-02/feature.ts) | 機能の定義。`grant_types_supported` に `jwt-bearer` を、メタデータに `authorization_grant_profiles_supported` を足す（§8） |
| [`features/wag-draft-02/config.ts`](./wag-draft-2-app/authorization-server/src/oidc-provider/features/wag-draft-02/config.ts) | 登録の一覧（既定は空）、エラーのリンク、`jwksUri` から取得した鍵の 5 分のキャッシュ |
| [`features/wag-draft-02/redemption.ts`](./wag-draft-2-app/authorization-server/src/oidc-provider/features/wag-draft-02/redemption.ts) | WAG を検証し、アクセストークンを発行する処理 |
| [`features/wag-draft-02/steps/`](./wag-draft-2-app/authorization-server/src/oidc-provider/features/wag-draft-02/steps/) | トークンエンドポイントから `redemption.ts` を呼ぶ二つのブロック |
| [`endpoints/token/pipeline.ts`](./wag-draft-2-app/authorization-server/src/oidc-provider/endpoints/token/pipeline.ts) | トークンエンドポイントの処理の順番。二つのブロックがどこにあるかが分かる |

検証の部品（アサーションの復号、署名の検証、クレームの検証など）は、`@maronn-openid-connect/experimental/wag-draft-02`（このサンプルでは `vendor/` の写し）の関数です。

トークンエンドポイントは、リクエストを解析した直後に、一つ目の WAG のブロック（`dispatch-wag-draft-02`）を実行します。
`grant_type` が `urn:ietf:params:oauth:grant-type:jwt-bearer` で、クライアントの資格情報（Basic 認証、`client_secret`、`client_assertion`）を送っていないリクエストは、ここで WAG を引き換えます。
このブロックをクライアント認証より前に置いているのは、WAG のトークンリクエストにはクライアント認証が要らず、Agent ごとのクライアントの登録を求めてはならないからです（§5）。
資格情報を送ったリクエストは、ほかのグラントと同じくクライアント認証を通してから、二つ目のブロック（`dispatch-authenticated-wag-draft-02`）で引き換えます（送られた資格情報は検証しなければならない、という RFC 7523 §3.1 の決まりのため）。
このサンプルの Agent は資格情報を送らないので、一つ目のブロックで応答が決まります。

#### WAG を検証する順番

`redemption.ts` は、次の順に確かめ、どれかに落ちたら、その時点でエラーを返します。

| 順 | 確かめること | 落ちたときのエラー | 対処すべき側 |
|---|---|---|---|
| 1 | `assertion` がある | `invalid_request` | プラットフォーム |
| 2 | `assertion` が JWS として読め、ヘッダーの `typ` が `oauth-wag+jwt` である（§5.1、§6.1） | `invalid_grant` | プラットフォーム |
| 3 | WAG の `iss` と同じ `issuer` の登録がある（§6.1） | `invalid_grant` | 認可サーバーの管理者 |
| 4 | 一致した登録の鍵で署名を検証できる。`alg` が `none` でなく、ヘッダーに鍵や鍵の場所（`jwk`、`jku`、`x5c`、`x5u`）がない（§6.1） | `invalid_grant` | プラットフォーム |
| 5 | `iss`、`sub`、`jti` がある。`aud` が、この認可サーバーの issuer identifier（かトークンエンドポイントの URL）一つだけである。`exp` を過ぎておらず、`iat` が未来でない。時刻のずれは 60 秒まで許す（§5.1） | `invalid_grant` | プラットフォーム |
| 6 | `resource` がある | `invalid_target` | プラットフォーム |
| 7 | 登録の方針が、その `resource` を許可している（§6.2） | `invalid_target` | 認可サーバーの管理者 |
| 8 | `scope` を送ったなら、その値がすべて WAG の `scope` クレームにある（§5.1） | `invalid_scope` | プラットフォーム |
| 9 | 発行するスコープ（`scope` を送らなければ WAG の `scope` クレームの値）のすべてを、登録の方針が許可している（§6.2） | `invalid_scope` | 認可サーバーの管理者 |

3 と 4 の間で、一致した登録の `jwksUri` から鍵を取得します（取得した鍵は 5 分キャッシュします）。
6 の前に、登録の方針（`permissions`）を呼びます。
方針には `nickname` を取り除いたクレームを渡します。
`nickname` は表示のためだけの値で、認可の判断に使ってはならないからです（§10）。

エラーの応答は、RFC 6749 の形の 400 の JSON です。
`error_description` は対処すべき側を示す文で始まり、`error_uri` には `errorUris` に設定したリンクが入ります（§7）。

```json
{"error":"invalid_target","error_description":"An administrator of the authorization server must act: the agent holds no permission for the requested resource","error_uri":"https://localhost:4002/help/wag"}
```

登録の一覧の誤り（`id` の重複など）と、鍵を取得できないときは、500 の `server_error` を返します。
どちらも、WAG ではなく認可サーバーの側の問題だからです。

#### 発行するアクセストークン

検証を通ると、次のアクセストークンを発行し、認可サーバーのメモリーに記録して、200 で返します。

- **`sub` と `client_id`**：どちらも `<登録の id>:<WAG の sub>`（例：`acme-platform:agent/4caf8e2b-...`）。Agent は、Workload Identity Provider と `sub` の組で表さなければならない（§4）。クライアントの登録がないので、`client_id` にも同じ値を使う。
- **`aud`**：求められたリソースだけ（§5）。
- **`scope`**：上の 8 と 9 で決めたスコープ。
- **有効期間**：既定の 3600 秒と、WAG を受け付けられる残りの時間（WAG の `exp` の 60 秒後まで）の、短いほう。アクセストークンが、元の WAG を受け付けられる時刻より後まで有効にならないようにしている（§5）。発行直後の WAG なら、有効期間 300 秒に 60 秒を足した 360 秒になる。
- **形式**：`typ` が `at+jwt` の JWT で、RS256 で署名する（RFC 9068）。

応答にリフレッシュトークンは入りません（§5）。
ID トークンも入りません。
`nickname` は、アクセストークンにも記録にも入れません（§10）。
WAG の `jti` は覚えないので、同じ WAG を、有効なあいだは何度でも提示できます。
再提示の拒否は RFC 7523 §3 では任意で、WAG で必須にするかどうかは、§9 が未解決の論点として挙げています。

### Resource Server

[`resource-server/src/index.ts`](./wag-draft-2-app/resource-server/src/index.ts) は、`POST /mcp` に届くリクエストごとに、まずアクセストークンを確かめます。

- `Authorization: Bearer` で届いたトークンの署名を、認可サーバーの `/.well-known/jwks.json` の鍵で検証する（jose の `createRemoteJWKSet()`。取得した鍵は最大 10 分キャッシュする）
- `iss` が `https://localhost:4002`、`aud` が `https://localhost:4003/mcp`、`typ` が `at+jwt` で、`exp` を過ぎていない

どれかに落ちると、401 と `WWW-Authenticate: Bearer error="invalid_token"` を返します。

通れば、そのリクエストのためだけに MCP サーバーを作り、MCP の SDK でリクエストに応答します（セッションを持たず、応答は JSON）。
ツールは二つで、それぞれアクセストークンの `scope` を確かめます。

| ツール | 要るスコープ | すること |
|---|---|---|
| `list_tickets` | `tickets:read` | チケットの一覧を返す |
| `add_comment` | `comments:write` | チケットにコメントを足す。書き手（`by`）には、アクセストークンの `sub` を記録する |

スコープが足りないと、ツールの結果を `isError: true` にし、`insufficient_scope: <足りないスコープ>` を返します。
チケットは、`DB-1` の一つだけがメモリーにあります。

### Agent

[`agent/src/index.ts`](./wag-draft-2-app/agent/src/index.ts) は、起動すると次の四つを順にして終わります。

1. **WAG を得る**：Workload Identity Provider の `POST /token` に、Token Exchange の形で、環境変数 `AGENT_CREDENTIAL` の資格情報（`subject_token`）、宛先の認可サーバー（`audience`）、求めるスコープ（`scope`）を送る。
2. **メタデータを確かめる**：認可サーバーの `/.well-known/openid-configuration` の `authorization_grant_profiles_supported` に、`urn:ietf:params:oauth:grant-profile:wag` がなければ、そこで止まる（§8）。
3. **アクセストークンを得る**：メタデータの `token_endpoint` に、`grant_type`（`jwt-bearer`）、`assertion`（WAG）、`resource` を送る。クライアント認証も `client_id` も送らない（§5）。
4. **ツールを呼ぶ**：MCP の SDK のクライアントで、`Authorization: Bearer` を付けてリソースサーバーにつなぎ、`add_comment` と `list_tickets` を呼ぶ。

成功すると、アクセストークンのクレームとチケットを表示し、終了コード 0 で終わります。
失敗すると、`refused:` に続けて、エラーコード、`error_description`、`error_uri` を表示し、終了コード 1 で終わります。

### デモの筋書き

[`demo.mjs`](./wag-draft-2-app/demo.mjs) はどのロールでもなく、WAG の流れの外側で Platform の利用者と Platform がすることを代わりにします。
Platform に `POST /agents` で Agent を作らせ、返った資格情報を `AGENT_CREDENTIAL` に入れて、Agent のアプリを Agent ごとに 1 回起動します（`npm start --workspace agent`）。
役割を持つ 2 つの Agent が成功し、役割のない Agent が失敗したときだけ、終了コード 0 で終わります。

`npm run demo` は、`concurrently` で 3 つのサーバー（`npm start`）と筋書きを並べて動かし、筋書きは `wait-on` で 3 つのポートが開くのを待ってから始めます。
筋書きが終わると、`concurrently` がサーバーを止め、筋書きの終了コードをそのまま返します。

## 認可サーバーのコードについて

[`authorization-server/src/oidc-provider/`](./wag-draft-2-app/authorization-server/src/oidc-provider/) は、[maronn-openid-connect](https://github.com/maronnjapan/maronn-openid-connect) の CLI（`@maronn-openid-connect/cli`）が生成するコードです。
手では書き換えていません。

```bash
cd authorization-server && npx maronn-oidc generate hono --enable wag-draft-02 --output ./src/oidc-provider --force
```

ただし、機能 `wag-draft-02` は [maronn-openid-connect の PR #304](https://github.com/maronnjapan/maronn-openid-connect/pull/304) で足している途中で、公開されているパッケージにはまだ入っていません。
そこで、「入ったらこのコードになる」という前提で、次のように組んでいます。

- `authorization-server/package.json` は、公開されている `@maronn-openid-connect/core` 0.13.0 と `@maronn-openid-connect/cli` 0.18.0 を、バージョンを固定して入れる。
- `authorization-server/src/oidc-provider/` は、PR #304 のブランチでビルドした CLI に、上のコマンドを実行させた出力である。公開版の CLI 0.18.0 が `--enable wag-draft-02` なしで生成するコードとの差は、WAG の部分（`features/wag-draft-02/`、トークンエンドポイントの二つのブロック `[dispatch-wag-draft-02]` と `[dispatch-authenticated-wag-draft-02]` とその説明、`features/enabled.ts`、設定ファイル）だけである。
- 生成コードが使う `@maronn-openid-connect/experimental/wag-draft-02` は、PR #304 の `packages/experimental/src/wag-draft-02/` の写しを [`authorization-server/vendor/maronn-openid-connect-experimental/`](./wag-draft-2-app/authorization-server/vendor/maronn-openid-connect-experimental/) に置き、`file:` で参照する。

機能が公開されたら、`authorization-server/vendor/` を消して `@maronn-openid-connect/experimental` を公開版に替え、上のコマンドで生成し直せば、同じ構成になります。
WAG はまだ個人ドラフトなので、機能の名前に版（`draft-02`）を入れ、実験的な機能として扱っています。

## 手元で動かすための割り切り

- Agent を作る `POST /agents` は、認証していない。実際の Platform では、利用者や管理者の操作にあたる。
- Agent が Workload Identity Provider に自分を示す資格情報は、Platform が返す乱数の値である。Agent が WAG を得る方法は、仕様の範囲外である（§5）。
- 鍵、Agent、アクセストークンの記録、チケットは、それぞれのアプリのプロセスのメモリーにあるだけで、再起動すると消える。鍵も起動のたびに作り直す。
- リソースサーバーは、スコープが足りないことを、HTTP の 403 ではなくツールの結果のエラーで返す。
- ほかのロールの URL と、証明書の場所（`../certs/`）は、設定ファイルや環境変数にせず、各アプリのコードに直接書いている。
