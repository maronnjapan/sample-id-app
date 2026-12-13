/**
 * アプリ③の MCP サーバー X（チケット）。
 *
 * アプリ②のリソースサーバーと同じく、401 と保護リソースメタデータで認可サーバーを案内する。
 * 保護リソースメタデータの authorization_servers には、中央 IdP だけを書く。
 * アプリ②から足したのは、ツールごとの scope の確認である。scope が足りなければ、403 と error="insufficient_scope" を返す。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono } from 'hono';
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from 'jose';
import { z } from 'zod';

/** この MCP サーバーの URL。アクセストークンの aud と比べる。 */
const RESOURCE = 'https://localhost:4303/mcp';
/** アクセストークンを発行する中央 IdP の issuer identifier。 */
const CENTRAL_IDP = 'https://localhost:4302';
const RESOURCE_METADATA = `${new URL(RESOURCE).origin}/.well-known/oauth-protected-resource${new URL(RESOURCE).pathname}`;
/** ツールごとに要る scope。whoami は scope を求めない。 */
const TOOL_SCOPES: Record<string, string | undefined> = {
  whoami: undefined,
  list_tickets: 'tickets:read',
  add_comment: 'comments:write',
  close_ticket: 'tickets:write',
};

/** ツールに要る scope を引く。表に書いたツールだけを見る（`constructor` のような名前で、表にない値を引かない）。 */
function requiredScope(tool: unknown): string | undefined {
  return typeof tool === 'string' && Object.hasOwn(TOOL_SCOPES, tool) ? TOOL_SCOPES[tool] : undefined;
}

const centralIdpKeys = createRemoteJWKSet(new URL(`${CENTRAL_IDP}/.well-known/jwks.json`));
const tickets = [{ id: 'DB-1', title: 'Migrate the orders table', status: 'open', comments: [] as { by: string; text: string }[] }];

async function verifyAccessToken(
  authorization: string | undefined,
): Promise<{ payload: JWTPayload } | { error?: { description: string } }> {
  const token = authorization?.match(/^Bearer (.+)$/i)?.[1];
  if (token === undefined) return {};
  try {
    // aud がこの MCP サーバーであることを確かめる。ほかの MCP サーバー向けのアクセストークンは、ここで落ちる。
    const { payload } = await jwtVerify(token, centralIdpKeys, { issuer: CENTRAL_IDP, audience: RESOURCE, typ: 'at+jwt' });
    return { payload };
  } catch (error) {
    const description = error instanceof errors.JWTExpired ? 'the access token has expired' : 'the access token is invalid';
    return { error: { description } };
  }
}

/** WWW-Authenticate の Bearer チャレンジを組み立てる。 */
function challenge(params: Record<string, string>): string {
  return `Bearer ${Object.entries({ ...params, resource_metadata: RESOURCE_METADATA })
    .map(([key, value]) => `${key}="${value}"`)
    .join(', ')}`;
}

const app = new Hono();

app.get(new URL(RESOURCE_METADATA).pathname, (c) =>
  c.json({
    resource: RESOURCE,
    authorization_servers: [CENTRAL_IDP],
    scopes_supported: ['tickets:read', 'comments:write', 'tickets:write'],
    bearer_methods_supported: ['header'],
  }),
);

app.post(new URL(RESOURCE).pathname, async (c) => {
  const verified = await verifyAccessToken(c.req.header('authorization'));
  if (!('payload' in verified)) {
    // トークンがないときは error を付けず、無効か期限切れのときは error="invalid_token" を付ける（RFC 6750 §3.1）。
    const params: Record<string, string> =
      verified.error === undefined ? {} : { error: 'invalid_token', error_description: verified.error.description };
    return c.json({ error: params.error ?? 'unauthorized' }, 401, { 'WWW-Authenticate': challenge(params) });
  }
  const { payload } = verified;
  const granted = String(payload.scope ?? '').split(' ');

  // ツールを呼ぶリクエストなら、そのツールに要る scope がアクセストークンにあるかを確かめる。
  // JSON-RPC の batch（配列）で送られても、中のツールの呼び出しをすべて確かめる。
  const body = await c.req.raw.clone().json().catch(() => undefined);
  for (const message of Array.isArray(body) ? body : [body]) {
    if (message?.method !== 'tools/call') continue;
    const required = requiredScope(message.params?.name);
    if (required !== undefined && !granted.includes(required)) {
      return c.json({ error: 'insufficient_scope' }, 403, {
        'WWW-Authenticate': challenge({
          error: 'insufficient_scope',
          scope: required,
          error_description: `the tool ${message.params.name} needs ${required}`,
        }),
      });
    }
  }
  // 念のため、ツールの中でも scope を確かめる。上の確認をすり抜けるリクエストがあっても、ツールは動かない。
  const ensureScope = (tool: string): void => {
    const required = requiredScope(tool);
    if (required !== undefined && !granted.includes(required)) throw new Error(`insufficient_scope: the tool ${tool} needs ${required}`);
  };

  const agent = String(payload.sub);
  const server = new McpServer({ name: 'tickets', version: '1.0.0' });
  server.registerTool('whoami', { description: 'Show who is calling' }, async () => ({
    content: [{ type: 'text', text: JSON.stringify({ sub: payload.sub, aud: payload.aud, scope: payload.scope }) }],
  }));
  server.registerTool('list_tickets', { description: 'List the tickets' }, async () => {
    ensureScope('list_tickets');
    return { content: [{ type: 'text', text: JSON.stringify(tickets) }] };
  });
  server.registerTool(
    'add_comment',
    { description: 'Comment on a ticket', inputSchema: { ticket: z.string(), text: z.string() } },
    async ({ ticket, text }) => {
      ensureScope('add_comment');
      tickets.find(({ id }) => id === ticket)?.comments.push({ by: agent, text });
      return { content: [{ type: 'text', text: JSON.stringify({ commented: ticket, by: agent }) }] };
    },
  );
  server.registerTool('close_ticket', { description: 'Close a ticket', inputSchema: { ticket: z.string() } }, async ({ ticket }) => {
    ensureScope('close_ticket');
    const found = tickets.find(({ id }) => id === ticket);
    if (found !== undefined) found.status = 'closed';
    return { content: [{ type: 'text', text: JSON.stringify({ closed: ticket }) }] };
  });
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
console.log(`MCP server X: ${RESOURCE} (metadata: ${RESOURCE_METADATA})`);
