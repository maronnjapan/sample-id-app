/**
 * Resource Server（draft-02 §2）。チケットを扱う、最小限の MCP サーバーである。
 *
 * Authorization Server が発行したアクセストークンだけを受け付ける。WAG そのものは受け取らない。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono } from 'hono';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';

/** この Resource Server（MCP サーバー）の URL。アクセストークンの aud と比べる。 */
const RESOURCE = 'https://localhost:4003/mcp';
/** アクセストークンを発行する Authorization Server の issuer identifier。 */
const AUTHORIZATION_SERVER = 'https://localhost:4002';

const authorizationServerKeys = createRemoteJWKSet(new URL(`${AUTHORIZATION_SERVER}/.well-known/jwks.json`));
const tickets = [{ id: 'DB-1', title: 'Migrate the orders table', comments: [] as { by: string; text: string }[] }];

const app = new Hono();

app.post(new URL(RESOURCE).pathname, async (c) => {
  // アクセストークンを検証する。Authorization Server の署名で、aud がこのリソースであること（§5、RFC 8707）。
  const token = c.req.header('authorization')?.match(/^Bearer (.+)$/i)?.[1] ?? '';
  const verified = await jwtVerify(token, authorizationServerKeys, {
    issuer: AUTHORIZATION_SERVER,
    audience: RESOURCE,
    typ: 'at+jwt',
  }).catch(() => undefined);
  if (verified === undefined) {
    return c.json({ error: 'invalid_token' }, 401, { 'WWW-Authenticate': 'Bearer error="invalid_token"' });
  }
  // sub は「登録の id:Agent Identifier」で、どの Agent の操作かを一つずつ追える（§1、§4）。
  const agent = String(verified.payload.sub);
  const scopes = String(verified.payload.scope ?? '').split(' ');
  const requireScope = (scope: string) => {
    if (!scopes.includes(scope)) throw new Error(`insufficient_scope: ${scope}`);
  };

  const server = new McpServer({ name: 'ticket-tracker', version: '1.0.0' });
  server.registerTool('list_tickets', { description: 'List the tickets' }, async () => {
    requireScope('tickets:read');
    return { content: [{ type: 'text', text: JSON.stringify(tickets) }] };
  });
  server.registerTool(
    'add_comment',
    { description: 'Comment on a ticket', inputSchema: { ticket: z.string(), text: z.string() } },
    async ({ ticket, text }) => {
      requireScope('comments:write');
      tickets.find(({ id }) => id === ticket)?.comments.push({ by: agent, text });
      return { content: [{ type: 'text', text: 'commented' }] };
    },
  );
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(c.req.raw);
});

serve({
  fetch: app.fetch,
  port: Number(new URL(RESOURCE).port),
  createServer,
  serverOptions: { key: readFileSync('../certs/localhost-key.pem'), cert: readFileSync('../certs/localhost.pem') },
});
