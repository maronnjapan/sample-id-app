# アプリ① WAG を交換して MCP サーバーを呼ぶ

Agent が Workload Authorization Grant（以下 WAG）を作り、認可サーバーでアクセストークンに交換して、MCP サーバーのツールを呼ぶアプリです。
設定を変えて動かすと（[ケース](#ケース)）、合わない WAG（未登録の issuer、署名の不一致、期限切れなど）を認可サーバーが拒否するところも見られます。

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
`agent-platform` は、ふつうの設定（ケース `normal`）で流れを一度動かし、期待どおりなら ✔ を表示してサーバーを止め、終了コード 0 で終わります。
期待と違えば、終了コード 1 で終わります。
その間、どのロールが何をしたかを端末に表示し、終わる前に `traces/app1.html` にまとめます。
ブラウザで開くか、`npm run trace` で起動するサーバー（`http://localhost:4000/app1.html`）から、その回に通った経路を、シーケンス図で一歩ずつ見られます（[動きを見る](../../README.md#動きを見る)）。

設定を変えて動かすときは、[ケース](#ケース)を引数で選びます。

```bash
npm run app1 wrong-key
```

`all` を付けると、すべてのケースを一つずつ動かし、最後に結果をまとめて表示します。

```bash
npm run app1 all
```

サーバーを起動したままにして、`agent-platform` だけを何度も動かすこともできます。
ケースは `npm start` の引数で選びます。

```bash
npm run app1:servers
```

```bash
cd app1-exchange-wag-and-call-mcp/agent-platform && npm start wrong-key
```

ポートは 4101〜4103 を使います。
ケース `unregistered-iss` の間だけ、WIP は 4101 の代わりに、認可サーバーに登録していない `https://localhost:4109` で待ち受けます。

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

## ケース

ケースは、ふつうの設定（`normal`）から、設定を一つ変えた動かし方です。
`npm run app1 <ケース>` で選び、その回に通った経路を `traces/app1-<ケース>.html`（`normal` は `traces/app1.html`）に書き出します。

| ケース | 名前 | 変える設定 | 期待 |
|---|---|---|---|
| `normal` | 正常 | なし（引数を付けないときも、これを動かす） | 200。応答に `refresh_token` がなく、アクセストークンの `aud` は MCP サーバーだけ。MCP サーバーのツールを呼べる |
| `unregistered-iss` | 未登録の iss | WIP の issuer を、認可サーバーに登録していない `https://localhost:4109` にする（鍵も別） | 400 `invalid_grant` |
| `wrong-key` | 署名の不一致 | WIP が、JWK Set に載せていない鍵で署名する（`iss` と `kid` は正しいまま） | 400 `invalid_grant` |
| `typ` | typ 違い | WIP が、WAG の `typ` を `JWT` にする | 400 `invalid_grant` |
| `aud` | aud 違い | Agent が、別の認可サーバー（`https://localhost:4999`）宛てに作った WAG を出す | 400 `invalid_grant` |
| `expired` | 期限切れ | WIP の時計を 165 秒遅らせる（WAG の `exp` が 120 秒前になる） | 400 `invalid_grant` |
| `jti-reuse` | jti の再利用 | Agent が仕事を 2 回して、2 回目は 1 回目の WAG をもう一度出す | 1 回目は 200、2 回目は 400 `invalid_grant` |
| `resource` | 許可していない resource | Agent の `resource` を `https://localhost:4103/admin` にする | 400 `invalid_target` |
| `scope` | （追加）許可していない scope | Agent が、登録の方針が許可しない `tickets:write` も、WAG の `scope` に入れる | 400 `invalid_scope` |
| `client-id` | （追加）client_id に意味を持たせない | Agent が、トークンリクエストに `client_id=some-client` を付ける | 200。アクセストークンの `client_id` は `acme-platform:agent/…` のまま |

「（追加）」の 2 件は、求められたケースにはありませんが、`invalid_scope` と `client_id` の扱いを確かめるために足しました。

ケースは、見出し（`== ケース: 署名の不一致 ==`）、変える設定、期待を表示してから動かし、最後に期待どおりだったかを表示します。
次は、`npm run app1 wrong-key` の出力から、サーバーの起動の行を除いたものです。

```text
[agent-platform] == ケース: 署名の不一致 ==
[agent-platform] 設定: WIP が、JWK Set に載せていない鍵で署名する（iss と kid は正しいまま）
[agent-platform] 期待: 400 invalid_grant
[agent-platform] WIP: 署名鍵（ES256）をファイル ../../certs/app1-wip-key.pem から読んだ。kid は yQNFUDS1mfvwED6zQE1EnC8mmWkX3n7ejfYa-DOSGho
[agent-platform] WIP: WAG を発行してよい認可サーバー: https://localhost:4102。WAG の有効期間は 45 秒
[agent-platform] WIP: 署名には、JWK Set に載せていない別の鍵を使う（ヘッダーの kid は yQNFUDS1mfvwED6zQE1EnC8mmWkX3n7ejfYa-DOSGho のまま）
[agent-platform] WIP: openid-configuration と JWK Set（https://localhost:4101/jwks.json）を公開した
[agent-platform] ランチャー: Agent を作った: sub agent/1b83c14a...、nickname Ticket triage
[agent-platform] Agent「Ticket triage」: 認可サーバー https://localhost:4102 のメタデータを取りに行く
[as] GET /.well-known/oauth-authorization-server（Agent「Ticket triage」から） → 200 認可サーバーのメタデータ
[agent-platform] Agent「Ticket triage」: メタデータを確かめた: issuer が同じで、WAG のプロファイルと jwt-bearer グラントに対応している。トークンエンドポイントは https://localhost:4102/token
[agent-platform] Agent「Ticket triage」: 発行関数で WAG を作る（aud は認可サーバーの issuer、scope は tickets:read）
[agent-platform] WIP: WAG に署名した: typ oauth-wag+jwt、iss https://localhost:4101、sub agent/1b83c14a...、aud https://localhost:4102、scope tickets:read、jti 36f2d6fc...、45 秒後に切れる
[agent-platform] Agent「Ticket triage」: WAG を jwt-bearer グラントでトークンエンドポイントに出す（resource は https://localhost:4103/mcp）。client_id もクライアント認証も送らない
[as] POST /token（Agent「Ticket triage」から）
[as]   WAG を受け取った（署名はまだ確かめていない）: typ oauth-wag+jwt、iss https://localhost:4101、sub agent/1b83c14a...、aud https://localhost:4102、scope tickets:read、jti 36f2d6fc...、45 秒後に切れる
[agent-platform] WIP: GET /jwks.json（認可サーバーから） → 200 JWK Set（鍵 1 個）
[as]   → 400 invalid_grant（The platform must act: the assertion signature cannot be verified with the keys registered for its issuer）
[agent-platform] Agent「Ticket triage」: トークンエンドポイントが 400 invalid_grant で断ったので、MCP サーバーは呼ばない
[agent-platform] → ✔ 期待どおり: 400 invalid_grant（The platform must act: the assertion signature cannot be verified with the keys registered for its issuer）
[agent-platform] 動きの記録: http://localhost:4000/app1-wrong-key.html（npm run trace で起動したサーバー）
[agent-platform]   ファイル: file:///…/wag-draft-2-app/traces/app1-wrong-key.html
```

`npm run app1 all` の出力から、見出しと結果の行だけを抜き出すと、次のとおりです。

```text
== ケース 1/10: 正常 ==
→ ✔ 期待どおり: 200。応答のキーは access_token, token_type, expires_in, scope。aud は ["https://localhost:4103/mcp"]。MCP サーバーの whoami は {"sub":"acme-platform:agent/31a62cb4...","scope":"tickets:read"}
== ケース 2/10: 未登録の iss ==
→ ✔ 期待どおり: 400 invalid_grant（An administrator of the authorization server must act: no Workload Identity Provider registration matches the assertion）
== ケース 3/10: 署名の不一致 ==
→ ✔ 期待どおり: 400 invalid_grant（The platform must act: the assertion signature cannot be verified with the keys registered for its issuer）
== ケース 4/10: typ 違い ==
→ ✔ 期待どおり: 400 invalid_grant（The platform must act: the assertion typ must be oauth-wag+jwt）
== ケース 5/10: aud 違い ==
→ ✔ 期待どおり: 400 invalid_grant（The platform must act: the assertion aud must be the issuer identifier of this authorization server, as a single value）
== ケース 6/10: 期限切れ ==
→ ✔ 期待どおり: 400 invalid_grant（The platform must act: the assertion has expired）
== ケース 7/10: jti の再利用 ==
→ ✔ 期待どおり: 1 回目は 200、2 回目は 400 invalid_grant（The platform must act: the assertion jti has already been used）
== ケース 8/10: 許可していない resource ==
→ ✔ 期待どおり: 400 invalid_target（An administrator of the authorization server must act: the agent holds no permission for the requested resource）
== ケース 9/10: （追加）許可していない scope ==
→ ✔ 期待どおり: 400 invalid_scope（An administrator of the authorization server must act: the agent holds no permission for the requested scope: tickets:write）
== ケース 10/10: （追加）client_id に意味を持たせない ==
→ ✔ 期待どおり: client_id=some-client を付けても 200。アクセストークンの client_id は acme-platform:agent/bc522227...
```

最後に、結果をまとめて表示します。

```text
== 結果 ==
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

10/10 件が期待どおり。動きの記録の一覧は http://localhost:4000/
```

`error_description` は、誰が対処すべきか（認可サーバーの管理者か、プラットフォームか）で始まります（§7）。

## ファイル

| ファイル | 中身 |
|---|---|
| [`agent-platform/src/index.ts`](./agent-platform/src/index.ts) | 引数で選んだケースの設定で WIP を起動し、ランチャーで Agent を作って流れを動かす |
| [`agent-platform/src/launcher.ts`](./agent-platform/src/launcher.ts) | ランチャー |
| [`agent-platform/src/wip.ts`](./agent-platform/src/wip.ts) | WAG の発行関数と、WIP の openid-configuration、JWK Set |
| [`agent-platform/src/agent.ts`](./agent-platform/src/agent.ts) | Agent のランタイム（メタデータの取得、WAG の交換、MCP のツールの呼び出し） |
| [`agent-platform/src/cases.ts`](./agent-platform/src/cases.ts) | ケース（ふつうの設定と、ケースごとに変える設定、期待） |
| [`agent-platform/src/report.ts`](./agent-platform/src/report.ts) | 引数でケースを選んで動かし、結果と動きの記録を出す |
| [`authorization-server/src/index.ts`](./authorization-server/src/index.ts) | 認可サーバーの起動と、WIP の登録 |
| [`authorization-server/src/replay.ts`](./authorization-server/src/replay.ts) | 使った `jti` を覚え、同じ WAG の再提示を拒否する |
| `authorization-server/src/oidc-provider/` | CLI の生成コード（core を含む。[変えたところ](../../README.md#生成コードに入れた変更)） |
| [`mcp-server/src/index.ts`](./mcp-server/src/index.ts) | MCP サーバー |
