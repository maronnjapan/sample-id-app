/**
 * アプリ①のリソースサーバー（MCP サーバー）。
 *
 * 認可サーバーが発行したアクセストークンだけを受け付ける。WAG も WIP も知らない。
 * アクセストークンは、認可サーバーの JWK Set で署名を検証し、issuer、aud、期限を確かめる。
 * 受けたリクエストと応答、検証の結果は、動きの記録に残す（src/trace.ts）。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { explainJwtError } from '@wag-sample/trace';
import { Hono } from 'hono';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { mcpServer, tracer } from './trace.js';

/** この MCP サーバーの URL。アクセストークンの aud と比べる。 */
const RESOURCE = 'https://localhost:4103/mcp';
/** アクセストークンを発行する認可サーバーの issuer identifier。 */
const AUTHORIZATION_SERVER = 'https://localhost:4102';

/** 認可サーバーの公開鍵。最初に検証するときに取り、しばらくキャッシュする。 */
const authorizationServerKeys = createRemoteJWKSet(new URL(`${AUTHORIZATION_SERVER}/.well-known/jwks.json`));
const tickets = [{ id: 'DB-1', title: 'Migrate the orders table' }];

/**
 * アクセストークンを検証する。署名、iss、aud、期限（と typ）を確かめる。
 * トークンがなければ 'missing' を、どれかに落ちれば 'invalid' を返す。
 */
async function verifyAccessToken(authorization: string | undefined): Promise<JWTPayload | 'missing' | 'invalid'> {
  const token = authorization?.match(/^Bearer (.+)$/i)?.[1];
  if (token === undefined) {
    mcpServer.note('Authorization ヘッダーに、アクセストークンがない');
    return 'missing';
  }
  try {
    const { payload } = await jwtVerify(token, authorizationServerKeys, {
      issuer: AUTHORIZATION_SERVER,
      audience: RESOURCE,
      typ: 'at+jwt',
    });
    mcpServer.note(`アクセストークンを確かめた（署名、iss、aud、期限、typ）: sub ${payload.sub}、scope ${payload.scope}`);
    return payload;
  } catch (error) {
    mcpServer.note(`アクセストークンを受け付けない: ${explainJwtError(error)}`);
    return 'invalid';
  }
}

const app = new Hono();
// 受けたリクエストと応答を記録する（動きを見るためだけ）。
app.use(tracer.middleware(mcpServer.party));

app.post(new URL(RESOURCE).pathname, async (c) => {
  const payload = await verifyAccessToken(c.req.header('authorization'));
  // トークンがないときは error を付けず、無効か期限切れのときは error="invalid_token" を付ける（RFC 6750 §3.1）。
  // Bearer のあとには auth-param が一つ以上要る（RFC 6750 §3 の MUST）ので、どちらにも realm を付ける。
  if (payload === 'missing') return c.json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': `Bearer realm="${RESOURCE}"` });
  if (payload === 'invalid') {
    return c.json({ error: 'invalid_token' }, 401, { 'WWW-Authenticate': `Bearer realm="${RESOURCE}", error="invalid_token"` });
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

// このサーバーはセッションも SSE のストリームも持たないので、POST 以外は 405 を返す（MCP の Streamable HTTP）。
app.on(['GET', 'DELETE'], new URL(RESOURCE).pathname, (c) => c.body(null, 405, { Allow: 'POST' }));

serve({
  fetch: app.fetch,
  port: Number(new URL(RESOURCE).port),
  createServer,
  serverOptions: { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') },
});
mcpServer.startup(`ツール whoami、list_tickets を出す。アクセストークンは、認可サーバー ${AUTHORIZATION_SERVER} の JWK Set で確かめる`);
mcpServer.startup(`待ち受けを始めた: ${RESOURCE}`);
