/**
 * アプリ②の認可サーバー。
 *
 * アプリ①の認可サーバーと同じ生成物で、変えたのは値だけである。
 * - メタデータは、生成物が /.well-known/oauth-authorization-server（RFC 8414）と /.well-known/openid-configuration の両方で、同じ文書をそのまま公開する。
 *   authorization_grant_profiles_supported に urn:ietf:params:oauth:grant-profile:wag を、
 *   grant_types_supported に urn:ietf:params:oauth:grant-type:jwt-bearer を載せる（draft-02 §8）。
 * - アクセストークンが切れたあとの動きを短い時間で見られるよう、アクセストークンの有効期間を 5 秒にした。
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

/** この認可サーバーの issuer identifier。 */
const AUTHORIZATION_SERVER = 'https://localhost:4202';
/** 信頼する WIP の issuer identifier。 */
const WIP_ISSUER = 'https://localhost:4201';
/** アクセストークンを発行してよいリソースサーバー（MCP サーバー）。 */
const RESOURCE = 'https://localhost:4203/mcp';
/** アクセストークンの有効期間（秒）。発行するのは、これと WAG を受け付けられる残りの時間の短いほう（draft-02 §5）。 */
const ACCESS_TOKEN_EXPIRES_IN = 5;

wagDraft02Config.registrations.push({
  id: 'acme-platform',
  issuer: WIP_ISSUER,
  jwksUri: `${WIP_ISSUER}/jwks.json`,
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
const { privateKey, publicJwk, kid, origin } = await loadSigningKey({ alg: 'RS256', file: '../../certs/app2-as-key.pem' });
const signingKey = { privateKey, publicJwk, keyId: kid };
authorizationServer.startup(`アクセストークンの署名鍵（RS256）を${origin}。kid は ${kid}`);
authorizationServer.startup(`アクセストークンの有効期間は ${ACCESS_TOKEN_EXPIRES_IN} 秒（WAG を受け付けられる残りの時間のほうが短ければ、そちら）`);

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
  config: { issuer: AUTHORIZATION_SERVER, accessTokenExpiresIn: ACCESS_TOKEN_EXPIRES_IN },
  signingKeyProvider: { getSigningKeys: async () => [signingKey] },
});

serve({
  fetch: app.fetch,
  port: Number(new URL(AUTHORIZATION_SERVER).port),
  createServer,
  serverOptions: tls,
});
authorizationServer.startup(`待ち受けを始めた: ${AUTHORIZATION_SERVER}`);
