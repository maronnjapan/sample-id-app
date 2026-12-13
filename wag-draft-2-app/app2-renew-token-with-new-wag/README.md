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

WAG の期限切れを確かめるために 70 秒あまり待つので、終わるまでに 1 分半ほどかかります。
すべて期待どおりなら `4/4 件が期待どおり` と表示し、終了コード 0 で終わります。

サーバーを起動したままにして、`agent-platform` だけを動かすこともできます。

```bash
npm run app2:servers
```

```bash
cd app2-renew-token-with-new-wag/agent-platform && npm start
```

ポートは 4201〜4203 を使います。

## 確かめること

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
[Agent Ticket triage] 保護リソースメタデータ https://localhost:4203/.well-known/oauth-protected-resource/mcp から認可サーバー https://localhost:4202 を見つけ、メタデータ https://localhost:4202/.well-known/oauth-authorization-server で WAG への対応を確かめた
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

## ファイル

| ファイル | 中身 |
|---|---|
| [`agent-platform/src/index.ts`](./agent-platform/src/index.ts) | WIP を起動し、Agent を作って流れを動かし、「確かめること」を実行する |
| [`agent-platform/src/agent.ts`](./agent-platform/src/agent.ts) | Agent のランタイム（401 からの認可サーバーの発見、WAG の作り直し、再試行） |
| [`agent-platform/src/checks.ts`](./agent-platform/src/checks.ts) | 確かめること |
| [`authorization-server/src/index.ts`](./authorization-server/src/index.ts) | 認可サーバーの起動と、WIP の登録 |
| `authorization-server/src/oidc-provider/` | CLI の生成コード（[変えたところ](../../README.md#生成コードに入れた変更)） |
| [`mcp-server/src/index.ts`](./mcp-server/src/index.ts) | MCP サーバーと保護リソースメタデータ |
