/**
 * アプリ①の認可サーバー。
 *
 * `oidc-provider/` は CLI（`maronn-oidc generate hono --enable wag-draft-02 ...`）の生成物で、WAG の検証とアクセストークンの発行はその中にある。
 * OP の仕様準拠のロジック（core）も、npm のパッケージではなく、生成物の `oidc-provider/core/` にある。
 * `npm run generate` は、生成物を `--update` で生成し直す（このサンプルが変えたファイルは上書きしない）。
 * このファイルは、WIP の事前登録（流れの 3）をして、生成物を起動する。
 * 生成物に手を入れたのは、jti の再提示を拒否する 1 か所だけである（src/replay.ts）。
 * メタデータは、生成物が /.well-known/oauth-authorization-server（RFC 8414、機能 oauth-authorization-server-metadata）と
 * /.well-known/openid-configuration の両方で、同じ文書を公開する。
 * 受けたリクエストと応答、処理の途中のメモは、動きの記録に残す（src/trace.ts）。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { peekJwt, summarizeJwt } from '@wag-sample/trace';
import { Hono } from 'hono';
import { applyOidc } from './oidc-provider/apply.js';
import { wagDraft02Config } from './oidc-provider/features/wag-draft-02/config.js';
import { loadSigningKey } from './signing-key.js';
import { authorizationServer, tracer } from './trace.js';

/** この認可サーバーの issuer identifier。WAG の aud と比べる値でもある。 */
const AUTHORIZATION_SERVER = 'https://localhost:4102';
/** 信頼する WIP の issuer identifier。 */
const WIP_ISSUER = 'https://localhost:4101';
/** アクセストークンを発行してよいリソースサーバー（MCP サーバー）。 */
const RESOURCE = 'https://localhost:4103/mcp';

// 流れの 3：WIP を事前に登録する。仕様は登録の方法を決めていない（draft-02 §6）ので、設定に issuer と jwks_uri を書く。
// Agent ごとの登録はしない（draft-02 §5 の MUST NOT）。
wagDraft02Config.registrations.push({
  id: 'acme-platform',
  issuer: WIP_ISSUER,
  jwksUri: `${WIP_ISSUER}/jwks.json`,
  // この登録の方針（draft-02 §6.2）。この WIP の Agent には、どれにも同じ範囲を許可する。
  permissions: () => {
    const permitted = { scopes: ['tickets:read'], resources: [RESOURCE] };
    authorizationServer.note(
      `登録 acme-platform の方針: この WIP の Agent には、どれにも scope ${permitted.scopes.join(' ')} と resource ${permitted.resources.join(' ')} を許可する`,
    );
    return permitted;
  },
});
authorizationServer.startup(`WIP を登録した: id acme-platform、issuer ${WIP_ISSUER}、jwks_uri ${WIP_ISSUER}/jwks.json`);

// HTTPS の証明書（npm run certs が作る）。署名鍵より先に読み、証明書がなければここで止まる。
const tls = { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') };

// アクセストークンに署名する鍵。ファイルに置き、次に起動したときも同じ鍵を使う（src/signing-key.ts）。
// 起動したままのリソースサーバーが、キャッシュした鍵で検証できる。本番向けの鍵の管理は扱わない。
const { privateKey, publicJwk, kid, origin } = await loadSigningKey({ alg: 'RS256', file: '../../certs/app1-as-key.pem' });
const signingKey = { privateKey, publicJwk, keyId: kid };
authorizationServer.startup(`アクセストークンの署名鍵（RS256）を${origin}。kid は ${kid}`);

const app = new Hono();
// 受けたリクエストと応答を記録する（動きを見るためだけ）。
app.use(tracer.middleware(authorizationServer.party));
// トークンエンドポイントに届いた WAG と、発行したアクセストークンを書き留める（動きを見るためだけ。処理は生成物がする）。
app.use('/token', async (c, next) => {
  const assertion = new URLSearchParams(await c.req.raw.clone().text()).get('assertion');
  const wag = assertion === null ? undefined : peekJwt(assertion);
  if (wag !== undefined) authorizationServer.note(`WAG を受け取った（署名はまだ確かめていない）: ${summarizeJwt(wag)}`, assertion);
  await next();
  if (c.res.status !== 200) return;
  const { access_token } = await c.res.clone().json();
  const accessToken = peekJwt(access_token);
  if (accessToken !== undefined) {
    authorizationServer.note(`アクセストークンを発行した: ${summarizeJwt(accessToken, ['sub', 'aud', 'scope', 'exp'])}`, access_token);
  }
});
applyOidc(app, {
  // アクセストークンは JWT で発行する（生成物の既定の accessTokenFormat は jwt）。
  config: { issuer: AUTHORIZATION_SERVER },
  signingKeyProvider: { getSigningKeys: async () => [signingKey] },
});

serve({
  fetch: app.fetch,
  port: Number(new URL(AUTHORIZATION_SERVER).port),
  createServer,
  serverOptions: tls,
});
authorizationServer.startup(`待ち受けを始めた: ${AUTHORIZATION_SERVER}`);
