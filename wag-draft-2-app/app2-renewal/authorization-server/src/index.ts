/**
 * アプリ②の認可サーバー。
 *
 * アプリ①の認可サーバーと同じ生成物で、変えたのは値だけである。
 * - メタデータ（/.well-known/openid-configuration）は、生成物がそのまま公開する。
 *   authorization_grant_profiles_supported に urn:ietf:params:oauth:grant-profile:wag を、
 *   grant_types_supported に urn:ietf:params:oauth:grant-type:jwt-bearer を載せる（draft-02 §8）。
 * - アクセストークンが切れたあとの動きを短い時間で見られるよう、アクセストークンの有効期間を 5 秒にした。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { exportJWK, generateKeyPair } from 'jose';
import { applyOidc } from './oidc-provider/apply.js';
import { wagDraft02Config } from './oidc-provider/features/wag-draft-02/config.js';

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

const { publicKey, privateKey } = await generateKeyPair('RS256');
const keyId = 'authorization-server-key';
const signingKey = { privateKey, publicJwk: { ...(await exportJWK(publicKey)), kid: keyId, alg: 'RS256', use: 'sig' }, keyId };

const app = new Hono();
applyOidc(app, {
  config: { issuer: AUTHORIZATION_SERVER, accessTokenExpiresIn: ACCESS_TOKEN_EXPIRES_IN },
  signingKeyProvider: { getSigningKeys: async () => [signingKey] },
});

serve({
  fetch: app.fetch,
  port: Number(new URL(AUTHORIZATION_SERVER).port),
  createServer,
  serverOptions: { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') },
});
console.log(`authorization server: ${AUTHORIZATION_SERVER}`);
