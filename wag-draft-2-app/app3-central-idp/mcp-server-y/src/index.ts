/**
 * アプリ③の MCP サーバー Y（ログ）。
 *
 * MCP サーバー X と同じ形で、URL、scope、ツールだけが違う。
 * 保護リソースメタデータの authorization_servers には、X と同じく中央 IdP だけを書く。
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
const RESOURCE = 'https://localhost:4304/mcp';
/** アクセストークンを発行する中央 IdP の issuer identifier。 */
const CENTRAL_IDP = 'https://localhost:4302';
const RESOURCE_METADATA = `${new URL(RESOURCE).origin}/.well-known/oauth-protected-resource${new URL(RESOURCE).pathname}`;
/** ツールごとに要る scope。whoami は scope を求めない。 */
const TOOL_SCOPES: Record<string, string | undefined> = {
  whoami: undefined,
  search_logs: 'logs:read',
  delete_logs: 'logs:write',
};

const centralIdpKeys = createRemoteJWKSet(new URL(`${CENTRAL_IDP}/.well-known/jwks.json`));
let logs = [
  { at: '2026-12-01T09:00:00Z', service: 'orders-db', message: 'slow query on orders (2.4 s)' },
  { at: '2026-12-01T09:05:00Z', service: 'orders-db', message: 'connection pool exhausted' },
];

async function verifyAccessToken(
  authorization: string | undefined,
): Promise<{ payload: JWTPayload } | { error?: { description: string } }> {
  const token = authorization?.match(/^Bearer (.+)$/i)?.[1];
  if (token === undefined) return {};
  try {
    // aud がこの MCP サーバーであることを確かめる。X 向けのアクセストークンは、ここで落ちる。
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
    scopes_supported: ['logs:read', 'logs:write'],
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

  const message = await c.req.raw.clone().json().catch(() => undefined);
  if (message?.method === 'tools/call') {
    const required = TOOL_SCOPES[message.params?.name];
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

  const server = new McpServer({ name: 'logs', version: '1.0.0' });
  server.registerTool('whoami', { description: 'Show who is calling' }, async () => ({
    content: [{ type: 'text', text: JSON.stringify({ sub: payload.sub, aud: payload.aud, scope: payload.scope }) }],
  }));
  server.registerTool('search_logs', { description: 'Search the logs', inputSchema: { service: z.string() } }, async ({ service }) => ({
    content: [{ type: 'text', text: JSON.stringify(logs.filter((log) => log.service === service)) }],
  }));
  server.registerTool('delete_logs', { description: 'Delete the logs of a service', inputSchema: { service: z.string() } }, async ({ service }) => {
    logs = logs.filter((log) => log.service !== service);
    return { content: [{ type: 'text', text: JSON.stringify({ deleted: service }) }] };
  });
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
console.log(`MCP server Y: ${RESOURCE} (metadata: ${RESOURCE_METADATA})`);
