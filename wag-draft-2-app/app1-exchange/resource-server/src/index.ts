/**
 * アプリ①のリソースサーバー（MCP サーバー）。
 *
 * 認可サーバーが発行したアクセストークンだけを受け付ける。WAG も WIP も知らない。
 * アクセストークンは、認可サーバーの JWK Set で署名を検証し、issuer、aud、期限を確かめる。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono } from 'hono';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';

/** この MCP サーバーの URL。アクセストークンの aud と比べる。 */
const RESOURCE = 'https://localhost:4103/mcp';
/** アクセストークンを発行する認可サーバーの issuer identifier。 */
const AUTHORIZATION_SERVER = 'https://localhost:4102';

/** 認可サーバーの公開鍵。最初に検証するときに取り、しばらくキャッシュする。 */
const authorizationServerKeys = createRemoteJWKSet(new URL(`${AUTHORIZATION_SERVER}/.well-known/jwks.json`));
const tickets = [{ id: 'DB-1', title: 'Migrate the orders table' }];

/** アクセストークンを検証する。署名、iss、aud、期限（と typ）のどれかに落ちれば undefined を返す。 */
async function verifyAccessToken(authorization: string | undefined): Promise<JWTPayload | undefined> {
  const token = authorization?.match(/^Bearer (.+)$/i)?.[1];
  if (token === undefined) return undefined;
  const verified = await jwtVerify(token, authorizationServerKeys, {
    issuer: AUTHORIZATION_SERVER,
    audience: RESOURCE,
    typ: 'at+jwt',
  }).catch(() => undefined);
  return verified?.payload;
}

const app = new Hono();

app.post(new URL(RESOURCE).pathname, async (c) => {
  const payload = await verifyAccessToken(c.req.header('authorization'));
  if (payload === undefined) {
    return c.json({ error: 'invalid_token' }, 401, { 'WWW-Authenticate': 'Bearer error="invalid_token"' });
  }

  // リクエストごとに MCP サーバーを作る（セッションを持たない）。
  const server = new McpServer({ name: 'tickets', version: '1.0.0' });
  // アクセストークンの sub は「登録の id:Agent Identifier」で、どの Agent の呼び出しかが分かる（draft-02 §4）。
  server.registerTool('whoami', { description: 'Show who is calling' }, async () => ({
    content: [{ type: 'text', text: JSON.stringify({ sub: payload.sub, scope: payload.scope }) }],
  }));
  server.registerTool('list_tickets', { description: 'List the tickets' }, async () => ({
    content: [{ type: 'text', text: JSON.stringify(tickets) }],
  }));
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(c.req.raw);
});

serve({
  fetch: app.fetch,
  port: Number(new URL(RESOURCE).port),
  createServer,
  serverOptions: { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') },
});
console.log(`resource server: ${RESOURCE}`);
