# アプリ② アクセストークンが切れたら WAG を作り直す

Agent が、MCP サーバーの 401 から認可サーバーを見つけ、アクセストークンが切れたら、新しい WAG を作って交換し直すアプリです。
WAG の仕様（[draft-carleton-workload-authz-grant-02](https://www.ietf.org/archive/id/draft-carleton-workload-authz-grant-02.txt)）は、リフレッシュトークンの発行を禁じている（§5）ので、リフレッシュトークンの代わりに WAG を作り直します。

文中の「§」は draft-02 の節の番号です。
3 つのアプリの全体と、共通の準備は、リポジトリの [README](../../README.md) にあります。

## 何をしているか

| ロール | パッケージ | URL | すること |
|---|---|---|---|
| ランチャー、WAG の発行関数（WIP） | [`agent-platform/`](./agent-platform/) | `https://localhost:4201` | アプリ①と同じ。WAG の有効期間は 10 秒にした |
| Agent | [`agent-platform/`](./agent-platform/) | なし | 最初に知っているのは MCP サーバーの URL だけ。401 から認可サーバーを見つけ、WAG を作って交換し、1 回だけ再試行する |
| 認可サーバー | [`authorization-server/`](./authorization-server/) | `https://localhost:4202` | アプリ①と同じ。アクセストークンの有効期間だけを 5 秒にした |
| MCP サーバー | [`mcp-server/`](./mcp-server/) | `https://localhost:4203/mcp` | アプリ①に、保護リソースメタデータ（RFC 9728）を足した |

MCP サーバーは、保護リソースメタデータを、リソースのパス（`/mcp`）の前に `/.well-known/oauth-protected-resource` を入れた URL で公開します（RFC 9728 §3.1）。
401 の `WWW-Authenticate` には `resource_metadata` を入れ、トークンがないときは `error` を付けず、無効か期限切れのときは `error="invalid_token"` を付けます（RFC 6750 §3.1）。
セッションも SSE のストリームも持たないので、`/mcp` への GET と DELETE には 405 を返します（MCP の Streamable HTTP。アプリ①③の MCP サーバーも同じ）。

Agent は、MCP の SDK に渡す `fetch` の中で、アクセストークンを付け、401 が返ったら取り直して 1 回だけ再試行します。
認可サーバーを見つけるのは最初の 401 のときだけで、次からは前回確かめた認可サーバーを使います。

1. 401 の `resource_metadata` から、保護リソースメタデータを取り、`authorization_servers` の認可サーバーを見つける。
2. 見つけた認可サーバーが、ランチャーに設定したもの（信頼してよいもの）かを確かめる。
3. 認可サーバーのメタデータを取る。MCP の Authorization が挙げる順に、RFC 8414 の `/.well-known/oauth-authorization-server`、OpenID Connect Discovery の `/.well-known/openid-configuration` を試す。このサンプルの認可サーバーは前者で返すので、そこで見つかる。
4. メタデータの `issuer` が同じか（RFC 8414 §3.3）、`authorization_grant_profiles_supported` に `urn:ietf:params:oauth:grant-profile:wag`、`grant_types_supported` に jwt-bearer があるか（§8）を確かめる。
5. WAG で主張する scope を、401 の `scope` か、保護リソースメタデータの `scopes_supported` から選び、WAG を作って交換する。

期限の前に作り直す設定（`renewBeforeExpirySeconds`）もあります。

## シーケンス図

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
    Agent->>AS: GET /.well-known/oauth-authorization-server（RFC 8414）
    AS-->>Agent: issuer、token_endpoint、grant_types_supported、authorization_grant_profiles_supported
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

## セットアップと動かし方

準備（Node.js 22 以上、`npm install`、`npm run certs`）は、リポジトリの [README のセットアップ](../../README.md#セットアップ)のとおりです。
コマンドは `wag-draft-2-app/` で実行します。

```bash
npm run app2
```

認可サーバーと MCP サーバーを起動し、ポートが待ち受けを始めたら `agent-platform` を動かします。
`agent-platform` は、ふつうの設定（ケース `normal`）で流れを一度動かし、期待どおりなら ✔ を表示してサーバーを止め、終了コード 0 で終わります。
期待と違えば、終了コード 1 で終わります。
その間、どのロールが何をしたかを端末に表示し、終わる前に `traces/app2.html` にまとめます。
ブラウザで開くか、`npm run trace` で起動するサーバー（`http://localhost:4000/app2.html`）から、その回に通った経路を、シーケンス図で一歩ずつ見られます（[動きを見る](../../README.md#動きを見る)）。

設定を変えて動かすときは、[ケース](#ケース)を引数で選びます。

```bash
npm run app2 token-expired
```

`all` を付けると、すべてのケースを一つずつ動かし、最後に結果をまとめて表示します。
ケース `wag-expired` が 71 秒待つので、終わるまでに 1 分半ほどかかります。

```bash
npm run app2 all
```

サーバーを起動したままにして、`agent-platform` だけを何度も動かすこともできます。
ケースは `npm start` の引数で選びます。

```bash
npm run app2:servers
```

```bash
cd app2-renew-token-with-new-wag/agent-platform && npm start token-expired
```

ポートは 4201〜4203 を使います。

## ケース

ケースは、ふつうの設定（`normal`）から、設定を変えた動かし方です。
`npm run app2 <ケース>` で選び、その回に通った経路を `traces/app2-<ケース>.html`（`normal` は `traces/app2.html`）に書き出します。

| ケース | 名前 | 変える設定 | 期待 |
|---|---|---|---|
| `normal` | 初回 | なし（引数を付けないときも、これを動かす）。Agent は、トークンを持たずにツールを呼ぶ | 401（`error` なし、`resource_metadata` あり）→ その URL から認可サーバーを見つける → 交換 → 再試行で 200 |
| `token-expired` | アクセストークン切れ | Agent が、期限の前に作り直さない。アクセストークンが切れた 1 秒後に、もう一度ツールを呼ぶ | 2 回目は 401（`invalid_token`）→ 見つけ直さずに交換 → 再試行で 200 |
| `renew-before-expiry` | 期限前の作り直し | アクセストークンの残りが 1.5 秒のときに、もう一度ツールを呼ぶ（Agent は、残りが 2 秒を切ったら作り直す） | 2 回目は、呼ぶ前に作り直し、401 が出ない |
| `wag-expired` | WAG 切れ | Agent が前もって作った WAG を、作ってから 71 秒後に、最初の交換に使う | 400 `invalid_grant` |

WAG の有効期間は 10 秒ですが、認可サーバーは時刻のずれを 60 秒まで許すので、WAG が拒否されるのは `exp` から 60 秒を過ぎてから（`exp` の 61 秒後から）です。
そのため `wag-expired` は、WAG を作ってから 10 + 60 + 1 = 71 秒待って交換します。

ケースは、見出し、変える設定、期待を表示してから動かし、最後に期待どおりだったかを表示します。
`token-expired` では、401 を受けた Agent が、認可サーバーを見つけ直さずに WAG を作り直し、交換して送り直すところが見えます。
次は、`npm run app2 token-expired` の出力のうち、2 回目にツールを呼ぶところからです。

```text
[agent-platform] Agent「Ticket triage」: アクセストークンの期限の 1 秒後まで、6.0 秒待ってから、もう一度ツールを呼ぶ
[agent-platform] Agent「Ticket triage」: ツール whoami を呼ぶ
[mcp] POST /mcp（tools/call whoami）（Agent「Ticket triage」から）
[mcp]   アクセストークンを受け付けない: 期限切れ（exp は 1 秒前）。error="invalid_token" の 401 を返す
[mcp]   → 401 invalid_token（WWW-Authenticate: Bearer error="invalid_token", error_description="the access token has expired", resource_metadata="https://localhost:4203/.well-known/oauth-protected-resource/mcp"）
[agent-platform] Agent「Ticket triage」: 401 を受けた（WWW-Authenticate: Bearer error="invalid_token", error_description="the access token has expired", resource_metadata="https://localhost:4203/.well-known/oauth-protected-resource/mcp"）
[agent-platform] Agent「Ticket triage」: 認可サーバーは、前に確かめた https://localhost:4202 を使う（見つけ直さない）
[agent-platform] Agent「Ticket triage」: 401 を受けたので、発行関数で新しい WAG を作る（aud は https://localhost:4202、scope は tickets:read）
[agent-platform] WIP: WAG に署名した: typ oauth-wag+jwt、iss https://localhost:4201、sub agent/ea21201e...、aud https://localhost:4202、scope tickets:read、jti 2ae91d20...、10 秒後に切れる
[agent-platform] Agent「Ticket triage」: WAG を jwt-bearer グラントでトークンエンドポイントに出す（resource は https://localhost:4203/mcp）
[as] POST /token（Agent「Ticket triage」から）
[as]   WAG を受け取った（署名はまだ確かめていない）: typ oauth-wag+jwt、iss https://localhost:4201、sub agent/ea21201e...、aud https://localhost:4202、scope tickets:read、jti 2ae91d20...、10 秒後に切れる
[as]   WAG は登録 acme-platform に一致し、その登録の鍵で署名を確かめた。typ、aud、期限などのクレームも合っている
[as]   jti 2ae91d20... を使用済みとして覚えた
[as]   登録 acme-platform の方針: この WIP の Agent には、どれにも scope tickets:read と resource https://localhost:4203/mcp を許可する
[as]   アクセストークンを発行した: sub acme-platform:agent/ea21201e...、aud https://localhost:4203/mcp、scope tickets:read、5 秒後に切れる
[as]   → 200 access_token
[agent-platform] Agent「Ticket triage」: アクセストークンを受け取った: expires_in 5 秒、aud https://localhost:4203/mcp、scope tickets:read、refresh_token はない
[agent-platform] Agent「Ticket triage」: 同じリクエストを、新しいアクセストークンで 1 回だけ送り直す
[mcp] POST /mcp（tools/call whoami）（Agent「Ticket triage」から）
[mcp]   アクセストークンを確かめた（署名、iss、aud、期限、typ）: sub acme-platform:agent/ea21201e...、scope tickets:read
[mcp]   → 200 tools/call whoami の結果
[agent-platform] Agent「Ticket triage」: 送り直した結果: 200
[agent-platform] Agent「Ticket triage」: ツール whoami の結果: {"sub":"acme-platform:agent/ea21201e...","scope":"tickets:read","exp":1797670772}
[agent-platform] Agent「Ticket triage」: MCP サーバーとの接続を閉じた
[agent-platform] → ✔ 期待どおり: 期限の 1 秒後に呼んだ: 401（invalid_token） → WAG を作って交換 → 再試行 200
```

`npm run app2 all` の出力から、見出しと結果の行だけを抜き出すと、次のとおりです。

```text
== ケース 1/4: 初回 ==
→ ✔ 期待どおり: 401（error なし） → AS を発見（https://localhost:4202） → WAG を作って交換 → 再試行 200
== ケース 2/4: アクセストークン切れ ==
→ ✔ 期待どおり: 期限の 1 秒後に呼んだ: 401（invalid_token） → WAG を作って交換 → 再試行 200
== ケース 3/4: 期限前の作り直し ==
→ ✔ 期待どおり: 残りが 2 秒を切ってから呼んだ: 期限前に WAG を作って交換（401 なし）
== ケース 4/4: WAG 切れ ==
→ ✔ 期待どおり: 作ってから 71 秒後に交換した: 400 invalid_grant（The platform must act: the assertion has expired）
```

最後に、結果をまとめて表示します。

```text
== 結果 ==
✔ 初回
✔ アクセストークン切れ
✔ 期限前の作り直し
✔ WAG 切れ

4/4 件が期待どおり。動きの記録の一覧は http://localhost:4000/
```

## ファイル

| ファイル | 中身 |
|---|---|
| [`agent-platform/src/index.ts`](./agent-platform/src/index.ts) | 引数で選んだケースの設定で WIP を起動し、Agent を作って流れを動かす |
| [`agent-platform/src/agent.ts`](./agent-platform/src/agent.ts) | Agent のランタイム（401 からの認可サーバーの発見、WAG の作り直し、再試行） |
| [`agent-platform/src/cases.ts`](./agent-platform/src/cases.ts) | ケース（ふつうの設定と、ケースごとに変える設定、期待） |
| [`agent-platform/src/report.ts`](./agent-platform/src/report.ts) | 引数でケースを選んで動かし、結果と動きの記録を出す |
| [`authorization-server/src/index.ts`](./authorization-server/src/index.ts) | 認可サーバーの起動と、WIP の登録 |
| `authorization-server/src/oidc-provider/` | CLI の生成コード（core を含む。[変えたところ](../../README.md#生成コードに入れた変更)） |
| [`mcp-server/src/index.ts`](./mcp-server/src/index.ts) | MCP サーバーと保護リソースメタデータ |
