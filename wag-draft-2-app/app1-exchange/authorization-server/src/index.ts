/**
 * アプリ①の認可サーバー。
 *
 * `oidc-provider/` は `npm run generate`（`maronn-oidc generate hono --enable wag-draft-02 ...`）の生成物で、
 * WAG の検証とアクセストークンの発行はその中にある。
 * このファイルは、WIP の事前登録（流れの 3）をして、生成物を起動する。
 * 生成物に手を入れたのは、jti の再提示を拒否する 1 か所だけである（src/replay.ts）。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { exportJWK, generateKeyPair } from 'jose';
import { applyOidc } from './oidc-provider/apply.js';
import { wagDraft02Config } from './oidc-provider/features/wag-draft-02/config.js';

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
  permissions: () => ({ scopes: ['tickets:read'], resources: [RESOURCE] }),
});

// アクセストークンに署名する鍵。鍵はメモリーにだけあり、起動のたびに作り直す（本番向けの鍵の管理は扱わない）。
const { publicKey, privateKey } = await generateKeyPair('RS256');
const keyId = 'authorization-server-key';
const signingKey = { privateKey, publicJwk: { ...(await exportJWK(publicKey)), kid: keyId, alg: 'RS256', use: 'sig' }, keyId };

const app = new Hono();
applyOidc(app, {
  // アクセストークンは JWT で発行する（生成物の既定の accessTokenFormat は jwt）。
  config: { issuer: AUTHORIZATION_SERVER },
  signingKeyProvider: { getSigningKeys: async () => [signingKey] },
});

serve({
  fetch: app.fetch,
  port: Number(new URL(AUTHORIZATION_SERVER).port),
  createServer,
  serverOptions: { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') },
});
console.log(`authorization server: ${AUTHORIZATION_SERVER}`);
