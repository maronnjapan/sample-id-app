/**
 * Platform と、その Workload Identity Provider（draft-02 §2）。
 *
 * - Platform: Agent を作り、Agent Identifier を割り当てる（§3 の 2、§4）。
 * - Workload Identity Provider: Agent ごとに Workload Authorization Grant（WAG）を発行する（§5、§5.1）。
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

/** この Platform の URL。Workload Identity Provider の issuer identifier でもあり、https でなければならない（§5.1）。 */
const PLATFORM = 'https://localhost:4001';
/** WAG の宛先にしてよい Authorization Server の issuer identifier。 */
const AUTHORIZATION_SERVER = 'https://localhost:4002';

/** WAG を指すトークンタイプ（§5、§11.2）。Token Exchange の requested_token_type と issued_token_type に使う。 */
const WAG_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:wag';
/** WAG の有効期間（秒）。短くする（§5 の SHOULD）。 */
const WAG_LIFETIME = 300;

// Workload Identity Provider の署名鍵。公開鍵は URL で公開し、認可サーバーの管理者の作業なしで入れ替えられるようにする（§6.1 の SHOULD）。
const { publicKey, privateKey } = await generateKeyPair('ES256');
const kid = `key-${randomUUID()}`;
const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' }] };

interface Agent {
  id: string;
  nickname: string;
  roles: string[];
}
/** Platform が動かしている Agent。キーは、Agent が Workload Identity Provider に自分を示す資格情報（Platform の内側だけの値）。 */
const agents = new Map<string, Agent>();

const app = new Hono();

app.get('/jwks.json', (c) => c.json(jwks));

// Platform が Agent を作る。認可サーバーにもリソースサーバーにも、何も送らない（§3 の 2）。
app.post('/agents', async (c) => {
  const { nickname, roles } = await c.req.json<{ nickname: string; roles: string[] }>();
  const agent: Agent = {
    // Agent Identifier は不透明で変わらず、この Workload Identity Provider の中で一意で、別の Agent に使い回さない（§4 の MUST）。
    // Platform だけが乱数の UUID で採番し、Agent を消しても同じ値は二度と出さない。
    id: `agent/${randomUUID()}`,
    // nickname は表示のためだけの名前で、64 文字までにする（§5.1 の SHOULD）。
    nickname: nickname.slice(0, 64),
    roles,
  };
  const credential = randomUUID();
  agents.set(credential, agent);
  return c.json({ ...agent, credential }, 201);
});

// Workload Identity Provider が、Token Exchange（RFC 8693）で WAG を発行する（§5）。
app.post('/token', async (c) => {
  const body = await c.req.parseBody();
  const agent = agents.get(String(body.subject_token));
  if (
    body.grant_type !== 'urn:ietf:params:oauth:grant-type:token-exchange' ||
    body.requested_token_type !== WAG_TOKEN_TYPE ||
    agent === undefined
  ) {
    return c.json({ error: 'invalid_request' }, 400);
  }
  // aud は、認可サーバーの issuer identifier を一つだけ入れる（§5.1）。知っている認可サーバーにだけ発行する。
  if (body.audience !== AUTHORIZATION_SERVER) return c.json({ error: 'invalid_target' }, 400);

  const wag = await new SignJWT({
    // Agent についてのクレーム。nickname は表示用、roles はこの Platform が決めた意味のクレーム（§5.1、§6.2）。
    nickname: agent.nickname,
    roles: agent.roles,
    // このリクエストに主張するスコープ（§5.1）。
    ...(typeof body.scope === 'string' ? { scope: body.scope } : {}),
  })
    // typ は oauth-wag+jwt（§5.1 の MUST）。この Workload Identity Provider は、ほかの種類の JWT を発行しない。
    .setProtectedHeader({ typ: 'oauth-wag+jwt', alg: 'ES256', kid })
    .setIssuer(PLATFORM)
    .setSubject(agent.id)
    .setAudience(AUTHORIZATION_SERVER)
    .setIssuedAt()
    .setExpirationTime(`${WAG_LIFETIME}s`)
    .setJti(randomUUID())
    .sign(privateKey);

  return c.json({ access_token: wag, issued_token_type: WAG_TOKEN_TYPE, token_type: 'N_A', expires_in: WAG_LIFETIME });
});

serve({
  fetch: app.fetch,
  port: Number(new URL(PLATFORM).port),
  createServer,
  serverOptions: { key: readFileSync('../certs/localhost-key.pem'), cert: readFileSync('../certs/localhost.pem') },
});
