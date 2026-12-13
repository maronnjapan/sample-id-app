/**
 * アプリ③の中央 IdP（認可サーバー）。
 *
 * MCP サーバーごとに認可サーバーを持たず、この中央 IdP が、どの MCP サーバーのアクセストークンも発行する。
 * アプリ②の認可サーバーと同じ生成物に、次のものを足した。
 * - WIP の登録ごとの変換表（ロールの値 → MCP サーバーと scope）。生成物の permissions の代わりに使う（src/policy.ts）
 * - (iss, sub) の個別設定を入れる管理者の API（PUT /admin/agent-permissions）
 * - 判定の記録（src/decision-log.ts）と、それを読む管理者の API（GET /admin/decisions）
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { listDecisions } from './decision-log.js';
import { applyOidc } from './oidc-provider/apply.js';
import { wagDraft02Config } from './oidc-provider/features/wag-draft-02/config.js';
import { setAgentPermissions, type AgentPermissions } from './policy.js';
import { loadSigningKey } from './signing-key.js';

/** この中央 IdP の issuer identifier。 */
const CENTRAL_IDP = 'https://localhost:4302';
/** 信頼する WIP。プラットフォーム Acme と、確かめるための 2 つ目のプラットフォーム Globex。 */
const ACME_WIP = 'https://localhost:4301';
const GLOBEX_WIP = 'https://localhost:4305';
/** MCP サーバー X（チケット）と Y（ログ）。 */
const MCP_X = 'https://localhost:4303/mcp';
const MCP_Y = 'https://localhost:4304/mcp';
/** 管理者の API に付けるトークン。手元で動かすためだけの固定の値である（本番向けの鍵の管理は扱わない）。 */
const ADMIN_TOKEN = 'local-admin-token';

// WIP を登録し、WIP ごとに変換表を持たせる。
// ロールの値は、それを出した WIP の中でだけ意味を持つので、同じ名前のロールでも、WIP ごとに別に書く（draft-02 §6.2 の MUST NOT）。
wagDraft02Config.registrations.push(
  {
    id: 'acme-platform',
    issuer: ACME_WIP,
    jwksUri: `${ACME_WIP}/jwks.json`,
    roleTable: {
      // §6.2.1 の例と同じく、チケット（X）ではチームより少ない権限（読むこととコメント）、ログ（Y）ではチームと同じ権限にする。
      'databases-team': { [MCP_X]: ['tickets:read', 'comments:write'], [MCP_Y]: ['logs:read', 'logs:write'] },
      'frontend-team': { [MCP_X]: ['tickets:read'] },
    },
  },
  {
    id: 'globex-platform',
    issuer: GLOBEX_WIP,
    jwksUri: `${GLOBEX_WIP}/jwks.json`,
    // Globex の表に databases-team はない。Globex が同じ名前のロールを出しても、Acme の databases-team と同じ意味とはみなさない。
    roleTable: {
      auditors: { [MCP_Y]: ['logs:read'] },
    },
  },
);

// HTTPS の証明書（npm run certs が作る）。署名鍵より先に読み、証明書がなければここで止まる。
const tls = { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') };

// アクセストークンに署名する鍵。ファイルに置き、次に起動したときも同じ鍵を使う（src/signing-key.ts）。
// 起動したままのリソースサーバーが、キャッシュした鍵で検証できる。本番向けの鍵の管理は扱わない。
const { privateKey, publicJwk, kid } = await loadSigningKey({ alg: 'RS256', file: '../../certs/app3-central-idp-key.pem' });
const signingKey = { privateKey, publicJwk, keyId: kid };

const app = new Hono();

// 管理者の API。
app.use('/admin/*', async (c, next) => {
  if (c.req.header('authorization') !== `Bearer ${ADMIN_TOKEN}`) return c.json({ error: 'unauthorized' }, 401);
  await next();
});
// (iss, sub) の個別設定を入れる。変換表より先に効く。
app.put('/admin/agent-permissions', async (c) => {
  const { iss, sub, permissions } = await c.req.json<{ iss: string; sub: string; permissions: AgentPermissions }>();
  const registration = wagDraft02Config.registrations.find((candidate) => candidate.issuer === iss);
  if (registration === undefined || typeof sub !== 'string') return c.json({ error: 'unknown issuer or sub' }, 400);
  // 個別設定は、MCP サーバー（リソース）ごとに、scope の文字列の配列を書く。
  if (!isAgentPermissions(permissions)) return c.json({ error: 'permissions must map each resource to an array of scopes' }, 400);
  setAgentPermissions(registration, sub, permissions);
  return c.json({ agent: `${registration.id}:${sub}`, permissions });
});
// 判定の記録を読む。
app.get('/admin/decisions', (c) => c.json(listDecisions()));

applyOidc(app, {
  config: { issuer: CENTRAL_IDP },
  signingKeyProvider: { getSigningKeys: async () => [signingKey] },
});

function isAgentPermissions(value: unknown): value is AgentPermissions {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((scopes) => Array.isArray(scopes) && scopes.every((scope) => typeof scope === 'string'))
  );
}

serve({
  fetch: app.fetch,
  port: Number(new URL(CENTRAL_IDP).port),
  createServer,
  serverOptions: tls,
});
console.log(`central IdP: ${CENTRAL_IDP}`);
