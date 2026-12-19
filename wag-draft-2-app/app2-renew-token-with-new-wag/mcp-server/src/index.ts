/**
 * アプリ②のリソースサーバー（MCP サーバー）。
 *
 * アプリ①のリソースサーバーに、次の二つを足した。
 * - 保護リソースメタデータ（RFC 9728）。authorization_servers で、アクセストークンを発行する認可サーバーを案内する。
 * - 401 の WWW-Authenticate に、保護リソースメタデータの URL（resource_metadata）を入れる（RFC 9728 §5.1）。
 *   トークンがないときは error を付けず、無効か期限切れのときは error="invalid_token" を付ける（RFC 6750 §3.1）。
 * 受けたリクエストと応答、検証の結果は、動きの記録に残す（src/trace.ts）。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { explainJwtError } from '@wag-sample/trace';
import { Hono } from 'hono';
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from 'jose';
import { mcpServer, tracer } from './trace.js';

/** この MCP サーバーの URL。アクセストークンの aud と比べ、保護リソースメタデータの resource にも書く。 */
const RESOURCE = 'https://localhost:4203/mcp';
/** アクセストークンを発行する認可サーバーの issuer identifier。 */
const AUTHORIZATION_SERVER = 'https://localhost:4202';
/** 保護リソースメタデータの URL。リソースの URL のパスの前に、/.well-known/oauth-protected-resource を入れる（RFC 9728 §3.1）。 */
const RESOURCE_METADATA = `${new URL(RESOURCE).origin}/.well-known/oauth-protected-resource${new URL(RESOURCE).pathname}`;

const authorizationServerKeys = createRemoteJWKSet(new URL(`${AUTHORIZATION_SERVER}/.well-known/jwks.json`));
const tickets = [{ id: 'DB-1', title: 'Migrate the orders table' }];

/** アクセストークンを検証する。署名、iss、aud、期限（と typ）を確かめる。 */
async function verifyAccessToken(
  authorization: string | undefined,
): Promise<{ payload: JWTPayload } | { error?: { description: string } }> {
  const token = authorization?.match(/^Bearer (.+)$/i)?.[1];
  // トークンを送っていないリクエスト。error は付けない（RFC 6750 §3.1）。
  if (token === undefined) {
    mcpServer.note('Authorization ヘッダーに、アクセストークンがない。error を付けない 401 で、保護リソースメタデータを案内する');
    return {};
  }
  try {
    const { payload } = await jwtVerify(token, authorizationServerKeys, {
      issuer: AUTHORIZATION_SERVER,
      audience: RESOURCE,
      typ: 'at+jwt',
    });
    mcpServer.note(`アクセストークンを確かめた（署名、iss、aud、期限、typ）: sub ${payload.sub}、scope ${payload.scope}`);
    return { payload };
  } catch (error) {
    mcpServer.note(`アクセストークンを受け付けない: ${explainJwtError(error)}。error="invalid_token" の 401 を返す`);
    const description = error instanceof errors.JWTExpired ? 'the access token has expired' : 'the access token is invalid';
    return { error: { description } };
  }
}

const app = new Hono();
// 受けたリクエストと応答を記録する（動きを見るためだけ）。
app.use(tracer.middleware(mcpServer.party));

// 保護リソースメタデータ（RFC 9728 §2、§3）。Agent は、ここから認可サーバーを知る。
app.get(new URL(RESOURCE_METADATA).pathname, (c) =>
  c.json({
    resource: RESOURCE,
    authorization_servers: [AUTHORIZATION_SERVER],
    scopes_supported: ['tickets:read'],
    bearer_methods_supported: ['header'],
  }),
);

app.post(new URL(RESOURCE).pathname, async (c) => {
  const verified = await verifyAccessToken(c.req.header('authorization'));
  if (!('payload' in verified)) {
    const challenge = [
      ...(verified.error === undefined
        ? []
        : [`error="invalid_token"`, `error_description="${verified.error.description}"`]),
      `resource_metadata="${RESOURCE_METADATA}"`,
    ];
    return c.json({ error: verified.error === undefined ? 'unauthorized' : 'invalid_token' }, 401, {
      'WWW-Authenticate': `Bearer ${challenge.join(', ')}`,
    });
  }
  const { payload } = verified;

  const server = new McpServer({ name: 'tickets', version: '1.0.0' });
  server.registerTool('whoami', { description: 'Show who is calling' }, async () => ({
    content: [{ type: 'text', text: JSON.stringify({ sub: payload.sub, scope: payload.scope, exp: payload.exp }) }],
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
mcpServer.startup(`保護リソースメタデータを ${RESOURCE_METADATA} で公開する。authorization_servers は ${AUTHORIZATION_SERVER}`);
mcpServer.startup(`待ち受けを始めた: ${RESOURCE}`);
