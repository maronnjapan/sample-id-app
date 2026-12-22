# アプリ③ 中央 IdP がロールを MCP サーバーと scope に変換する

MCP サーバーごとに認可サーバーを持たず、中央 IdP が、どの MCP サーバーのアクセストークンも発行するアプリです。
中央 IdP は、WAG の `roles` クレームを、WIP の登録ごとの変換表で、MCP サーバーと scope に変換します。

従っている仕様は [draft-carleton-workload-authz-grant-02](https://www.ietf.org/archive/id/draft-carleton-workload-authz-grant-02.txt) で、文中の「§」はその節の番号です。
3 つのアプリの全体と、共通の準備は、リポジトリの [README](../../README.md) にあります。

## 何をしているか

| ロール | パッケージ | URL | すること |
|---|---|---|---|
| プラットフォーム Acme（ランチャー、WIP、Agent） | [`agent-platform/`](./agent-platform/) | `https://localhost:4301` | Agent ごとにロールを設定で持ち、WIP がそれを WAG の `roles` クレームに入れる |
| プラットフォーム Globex（WIP） | [`agent-platform/`](./agent-platform/) | `https://localhost:4305` | 別の issuer の WIP（ケース `globex` でだけ動かす）。同じ名前のロールでも、Acme のロールとは別のものとして扱われる |
| 中央 IdP | [`central-idp/`](./central-idp/) | `https://localhost:4302` | CLI が生成した OP。WIP の登録ごとに変換表を持ち、WAG の `roles` を、MCP サーバーと scope に変換する。判定を記録する |
| MCP サーバー X（チケット） | [`mcp-server-x-tickets/`](./mcp-server-x-tickets/) | `https://localhost:4303/mcp` | アプリ②の MCP サーバーに、ツールごとの scope の確認を足した |
| MCP サーバー Y（ログ） | [`mcp-server-y-logs/`](./mcp-server-y-logs/) | `https://localhost:4304/mcp` | X と同じ形で、ログのツールを出す |

MCP サーバー X と Y は、保護リソースメタデータの `authorization_servers` に中央 IdP だけを書きます。
Agent の見つけ方と作り直し方は、アプリ②と同じです（認可サーバーのメタデータは、RFC 8414 の `/.well-known/oauth-authorization-server` を先に試し、なければ `/.well-known/openid-configuration` を使う。中央 IdP は前者で返す）。
アプリ②の Agent に、確かめた認可サーバーの情報を MCP サーバーの間で共有する仕組みを足したので、Y が案内する中央 IdP が確かめ済みなら、メタデータを取り直しません。

ロールは、ランチャーが Agent を作るときに設定します（ふつうは `databases-team` で、[ケース](#ケース)で変える。[`agent-platform/src/cases.ts`](./agent-platform/src/cases.ts)）。
`roles` は仕様が意味を定めないクレームで（§5.1 は追加のクレームを許す）、名前は §6.2.1 の例に合わせました。
ロールそのものの定義は扱いません。

アクセストークンの `aud` は MCP サーバー一つだけなので、Agent は MCP サーバーごとにアクセストークンを持ちます。
中央 IdP は `jti` の再提示を拒否するので、Agent は MCP サーバーごとに新しい WAG を作ります。

## シーケンス図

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
    Agent->>X: GET /.well-known/oauth-protected-resource/mcp
    X-->>Agent: authorization_servers は中央 IdP
    Agent->>IdP: GET /.well-known/oauth-authorization-server（RFC 8414）
    IdP-->>Agent: issuer、token_endpoint、authorization_grant_profiles_supported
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

## セットアップと動かし方

準備（Node.js 22 以上、`npm install`、`npm run certs`）は、リポジトリの [README のセットアップ](../../README.md#セットアップ)のとおりです。
コマンドは `wag-draft-2-app/` で実行します。

```bash
npm run app3
```

中央 IdP と MCP サーバー X、Y を起動し、ポートが待ち受けを始めたら `agent-platform` を動かします。
`agent-platform` は、ふつうの設定（ケース `normal`）で流れを一度動かし、期待どおりなら ✔ を表示してサーバーを止め、終了コード 0 で終わります。
期待と違えば、終了コード 1 で終わります。
その間、どのロールが何をしたかを端末に表示し、終わる前に `traces/app3.html` にまとめます。
ブラウザで開くか、`npm run trace` で起動するサーバー（`http://localhost:4000/app3.html`）から、その回に通った経路を、シーケンス図で一歩ずつ見られます（[動きを見る](../../README.md#動きを見る)）。

設定を変えて動かすときは、[ケース](#ケース)を引数で選びます。

```bash
npm run app3 close-ticket
```

`all` を付けると、すべてのケースを一つずつ動かし、最後に結果をまとめて表示します。

```bash
npm run app3 all
```

サーバーを起動したままにして、`agent-platform` だけを何度も動かすこともできます。
ケースは `npm start` の引数で選びます。

```bash
npm run app3:servers
```

```bash
cd app3-central-idp-maps-roles-to-scopes/agent-platform && npm start close-ticket
```

ポートは 4301〜4305 を使います。
WIP は、ケースが使うプラットフォームの一つだけが待ち受けます（ふつうは Acme の 4301、ケース `globex` では Globex の 4305）。
ケース `unregistered-issuer` の間だけ、WIP Acme は 4301 の代わりに、中央 IdP に登録していない `https://localhost:4309` で待ち受けます。

## 中央 IdP の判定

中央 IdP（[`central-idp/src/index.ts`](./central-idp/src/index.ts)、[`central-idp/src/policy.ts`](./central-idp/src/policy.ts)）は、WIP の登録ごとに変換表を持ちます。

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

中央 IdP は、発行したときも拒否したときも、判定を記録します（[`central-idp/src/decision-log.ts`](./central-idp/src/decision-log.ts)）。
記録には、WAG の `iss`、`sub`、`roles`、署名を確かめたか、一致した登録、求めた `resource` と scope、根拠（個別設定か変換表か、使ったロールと無視したロール）、結果が入ります。
管理者は `GET /admin/decisions` で読めます（`Authorization: Bearer local-admin-token`）。

```json
{"at":"2026-12-13T08:09:41.312Z","verified":true,"iss":"https://localhost:4301","sub":"agent/df0b806c-6a31-4ce5-8bdd-87cbbd55bf42","roles":["databases-team"],"resource":"https://localhost:4303/mcp","requestedScope":"tickets:read comments:write tickets:write","registration":"acme-platform","basis":{"source":"role-table","usedRoles":["databases-team"],"ignoredRoles":[]},"result":"granted","scope":"tickets:read comments:write"}
```

判定は、記録するたびに、端末と動きの記録にも出ます（[ケース](#ケース)の例）。

## MCP サーバーのツールと scope

scope が足りないツールを呼ぶと、MCP サーバーは 403 と `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` を返します（RFC 6750 §3.1）。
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

## ケース

ケースは、ふつうの設定（`normal`）から、設定を変えた動かし方です。
`npm run app3 <ケース>` で選び、その回に通った経路を `traces/app3-<ケース>.html`（`normal` は `traces/app3.html`）に書き出します。

| ケース | 名前 | 変える設定 | 期待 |
|---|---|---|---|
| `normal` | 正常 | なし（引数を付けないときも、これを動かす）。Acme のロール `databases-team` の Agent が、X と Y を呼ぶ | X は `tickets:read comments:write`、Y は `logs:read logs:write` で、どのツールも呼べる。Y では中央 IdP のメタデータを取り直さない |
| `close-ticket` | 変換表で許可した scope だけが入る | Agent が、X で `whoami` のあとに `close_ticket`（`tickets:write` が要る）を呼ぶ | WAG は X の `scopes_supported` の 3 つを主張するが、アクセストークンの scope は `tickets:read comments:write`。`close_ticket` は 403 `insufficient_scope` |
| `agent-permissions` | 個別設定が変換表より先に効く | 中央 IdP の管理者が、Agent に「X で `tickets:read tickets:write`」の個別設定を入れる。Agent は X で `whoami` と `close_ticket` を、Y で `whoami` を呼ぶ | X は個別設定どおり `tickets:read tickets:write` で、`close_ticket` も呼べる。Y は 400 `invalid_target`（変換表は見ない） |
| `unregistered-issuer` | 未登録の issuer | Acme の WIP の issuer を、中央 IdP に登録していない `https://localhost:4309` にする（鍵も別） | X で 400 `invalid_grant` |
| `expired` | 期限切れ | Acme の WIP の時計を 165 秒遅らせる（WAG の `exp` が 120 秒前になる） | X で 400 `invalid_grant` |
| `jti-reuse` | jti の再利用 | Agent が、X のために作った WAG を、Y の交換にも使う | X は 200、Y は 400 `invalid_grant` |
| `frontend-team` | 許可のない resource | ランチャーが、ロール `frontend-team` の Agent を作る。Agent は X と Y を呼ぶ | X は 200（`tickets:read`）、Y は 400 `invalid_target` |
| `marketing` | 表にないロール値 | ランチャーが、ロール `marketing`（変換表にない）の Agent を作る | X で 400 `invalid_target` |
| `globex` | 別の issuer が出した同名ロール | Globex のランチャーが、ロール `databases-team` と `auditors` の Agent を作る。Agent は X と Y を呼ぶ | X は 400 `invalid_target`（Globex の変換表に `databases-team` はない）。Y は `auditors` で 200（`logs:read`） |
| `token-mixing` | X 向けのトークンを Y で使う | Agent が、X 向けのアクセストークンを、Y にも付ける | Y は 401 `invalid_token`。Agent は Y 向けのアクセストークンを取り直し、再試行で 200 |
| `unasserted-scope` | （追加）WAG が主張していない scope を求める | Agent が、WAG では `tickets:read` だけを主張し、トークンリクエストで `tickets:read comments:write` を求める | X で 400 `invalid_scope` |
| `batch` | （追加）batch で scope の確認を素通りしない | ロール `frontend-team`（X は `tickets:read` だけ）の Agent が、X で `whoami` のあと、`close_ticket` の `tools/call` を配列（JSON-RPC の batch）に入れて送る | 403 `insufficient_scope` |
| `decisions` | 判定の記録が残る | ロール `frontend-team` と `marketing` の Agent が X と Y を呼んだあと、中央 IdP の管理者が判定の記録を読む | この Agent の判定が、根拠とともに残る。X は発行（変換表。`marketing` は無視した）、Y は拒否（`invalid_target`） |

「（追加）」の 2 件は、求められたケースにはありませんが、レビューで見つけて直した問題が戻らないように足しました。

ケースは、見出し、変える設定、期待を表示してから動かし、最後に期待どおりだったかを表示します。
ケース `close-ticket` では、中央 IdP が、WAG の `roles` を登録 `acme-platform` の変換表で scope に変換し、判定を記録してから、アクセストークンを発行するところが見えます。

```text
[agent-platform] Agent「Database Migration helper」: WAG を jwt-bearer グラントでトークンエンドポイントに出す（resource は https://localhost:4303/mcp）
[idp] POST /token（Agent「Database Migration helper」から）
[idp]   WAG を受け取った（署名はまだ確かめていない）: typ oauth-wag+jwt、iss https://localhost:4301、sub agent/d592e6bc...、aud https://localhost:4302、roles databases-team、scope tickets:read comments:write tickets:write、jti f20db03a...、45 秒後に切れる
[idp]   WAG は登録 acme-platform に一致し、その登録の鍵で署名を確かめた。typ、aud、期限などのクレームも合っている
[idp]   jti f20db03a... を使用済みとして覚えた
[idp]   登録 acme-platform の変換表で roles を変換する。表にあるロール: databases-team、表にない（無視する）ロール: なし。https://localhost:4303/mcp で許可する scope: tickets:read comments:write
[idp]   求められた scope tickets:read comments:write tickets:write（WAG の scope）のうち、許可した tickets:read comments:write を発行する
[idp]   判定を記録した: 発行（scope tickets:read comments:write）。根拠は変換表（使ったロール databases-team、無視したロール なし）
[idp]   アクセストークンを発行した: sub acme-platform:agent/d592e6bc...、aud https://localhost:4303/mcp、scope tickets:read comments:write、105 秒後に切れる
[idp]   → 200 access_token
[agent-platform] Agent「Database Migration helper」: アクセストークンを受け取った: expires_in 105 秒、aud https://localhost:4303/mcp、scope tickets:read comments:write、refresh_token はない
```

同じケースの終わりでは、MCP サーバー X が、scope の足りないツールの呼び出しを 403 で断ります。

```text
[agent-platform] Agent「Database Migration helper」: ツール close_ticket を呼ぶ（引数 {"ticket":"DB-1"}）
[mcp-x] POST /mcp（tools/call close_ticket）（Agent「Database Migration helper」から）
[mcp-x]   アクセストークンを確かめた（署名、iss、aud、期限、typ）: sub acme-platform:agent/d592e6bc...、scope tickets:read comments:write
[mcp-x]   ツール close_ticket には tickets:write が要るが、アクセストークンの scope は tickets:read comments:write。403 insufficient_scope を返す
[mcp-x]   → 403 insufficient_scope（WWW-Authenticate: Bearer error="insufficient_scope", scope="tickets:write", error_description="the tool close_ticket needs tickets:write", resource_metadata="https://localhost:4303/.well-known/oauth-protected-resource/mcp"）
[agent-platform] Agent「Database Migration helper」: 403 を受けた（WWW-Authenticate: Bearer error="insufficient_scope", scope="tickets:write", error_description="the tool close_ticket needs tickets:write", resource_metadata="https://localhost:4303/.well-known/oauth-protected-resource/mcp"）。scope は認可サーバーの方針で決まるので、作り直しても増えない。再試行しない
[agent-platform] Agent「Database Migration helper」: ツール close_ticket を呼べなかった
[agent-platform] Agent「Database Migration helper」: MCP サーバー https://localhost:4303/mcp との接続を閉じた
[agent-platform] → ✔ 期待どおり: アクセストークンの scope は「tickets:read comments:write」。close_ticket（tickets:write）は 403 insufficient_scope
```

`npm run app3 all` の出力から、見出しと結果の行だけを抜き出すと、次のとおりです。

```text
== ケース 1/13: 正常 ==
→ ✔ 期待どおり: X は scope「tickets:read comments:write」で whoami、list_tickets、add_comment を、Y は scope「logs:read logs:write」で whoami、search_logs を呼べた。Y では中央 IdP のメタデータを取り直さなかった
== ケース 2/13: 変換表で許可した scope だけが入る ==
→ ✔ 期待どおり: アクセストークンの scope は「tickets:read comments:write」。close_ticket（tickets:write）は 403 insufficient_scope
== ケース 3/13: 個別設定が変換表より先に効く ==
→ ✔ 期待どおり: X は scope「tickets:read tickets:write」で close_ticket も呼べた。Y は 400 invalid_target（An administrator of the authorization server must act: the agent holds no permission for the requested resource）
== ケース 4/13: 未登録の issuer ==
→ ✔ 期待どおり: X で 400 invalid_grant（An administrator of the authorization server must act: no Workload Identity Provider registration matches the assertion）
== ケース 5/13: 期限切れ ==
→ ✔ 期待どおり: X で 400 invalid_grant（The platform must act: the assertion has expired）
== ケース 6/13: jti の再利用 ==
→ ✔ 期待どおり: X は 200（scope「tickets:read comments:write」）、同じ WAG を出した Y は 400 invalid_grant（The platform must act: the assertion jti has already been used）
== ケース 7/13: 許可のない resource ==
→ ✔ 期待どおり: X は 200（scope「tickets:read」）、Y は 400 invalid_target（An administrator of the authorization server must act: the agent holds no permission for the requested resource）
== ケース 8/13: 表にないロール値 ==
→ ✔ 期待どおり: X で 400 invalid_target（An administrator of the authorization server must act: the agent holds no permission for the requested resource）
== ケース 9/13: 別の issuer が出した同名ロール ==
→ ✔ 期待どおり: X は 400 invalid_target（An administrator of the authorization server must act: the agent holds no permission for the requested resource）。Y は 200（scope「logs:read」）
== ケース 10/13: X 向けのトークンを Y で使う ==
→ ✔ 期待どおり: Y は 401 invalid_token（X 向けのトークン）。Y 向けに取り直した scope「logs:read logs:write」のトークンで、再試行は 200
== ケース 11/13: （追加）WAG が主張していない scope を求める ==
→ ✔ 期待どおり: X で 400 invalid_scope（The platform must act: the assertion does not assert the requested scope: comments:write）
== ケース 12/13: （追加）batch で scope の確認を素通りしない ==
→ ✔ 期待どおり: scope「tickets:read」のトークンで batch を送ると 403（WWW-Authenticate: Bearer error="insufficient_scope", scope="tickets:write", error_description="the tool close_ticket needs tickets:write", resource_metadata="https://localhost:4303/.well-known/oauth-protected-resource/mcp"）
== ケース 13/13: 判定の記録が残る ==
→ ✔ 期待どおり: この Agent の判定は 2 件。X は発行（scope tickets:read。根拠は変換表、使ったロール frontend-team、無視したロール marketing）、Y は拒否（invalid_target。根拠は変換表、使ったロール frontend-team、無視したロール marketing）
```

最後に、結果をまとめて表示します。

```text
== 結果 ==
✔ 正常
✔ 変換表で許可した scope だけが入る
✔ 個別設定が変換表より先に効く
✔ 未登録の issuer
✔ 期限切れ
✔ jti の再利用
✔ 許可のない resource
✔ 表にないロール値
✔ 別の issuer が出した同名ロール
✔ X 向けのトークンを Y で使う
✔ （追加）WAG が主張していない scope を求める
✔ （追加）batch で scope の確認を素通りしない
✔ 判定の記録が残る

13/13 件が期待どおり。動きの記録の一覧は http://localhost:4000/
```

## ファイル

| ファイル | 中身 |
|---|---|
| [`agent-platform/src/index.ts`](./agent-platform/src/index.ts) | 引数で選んだケースの設定で WIP（Acme か Globex）を起動し、Agent を作って流れを動かす |
| [`agent-platform/src/launcher.ts`](./agent-platform/src/launcher.ts) | ランチャー（Agent ごとのロール） |
| [`agent-platform/src/wip.ts`](./agent-platform/src/wip.ts) | WAG の発行関数（`roles` を入れる） |
| [`agent-platform/src/agent.ts`](./agent-platform/src/agent.ts) | Agent のランタイム（認可サーバーの情報を MCP サーバーの間で共有する） |
| [`agent-platform/src/cases.ts`](./agent-platform/src/cases.ts) | ケース（ふつうの設定と、ケースごとに変える設定、期待） |
| [`agent-platform/src/report.ts`](./agent-platform/src/report.ts) | 引数でケースを選んで動かし、結果と動きの記録を出す |
| [`central-idp/src/index.ts`](./central-idp/src/index.ts) | 中央 IdP の起動、WIP の登録と変換表、管理者の API |
| [`central-idp/src/policy.ts`](./central-idp/src/policy.ts) | ロールを MCP サーバーと scope に変換する判定 |
| [`central-idp/src/decision-log.ts`](./central-idp/src/decision-log.ts) | 判定の記録 |
| `central-idp/src/oidc-provider/` | CLI の生成コード（core を含む。[変えたところ](../../README.md#生成コードに入れた変更)） |
| [`mcp-server-x-tickets/src/index.ts`](./mcp-server-x-tickets/src/index.ts) | MCP サーバー X |
| [`mcp-server-y-logs/src/index.ts`](./mcp-server-y-logs/src/index.ts) | MCP サーバー Y |
