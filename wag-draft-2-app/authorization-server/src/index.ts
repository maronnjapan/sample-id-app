/**
 * Authorization Server（draft-02 §2）。
 *
 * `oidc-provider/` は `maronn-oidc generate hono --enable wag-draft-02` の生成物で、WAG の検証と発行はその中にある。
 * このファイルは、管理者の作業（Workload Identity Provider の登録）をして、生成物を起動するだけである。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { exportJWK, generateKeyPair } from 'jose';
import { applyOidc } from './oidc-provider/apply.js';
import { wagDraft02Config } from './oidc-provider/features/wag-draft-02/config.js';

/** この Authorization Server の issuer identifier。 */
const AUTHORIZATION_SERVER = 'https://localhost:4002';
/** 信頼する Workload Identity Provider（Platform）の issuer identifier。 */
const PLATFORM = 'https://localhost:4001';
/** アクセストークンを発行してよい Resource Server（MCP サーバー）。 */
const RESOURCE = 'https://localhost:4003/mcp';

// 管理者が、Workload Identity Provider を一度だけ登録する（§3 の 1、§6）。Agent ごとの登録はしない（§5 の MUST NOT）。
wagDraft02Config.registrations.push({
  id: 'acme-platform',
  issuer: PLATFORM,
  // 鍵は、Workload Identity Provider が公開している JWK Set の URL から取る（§6.1）。
  jwksUri: `${PLATFORM}/jwks.json`,
  // この登録の方針（§6.2）。§6.2.1 の例と同じく、roles クレームの databases-team を、チケットの参照とコメントの書き込みに対応づける。
  permissions: (claims) =>
    Array.isArray(claims.roles) && claims.roles.includes('databases-team')
      ? { scopes: ['tickets:read', 'comments:write'], resources: [RESOURCE] }
      : { scopes: [], resources: [] },
});
// 失敗したリクエストに返す、対処の手がかりのリンク（§7 の SHOULD）。
wagDraft02Config.errorUris = {
  administrator: `${AUTHORIZATION_SERVER}/help/wag`,
  platform: `${AUTHORIZATION_SERVER}/help/wag`,
};

// アクセストークンに署名する鍵。
const { publicKey, privateKey } = await generateKeyPair('RS256');
const keyId = 'authorization-server-key';
const signingKey = { privateKey, publicJwk: { ...(await exportJWK(publicKey)), kid: keyId, alg: 'RS256', use: 'sig' }, keyId };

const app = new Hono();
app.get('/help/wag', (c) =>
  c.text(
    'administrator: register the Workload Identity Provider, or map its claims to permissions, in authorization-server/src/index.ts.\n' +
      'platform: send an unexpired assertion of typ oauth-wag+jwt whose aud is the issuer identifier of this server, with a resource parameter.\n',
  ),
);
applyOidc(app, {
  config: { issuer: AUTHORIZATION_SERVER },
  signingKeyProvider: { getSigningKeys: async () => [signingKey] },
});

serve({
  fetch: app.fetch,
  port: Number(new URL(AUTHORIZATION_SERVER).port),
  createServer,
  serverOptions: { key: readFileSync('../certs/localhost-key.pem'), cert: readFileSync('../certs/localhost.pem') },
});
