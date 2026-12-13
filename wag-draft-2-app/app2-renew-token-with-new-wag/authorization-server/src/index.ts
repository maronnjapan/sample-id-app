/**
 * アプリ②の認可サーバー。
 *
 * アプリ①の認可サーバーと同じ生成物で、変えたのは値だけである。
 * - メタデータは、生成物が /.well-known/oauth-authorization-server（RFC 8414）と /.well-known/openid-configuration の両方で、同じ文書をそのまま公開する。
 *   authorization_grant_profiles_supported に urn:ietf:params:oauth:grant-profile:wag を、
 *   grant_types_supported に urn:ietf:params:oauth:grant-type:jwt-bearer を載せる（draft-02 §8）。
 * - アクセストークンが切れたあとの動きを短い時間で見られるよう、アクセストークンの有効期間を 5 秒にした。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { applyOidc } from './oidc-provider/apply.js';
import { wagDraft02Config } from './oidc-provider/features/wag-draft-02/config.js';
import { loadSigningKey } from './signing-key.js';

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
  permissions: () => ({ scopes: ['tickets:read'], resources: [RESOURCE] }),
});

// HTTPS の証明書（npm run certs が作る）。署名鍵より先に読み、証明書がなければここで止まる。
const tls = { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') };

// アクセストークンに署名する鍵。ファイルに置き、次に起動したときも同じ鍵を使う（src/signing-key.ts）。
// 起動したままのリソースサーバーが、キャッシュした鍵で検証できる。本番向けの鍵の管理は扱わない。
const { privateKey, publicJwk, kid } = await loadSigningKey({ alg: 'RS256', file: '../../certs/app2-as-key.pem' });
const signingKey = { privateKey, publicJwk, keyId: kid };

const app = new Hono();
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
console.log(`authorization server: ${AUTHORIZATION_SERVER}`);
