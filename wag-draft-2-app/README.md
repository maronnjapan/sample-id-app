# Workload Authorization Grant（draft-02）を全ロールで動かすサンプル

[draft-carleton-workload-authz-grant-02](https://www.ietf.org/archive/id/draft-carleton-workload-authz-grant-02.txt)（WAG、IETF の個人ドラフトの第 2 版）の全部のロールを、ロールごとに分けた別々のアプリとして、手元で動かします。

WAG は、Agent を動かすプラットフォームの Workload Identity Provider が Agent ごとに短命の JWT を発行し、認可サーバーはその Workload Identity Provider を一度登録するだけで、初めて見る Agent にもアクセストークンを発行する、という仕組みです。
Agent を一つずつ認可サーバーに登録する必要がなく、それでいてどの Agent の操作かを追えます。

## ロールとアプリ

ロールごとにディレクトリを分け、それぞれを別のアプリにしています。
どのアプリも自分の `package.json`、`tsconfig.json`、`src/index.ts` を持ち、別のプロセスで動き、ほかのロールとは HTTPS でだけやり取りします。

| ロール | アプリ | URL | 仕様の対応する箇所 |
|---|---|---|---|
| Platform と Workload Identity Provider | [`platform/`](./platform/src/index.ts) | `https://localhost:4001` | §3 の 2、§4（Agent Identifier）、§5 と §5.1（WAG の発行）、§6.1（鍵を URL で公開） |
| Authorization Server | [`authorization-server/`](./authorization-server/src/index.ts) | `https://localhost:4002` | §3 の 1 と §6（登録）、§5 と §6.1（検証と発行）、§6.2（方針）、§7（エラー）、§8（メタデータ） |
| Resource Server（MCP サーバー） | [`resource-server/`](./resource-server/src/index.ts) | `https://localhost:4003/mcp` | §2、§5（`aud` をリソースに絞ったアクセストークン） |
| Agent（疑似的なもの） | [`agent/`](./agent/src/index.ts) | サーバーではない | §3 の 3、§5（トークンリクエスト） |

Workload Identity Provider は、仕様が「Platform の一部で、WAG を発行するもの」と定義している（§2）ので、Platform と同じアプリに入れています。

ほかのロールの URL は、それぞれのアプリの `src/index.ts` の先頭に定数で書いています。

```text
Workload Identity                         Authorization   Resource
    Provider       Agent                   Server (AS)   Server (RS)
        |            |                          |             |
(1)  [管理者が Workload Identity Provider を登録する]             |
        |            |                          |             |
(2)  [Platform が Agent を作る。AS にも RS にも何も送らない]       |
        |            |                          |             |
(3)     |--- WAG --->|                          |             |
        |            |--- POST /token --------->|             |
        |            |    grant_type=jwt-bearer |             |
        |            |    assertion=<WAG>       |             |
        |            |    resource=<RS>         |             |
        |            |<-- access token ---------|             |
        |            |--- MCP のツール呼び出し + access token --->|
```

どのロールも、WAG を満たすのに要る最小限だけを実装しています。
Agent は実際の AI エージェントではなく、決まった順にリクエストを送るスクリプトです。

## 動かす

Node.js 22 以上と `openssl` が要ります。

```bash
npm install
```

```bash
npm run certs
```

```bash
npm run demo
```

3 つのコマンドは、このディレクトリ（`wag-draft-2-app/`）で実行します。
ここは npm workspaces のルートで、`npm install` が 4 つのアプリの依存をまとめて入れます。

`npm run certs` は、`localhost` の自己署名証明書を `certs/` に作ります。
WAG の `iss` は https の URL でなければならない（§5.1）ので、どのサーバーも HTTPS で動かし、ほかのロールを呼ぶアプリはこの証明書を `NODE_EXTRA_CA_CERTS` で信頼します。

`npm run demo` は、3 つのサーバーをそれぞれ別のプロセスで起動し、待ち受けを始めたら [`demo.mjs`](./demo.mjs) の筋書きを動かして、全部を止めます。
`demo.mjs` はどのロールでもなく、Platform の利用者が Agent を作る操作と、Platform が Agent を起動するところを代わりにします。

1. Platform に、役割 `databases-team` の Agent を 2 つ作らせる（§6.2.1 の例）。認可サーバーには何も登録しない。
2. Agent のアプリを、Agent ごとに 1 回ずつ起動する。Agent は WAG を得て、アクセストークンに引き換え、MCP サーバーのチケットにコメントする。コメントには、どの Agent が書いたか（`acme-platform:agent/...`）が残る。
3. 役割のない Agent は、認可サーバーの方針が何も許可しないので拒否される。エラーは、誰が対処すべきか（`An administrator of the authorization server must act: ...`）と、手がかりのリンク（`error_uri`）を返す（§7）。

### アプリを一つずつ動かす

サーバーだけを起動したままにするときは、次を実行します。

```bash
npm start
```

別のターミナルから、筋書きを動かしたり、`curl` で試したりできます。

```bash
npm run scenario
```

```bash
curl --cacert certs/localhost.pem https://localhost:4002/.well-known/openid-configuration
```

アプリを一つだけ起動するときは、そのディレクトリで `npm start` を実行します。
証明書を `../certs/` から読むので、アプリのディレクトリで実行してください。

```bash
cd authorization-server && npm start
```

Agent のアプリは、Platform が `POST /agents` の応答で返す `credential` を、環境変数 `AGENT_CREDENTIAL` で受け取ります。

## 認可サーバーのコードについて

[`authorization-server/src/oidc-provider/`](./authorization-server/src/oidc-provider/) は、[maronn-openid-connect](https://github.com/maronnjapan/maronn-openid-connect) の CLI（`@maronn-openid-connect/cli`）が生成するコードです。手では書き換えていません。

```bash
cd authorization-server && npx maronn-oidc generate hono --enable wag-draft-02 --output ./src/oidc-provider --force
```

ただし、機能 `wag-draft-02` は [maronn-openid-connect の PR #304](https://github.com/maronnjapan/maronn-openid-connect/pull/304) で足している途中で、公開されているパッケージにはまだ入っていません。
そこで、「入ったらこのコードになる」という前提で、次のように組んでいます。

- `authorization-server/package.json` は、公開されている `@maronn-openid-connect/core` 0.13.0 と `@maronn-openid-connect/cli` 0.18.0 を、バージョンを固定して入れています。
- `authorization-server/src/oidc-provider/` は、PR #304 のブランチでビルドした CLI に、上のコマンドを実行させた出力です。公開版の CLI 0.18.0 が `--enable wag-draft-02` なしで生成するコードとの差は、WAG の部分（`features/wag-draft-02/`、トークンエンドポイントの二つのブロック `[dispatch-wag-draft-02]` と `[dispatch-authenticated-wag-draft-02]` とその説明、`features/enabled.ts`、設定ファイル）だけです。
- 生成コードが使う `@maronn-openid-connect/experimental/wag-draft-02` は、PR #304 の `packages/experimental/src/wag-draft-02/` の写しを [`authorization-server/vendor/maronn-openid-connect-experimental/`](./authorization-server/vendor/maronn-openid-connect-experimental/) に置き、`file:` で参照しています。

機能が公開されたら、`authorization-server/vendor/` を消して `@maronn-openid-connect/experimental` を公開版に替え、上のコマンドで生成し直せば、同じ構成になります。

認可サーバーのアプリでこのサンプルが書いているのは、生成物を起動する [`authorization-server/src/index.ts`](./authorization-server/src/index.ts) だけです。
そこで、管理者の作業にあたる Workload Identity Provider の登録（issuer、鍵の URL、`roles` クレームを権限に対応づける方針）をしています。

## 仕様との対応

| 仕様が求めること | このサンプルでの実装 |
|---|---|
| Agent Identifier は不透明で変わらず、Workload Identity Provider の中で一意で、使い回さない（§4） | Platform だけが乱数の UUID で採番する |
| `typ` は `oauth-wag+jwt`（§5.1） | Workload Identity Provider が発行する JWT は WAG だけで、すべてこの `typ` を持つ |
| `iss` は https の URL、`aud` は認可サーバーの issuer identifier を一つ、`exp` / `iat` / `jti` は必須（§5.1） | `jose` の `SignJWT` で入れる。`aud` は、知っている認可サーバーにだけ発行する |
| アサーションは短命にする（§5） | 有効期間は 300 秒 |
| `nickname` は 64 文字まで。認可には使わない（§5.1、§10） | Platform が 64 文字に切る。認可サーバーの方針には渡らない |
| 鍵を URL で公開する（§6.1） | `https://localhost:4001/jwks.json` |
| WAG のトークンタイプは `urn:ietf:params:oauth:token-type:wag`（§5） | Workload Identity Provider は Token Exchange（RFC 8693）の形で WAG を発行し、`requested_token_type` と `issued_token_type` に使う |
| トークンリクエストは `jwt-bearer` グラントで、`assertion` と `resource` を送る。クライアント認証は要らない（§5） | Agent は `client_id` も資格情報も送らない |
| 認可サーバーは Agent ごとの登録を求めず、リフレッシュトークンを発行せず、アクセストークンの `aud` をリソースに絞る（§5） | 生成コードの `wag-draft-02` の機能 |
| 一致する登録の鍵でだけ署名を検証する（§6.1） | 同上 |
| クレームから権限を決める（§6.2） | 登録の `permissions` が、`roles` の `databases-team` を `tickets:read` と `comments:write` に対応づける |
| 失敗したとき、誰が対処すべきかとリンクを返す（§7） | 生成コードが `error_description` に書き、`error_uri` に `https://localhost:4002/help/wag` を入れる |
| メタデータで対応を知らせる（§8） | Agent は、トークンリクエストの前に `authorization_grant_profiles_supported` を確かめる |

## 手元で動かすための割り切り

- Agent を作る `POST /agents` は、認証していません。実際の Platform では、利用者や管理者の操作です。
- Agent が Workload Identity Provider に自分を示す資格情報は、Platform が返す乱数の値です。Agent が WAG を得る方法は、仕様の範囲外です（§5）。
- 鍵、Agent、チケットは、それぞれのアプリのプロセスのメモリーにあるだけです。
- ほかのロールの URL と、証明書の場所（`../certs/`）は、設定ファイルや環境変数にせず、各アプリのコードに直接書いています。
