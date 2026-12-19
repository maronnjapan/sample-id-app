# アプリ① WAG を交換して MCP サーバーを呼ぶ

Agent が Workload Authorization Grant（以下 WAG）を作り、認可サーバーでアクセストークンに交換して、MCP サーバーのツールを呼ぶアプリです。
合わない WAG（未登録の issuer、署名の不一致、期限切れなど）を、認可サーバーが拒否することも確かめます。

従っている仕様は [draft-carleton-workload-authz-grant-02](https://www.ietf.org/archive/id/draft-carleton-workload-authz-grant-02.txt) で、文中の「§」はその節の番号です。
3 つのアプリの全体と、共通の準備は、リポジトリの [README](../../README.md) にあります。

## 何をしているか

| ロール | パッケージ | URL | すること |
|---|---|---|---|
| ランチャー | [`agent-platform/`](./agent-platform/) | なし | Agent を作るたびに `agent/<UUID>` を割り当て、割り当てた値を二度と使わない（§4）。Agent に、認可サーバーの issuer と、呼ぶ MCP サーバーを設定する |
| WAG の発行関数（WIP） | [`agent-platform/`](./agent-platform/) | `https://localhost:4101` | Agent ごとに WAG（ES256、有効期間 45 秒）に署名する。署名鍵は WIP の中だけにあり、Agent には渡さない。issuer の下で openid-configuration と JWK Set を公開する |
| Agent | [`agent-platform/`](./agent-platform/) | なし | LLM を使わない MCP クライアント。認可サーバーのメタデータからトークンエンドポイントを見つけ、WAG を jwt-bearer グラントで交換し、MCP サーバーのツールを決まった順に呼ぶ |
| 認可サーバー | [`authorization-server/`](./authorization-server/) | `https://localhost:4102` | maronn-openid-connect の CLI が生成した OP。WIP を設定で登録し（§6）、登録の鍵でだけ WAG の署名を確かめて（§6.1）、アクセストークン（JWT）を発行する |
| MCP サーバー | [`mcp-server/`](./mcp-server/) | `https://localhost:4103/mcp` | 認可サーバーの JWK Set でアクセストークンを確かめ、ツール `whoami` と `list_tickets` を出す。WAG も WIP も知らない |

Agent が最初に知っているのは、ランチャーが設定した認可サーバーの issuer（`https://localhost:4102`）と、MCP サーバーの URL だけです。
トークンエンドポイントは、認可サーバーのメタデータから見つけます。
メタデータは、RFC 8414 の `/.well-known/oauth-authorization-server` から取ります。
認可サーバーは、CLI の機能 `oauth-authorization-server-metadata` で、このパスに `openid-configuration` と同じ文書を返すので、Agent はここで見つけます。
MCP の Authorization は、クライアントに RFC 8414 と OpenID Connect Discovery の両方への対応を求めるので、このパスがない認可サーバーに向けて、`/.well-known/openid-configuration` も続けて試します（このサンプルの認可サーバーでは、そこまで進みません）。
メタデータの `issuer` が設定した issuer と同じか（RFC 8414 §3.3）、`authorization_grant_profiles_supported` に WAG のプロファイルが、`grant_types_supported` に jwt-bearer があるか（§8）を確かめてから使います。

トークンリクエストには、`grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`、`assertion`（WAG）、`resource`（MCP サーバー）だけを入れ、`client_id` もクライアント認証も送りません（§5）。
認可サーバーは、WAG の `iss` に一致する登録を探し、その `jwks_uri` の鍵で署名を確かめ、`typ`、`aud`、期限、`jti` を確かめて、登録の方針が許す範囲でアクセストークンを発行します。
アクセストークンの `aud` は MCP サーバーだけで、リフレッシュトークンは発行しません（§5）。

MCP サーバーは、トークンがなければ `WWW-Authenticate: Bearer realm="…"`（`error` なし）を、検証に落ちれば `error="invalid_token"` も付けた 401 を返します（RFC 6750 §3、§3.1）。

## シーケンス図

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
    Launcher->>Agent: Agent を作り、sub（agent/UUID）と認可サーバーの issuer を設定する
    Agent->>AS: GET /.well-known/oauth-authorization-server（RFC 8414）
    AS-->>Agent: issuer、token_endpoint、grant_types_supported、authorization_grant_profiles_supported
    Note over Agent: issuer が同じか、WAG と jwt-bearer に対応するかを確かめる
    Agent->>WIP: 発行関数を呼ぶ（aud は認可サーバー、scope）
    WIP-->>Agent: WAG（typ は oauth-wag+jwt）
    Agent->>AS: POST /token（jwt-bearer、assertion、resource）。クライアント認証なし
    AS->>WIP: GET /jwks.json
    AS-->>Agent: アクセストークン（JWT、aud は MCP サーバー）。リフレッシュトークンなし
    Agent->>RS: POST /mcp（Authorization: Bearer）
    RS->>AS: GET /.well-known/jwks.json
    RS-->>Agent: ツールの結果
```

## セットアップと動かし方

準備（Node.js 22 以上、`npm install`、`npm run certs`）は、リポジトリの [README のセットアップ](../../README.md#セットアップ)のとおりです。
コマンドは `wag-draft-2-app/` で実行します。

```bash
npm run app1
```

認可サーバーと MCP サーバーを起動し、ポートが待ち受けを始めたら `agent-platform` を動かします。
`agent-platform` は、流れをひととおり動かしたあと、「確かめること」を順に実行し、`10/10 件が期待どおり` と表示してサーバーを止め、終了コード 0 で終わります。
一つでも期待と違えば、終了コード 1 で終わります。
その間、どのロールが何をしたかを端末に表示し、終わる前に `traces/app1.html` にまとめます。
ブラウザで開くか、`npm run trace` で起動するサーバー（`http://localhost:4000/app1.html`）から、リクエストと応答をシーケンス図で一歩ずつ見られます（[動きを見る](../../README.md#動きを見る)）。

サーバーを起動したままにして、`agent-platform` だけを何度も動かすこともできます。

```bash
npm run app1:servers
```

```bash
cd app1-exchange-wag-and-call-mcp/agent-platform && npm start
```

ポートは 4101〜4103 を使います。
「未登録の iss」の確かめでは、認可サーバーに登録していない issuer（`https://localhost:4109`）の名前で WAG を作りますが、このポートでは何も待ち受けません。

## WAG とアクセストークン

WAG の中身は次のとおりです。
`traces/app1.html` で `POST /token` のリクエストを選ぶと、`assertion` を復号したヘッダーとクレームを、同じように見られます。

```json
{
  "header": { "typ": "oauth-wag+jwt", "alg": "ES256", "kid": "Hh43NJYAkbcEMzAnYSpjvJQj5f9Vxe7OawWz4YH5Zbo" },
  "claims": {
    "iss": "https://localhost:4101",
    "sub": "agent/c7ac9095-a074-4d0d-8b9e-0d0dbd947c15",
    "aud": "https://localhost:4102",
    "iat": 1797151102,
    "exp": 1797151147,
    "jti": "99802e2a-875c-4540-970a-f3b4c3ea494e",
    "nickname": "Ticket triage",
    "scope": "tickets:read"
  }
}
```

交換したアクセストークンの `sub` は、認可サーバーでの登録の id と WAG の `sub` を `:` でつないだ `acme-platform:agent/c7ac9095-…` です（§4）。
`aud` は求めた `resource`（`https://localhost:4103/mcp`）だけで、応答にリフレッシュトークンはありません（§5）。
`expires_in` は 105 秒で、アクセストークンは WAG の期限（45 秒）に、認可サーバーが許す時刻のずれ（60 秒）を足した時刻より後まで使えません。

## 確かめること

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

「（追加）」の 2 件は、求められた「確かめること」にはありませんが、`invalid_scope` と `client_id` の扱いを確かめるために足しました。

確かめることは、1 件ずつ区切りの見出し（`== 確かめること 3: 署名の不一致 ==`）、作り方、期待を表示してから実行し、最後に期待どおりだったかを表示します。

```text
[agent-platform] == 確かめること 3: 署名の不一致 ==
[agent-platform] 作り方: iss と kid は正しいまま、別の鍵で署名した WAG
[agent-platform] 期待: 400 invalid_grant
[agent-platform] 確かめること: iss と kid は正しいまま、その場で作った別の鍵（ES256）で署名した WAG をトークンエンドポイントに出す（resource は https://localhost:4103/mcp）
[as] POST /token（確かめることから）
[as]   WAG を受け取った（署名はまだ確かめていない）: typ oauth-wag+jwt、iss https://localhost:4101、sub agent/61dbada4...、aud https://localhost:4102、scope tickets:read、jti 0e316c96...、44 秒後に切れる
[as]   → 400 invalid_grant（The platform must act: the assertion signature cannot be verified with the keys registered for its issuer）
[agent-platform] → ✔ 期待どおり: 400 invalid_grant（The platform must act: the assertion signature cannot be verified with the keys registered for its issuer）
```

見出しと結果の行だけを抜き出すと、次のとおりです。

```text
== 確かめること 1: 正常 ==
→ ✔ 期待どおり: 200。応答のキーは access_token, token_type, expires_in, scope。aud は ["https://localhost:4103/mcp"]。RS の whoami は {"sub":"acme-platform:agent/61dbada4...","scope":"tickets:read"}
== 確かめること 2: 未登録の iss ==
→ ✔ 期待どおり: 400 invalid_grant（An administrator of the authorization server must act: no Workload Identity Provider registration matches the assertion）
== 確かめること 3: 署名の不一致 ==
→ ✔ 期待どおり: 400 invalid_grant（The platform must act: the assertion signature cannot be verified with the keys registered for its issuer）
== 確かめること 4: typ 違い ==
→ ✔ 期待どおり: 400 invalid_grant（The platform must act: the assertion typ must be oauth-wag+jwt）
== 確かめること 5: aud 違い ==
→ ✔ 期待どおり: 400 invalid_grant（The platform must act: the assertion aud must be the issuer identifier of this authorization server, as a single value）
== 確かめること 6: 期限切れ ==
→ ✔ 期待どおり: 400 invalid_grant（The platform must act: the assertion has expired）
== 確かめること 7: jti の再利用 ==
→ ✔ 期待どおり: 1 回目は 200、2 回目は 400 invalid_grant（The platform must act: the assertion jti has already been used）
== 確かめること 8: 許可していない resource ==
→ ✔ 期待どおり: 400 invalid_target（An administrator of the authorization server must act: the agent holds no permission for the requested resource）
== 確かめること 9: （追加）許可していない scope ==
→ ✔ 期待どおり: 400 invalid_scope（An administrator of the authorization server must act: the agent holds no permission for the requested scope: tickets:write）
== 確かめること 10: （追加）client_id に意味を持たせない ==
→ ✔ 期待どおり: client_id=some-client を付けても 200。アクセストークンの client_id は acme-platform:agent/61dbada4...
```

最後に、結果をまとめて表示します。

```text
== 確かめることの結果 ==
✔ 正常
✔ 未登録の iss
✔ 署名の不一致
✔ typ 違い
✔ aud 違い
✔ 期限切れ
✔ jti の再利用
✔ 許可していない resource
✔ （追加）許可していない scope
✔ （追加）client_id に意味を持たせない

10/10 件が期待どおり
```

`error_description` は、誰が対処すべきか（認可サーバーの管理者か、プラットフォームか）で始まります（§7）。

## ファイル

| ファイル | 中身 |
|---|---|
| [`agent-platform/src/index.ts`](./agent-platform/src/index.ts) | WIP を起動し、ランチャーで Agent を作って流れを動かし、「確かめること」を実行する |
| [`agent-platform/src/launcher.ts`](./agent-platform/src/launcher.ts) | ランチャー |
| [`agent-platform/src/wip.ts`](./agent-platform/src/wip.ts) | WAG の発行関数と、WIP の openid-configuration、JWK Set |
| [`agent-platform/src/agent.ts`](./agent-platform/src/agent.ts) | Agent のランタイム（メタデータの取得、WAG の交換、MCP のツールの呼び出し） |
| [`agent-platform/src/checks.ts`](./agent-platform/src/checks.ts) | 確かめること |
| [`authorization-server/src/index.ts`](./authorization-server/src/index.ts) | 認可サーバーの起動と、WIP の登録 |
| [`authorization-server/src/replay.ts`](./authorization-server/src/replay.ts) | 使った `jti` を覚え、同じ WAG の再提示を拒否する |
| `authorization-server/src/oidc-provider/` | CLI の生成コード（[変えたところ](../../README.md#生成コードに入れた変更)） |
| [`mcp-server/src/index.ts`](./mcp-server/src/index.ts) | MCP サーバー |
