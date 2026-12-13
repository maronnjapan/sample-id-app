/**
 * アプリ③：認可サーバーを中央 IdP にまとめる。
 *
 * このプロセスが、2 つの Agent Platform（Acme と、確かめるための Globex）である。
 * それぞれが自分の WIP（issuer と鍵）とランチャーを持つ。
 * ランチャーは、Agent ごとに設定したロールを、WAG の roles クレームに入れる。
 * MCP サーバー X と Y は、どちらも保護リソースメタデータで中央 IdP だけを案内する。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { WagMcpClient, type AuthorizationServerCache } from './agent.js';
import { runChecks } from './checks.js';
import { createLauncher } from './launcher.js';
import { printResults, show } from './report.js';
import { createWorkloadIdentityProvider } from './wip.js';

const ACME_WIP = 'https://localhost:4301';
const GLOBEX_WIP = 'https://localhost:4305';
/** ランチャーに設定する認可サーバー（中央 IdP）。 */
const CENTRAL_IDP = {
  issuer: 'https://localhost:4302',
  tokenEndpoint: 'https://localhost:4302/token',
  adminToken: 'local-admin-token',
};
const MCP_X = 'https://localhost:4303/mcp';
const MCP_Y = 'https://localhost:4304/mcp';

/** Agent ごとのロールの設定。ロールの値の意味は、この Platform（Acme）が決める。 */
const ACME_AGENTS = [{ nickname: 'Database Migration helper', roles: ['databases-team'] }];

const tls = { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') };
async function startPlatform(issuer: string, keyFile: string) {
  // 鍵はファイルに置き、次に動かしたときも同じ鍵を使う。npm run app3:servers で起動したままの中央 IdP が、キャッシュした鍵で検証できる。
  const wip = await createWorkloadIdentityProvider({ issuer, authorizationServers: [CENTRAL_IDP.issuer], lifetimeSeconds: 45, keyFile });
  const server = serve({ fetch: wip.routes.fetch, port: Number(new URL(issuer).port), createServer, serverOptions: tls });
  return { wip, launcher: createLauncher(wip), server };
}
const acme = await startPlatform(ACME_WIP, '../../certs/app3-acme-wip-key.pem');
const globex = await startPlatform(GLOBEX_WIP, '../../certs/app3-globex-wip-key.pem');

// 流れをひととおり動かす。Agent は MCP サーバー X と Y の URL だけを知っている。
const agent = acme.launcher.launch(ACME_AGENTS[0]);
show('ランチャー（Acme）：Agent を作った', { sub: agent.sub, nickname: agent.nickname, roles: agent.roles });
/** この Agent が確認した認可サーバーの情報。X と Y のクライアントで共有する。 */
const authorizationServers: AuthorizationServerCache = new Map();
const clientFor = (resource: string) =>
  new WagMcpClient(agent, {
    resource,
    trustedAuthorizationServers: [CENTRAL_IDP.issuer],
    renewBeforeExpirySeconds: 5,
    authorizationServers,
  });

console.log('\n--- MCP サーバー X ---');
const x = clientFor(MCP_X);
const xResults = {
  whoami: await x.callTool('whoami'),
  list_tickets: await x.callTool('list_tickets'),
  add_comment: await x.callTool('add_comment', { ticket: 'DB-1', text: 'The migration plan is ready.' }),
};
await x.close();

console.log('\n--- MCP サーバー Y ---');
const y = clientFor(MCP_Y);
const yResults = { whoami: await y.callTool('whoami'), search_logs: await y.callTool('search_logs', { service: 'orders-db' }) };
await y.close();

show('Agent：MCP サーバー X のツールの結果', xResults);
show('Agent：MCP サーバー Y のツールの結果', yResults);

const ok = printResults(await runChecks({ acme, globex, centralIdp: CENTRAL_IDP, mcpX: MCP_X, mcpY: MCP_Y }));
acme.server.close();
globex.server.close();
process.exit(ok ? 0 : 1);
