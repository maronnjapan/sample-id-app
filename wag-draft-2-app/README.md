# Workload Authorization Grant（draft-02）を全ロールで動かすサンプル

[draft-carleton-workload-authz-grant-02](https://www.ietf.org/archive/id/draft-carleton-workload-authz-grant-02.txt)（WAG、IETF の個人ドラフトの第 2 版）の全部のロールを、手元の 1 コマンドで動かします。

WAG は、Agent を動かすプラットフォームの Workload Identity Provider が Agent ごとに短命の JWT を発行し、認可サーバーはその Workload Identity Provider を一度登録するだけで、初めて見る Agent にもアクセストークンを発行する、という仕組みです。
Agent を一つずつ認可サーバーに登録する必要がなく、それでいてどの Agent の操作かを追えます。

## ロールとファイル

| ロール | ファイル | 仕様の対応する箇所 |
|---|---|---|
| Platform と Workload Identity Provider | [`src/platform.ts`](./src/platform.ts) | §3 の 2、§4（Agent Identifier）、§5 と §5.1（WAG の発行）、§6.1（鍵を URL で公開） |
| Authorization Server | [`src/authorization-server.ts`](./src/authorization-server.ts) と [`src/oidc-provider/`](./src/oidc-provider/) | §3 の 1 と §6（登録）、§5 と §6.1（検証と発行）、§6.2（方針）、§7（エラー）、§8（メタデータ） |
| Resource Server（MCP サーバー） | [`src/resource-server.ts`](./src/resource-server.ts) | §2、§5（`aud` をリソースに絞ったアクセストークン） |
| Agent（疑似的なもの） | [`src/agent.ts`](./src/agent.ts) | §3 の 3、§5（トークンリクエスト） |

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

`npm run certs` は、`localhost` の自己署名証明書を `certs/` に作ります。
WAG の `iss` は https の URL でなければならない（§5.1）ので、どのロールも HTTPS で動かし、`npm run demo` はこの証明書を `NODE_EXTRA_CA_CERTS` で信頼します。

`npm run demo` は、3 つのサーバーを一つのプロセスで起動し（Platform は 4001、Authorization Server は 4002、Resource Server は 4003）、[`src/demo.ts`](./src/demo.ts) の流れを動かして終わります。

1. Platform が、役割 `databases-team` の Agent を 2 つ作る（§6.2.1 の例）。認可サーバーには何も登録しない。
2. それぞれの Agent が WAG を得て、アクセストークンに引き換え、MCP サーバーのチケットにコメントする。コメントには、どの Agent が書いたか（`acme-platform:agent/...`）が残る。
3. 役割のない Agent は、認可サーバーの方針が何も許可しないので拒否される。エラーは、誰が対処すべきか（`An administrator of the authorization server must act: ...`）と、手がかりのリンク（`error_uri`）を返す（§7）。

サーバーを止めずに `curl` で試すときは、`--keep` を付けます。

```bash
npm run demo -- --keep
```

```bash
curl --cacert certs/localhost.pem https://localhost:4002/.well-known/openid-configuration
```

## 認可サーバーのコードについて

`src/oidc-provider/` は、[maronn-openid-connect](https://github.com/maronnjapan/maronn-openid-connect) の CLI（`@maronn-openid-connect/cli`）が生成するコードです。手では書き換えていません。

```bash
npx maronn-oidc generate hono --enable wag-draft-02 --output ./src/oidc-provider --force
```

ただし、機能 `wag-draft-02` は [maronn-openid-connect の PR #304](https://github.com/maronnjapan/maronn-openid-connect/pull/304) で足している途中で、公開されているパッケージにはまだ入っていません。
そこで、「入ったらこのコードになる」という前提で、次のように組んでいます。

- `package.json` は、公開されている `@maronn-openid-connect/core` 0.13.0 と `@maronn-openid-connect/cli` 0.18.0 を、バージョンを固定して入れています。
- `src/oidc-provider/` は、PR #304 のブランチでビルドした CLI に、上のコマンドを実行させた出力です。公開版の CLI 0.18.0 が `--enable wag-draft-02` なしで生成するコードとの差は、WAG の部分（`features/wag-draft-02/`、トークンエンドポイントの二つのブロック `[dispatch-wag-draft-02]` と `[dispatch-authenticated-wag-draft-02]` とその説明、`features/enabled.ts`、設定ファイル）だけです。
- 生成コードが使う `@maronn-openid-connect/experimental/wag-draft-02` は、PR #304 の `packages/experimental/src/wag-draft-02/` の写しを [`vendor/maronn-openid-connect-experimental/`](./vendor/maronn-openid-connect-experimental/) に置き、`file:` で参照しています。

機能が公開されたら、`vendor/` を消して `@maronn-openid-connect/experimental` を公開版に替え、上のコマンドで生成し直せば、同じ構成になります。

このサンプルが書いているのは、生成物を起動する [`src/authorization-server.ts`](./src/authorization-server.ts) だけです。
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
- 鍵、Agent、チケットは、プロセスのメモリーにあるだけです。
