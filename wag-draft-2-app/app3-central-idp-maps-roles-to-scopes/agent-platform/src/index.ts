/**
 * アプリ③：認可サーバーを中央 IdP にまとめる。
 *
 * このプロセスが、2 つの Agent Platform（Acme と、確かめるための Globex）である。
 * それぞれが自分の WIP（issuer と鍵）とランチャーを持つ。
 * ランチャーは、Agent ごとに設定したロールを、WAG の roles クレームに入れる。
 * MCP サーバー X と Y は、どちらも保護リソースメタデータで中央 IdP だけを案内する。
 * 終わる前に、各プロセスの動きの記録を、ブラウザで一歩ずつ見られる ../../traces/app3.html にまとめる。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { writeViewer } from '@wag-sample/trace';
import { WagMcpClient, type AuthorizationServerCache } from './agent.js';
import { runChecks } from './checks.js';
import { createLauncher } from './launcher.js';
import { printResults } from './report.js';
import { LANES, tracer } from './trace.js';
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
/** `name` は Acme か Globex。`lane` は、動きの記録で WIP を置く列（trace.ts）。 */
async function startPlatform(name: string, lane: string, issuer: string, keyFile: string) {
  const party = { lane, name: `WIP ${name}` };
  // 鍵はファイルに置き、次に動かしたときも同じ鍵を使う。npm run app3:servers で起動したままの中央 IdP が、キャッシュした鍵で検証できる。
  const wip = await createWorkloadIdentityProvider({
    issuer,
    authorizationServers: [CENTRAL_IDP.issuer],
    lifetimeSeconds: 45,
    keyFile,
    party,
  });
  const server = serve({ fetch: wip.routes.fetch, port: Number(new URL(issuer).port), createServer, serverOptions: tls });
  tracer.as(party).note(`openid-configuration と JWK Set（${wip.jwksUri}）を公開した`);
  return { wip, launcher: createLauncher(wip, { lane: 'launcher', name: `ランチャー（${name}）` }), server };
}
const acme = await startPlatform('Acme', 'wip', ACME_WIP, '../../certs/app3-acme-wip-key.pem');
const globex = await startPlatform('Globex', 'wip-globex', GLOBEX_WIP, '../../certs/app3-globex-wip-key.pem');

// 流れをひととおり動かす。Agent は MCP サーバー X と Y の URL だけを知っている。
tracer.chapter(
  '流れをひととおり動かす: MCP サーバー X',
  `Acme のランチャーが、ロール ${ACME_AGENTS[0].roles.join(' ')} の Agent を作る。Agent は X の 401 から中央 IdP を見つけ、WAG（roles 入り）を X 向けのアクセストークンに引き換える`,
);
const agent = acme.launcher.launch(ACME_AGENTS[0]);
/** この Agent が確認した認可サーバーの情報。X と Y のクライアントで共有する。 */
const authorizationServers: AuthorizationServerCache = new Map();
const clientFor = (resource: string) =>
  new WagMcpClient(agent, {
    resource,
    trustedAuthorizationServers: [CENTRAL_IDP.issuer],
    renewBeforeExpirySeconds: 5,
    authorizationServers,
  });

const x = clientFor(MCP_X);
await x.callTool('whoami');
await x.callTool('list_tickets');
await x.callTool('add_comment', { ticket: 'DB-1', text: 'The migration plan is ready.' });
await x.close();

tracer.chapter(
  '流れをひととおり動かす: MCP サーバー Y',
  '同じ Agent が Y を呼ぶ。Y も中央 IdP を案内し、確かめ済みなのでメタデータは取り直さない。WAG は新しく作る（jti の再提示は拒否される）',
);
const y = clientFor(MCP_Y);
await y.callTool('whoami');
await y.callTool('search_logs', { service: 'orders-db' });
await y.close();

const ok = printResults(await runChecks({ acme, globex, centralIdp: CENTRAL_IDP, mcpX: MCP_X, mcpY: MCP_Y }));

const viewer = writeViewer({
  directory: '../../traces/app3',
  output: '../../traces/app3.html',
  since: tracer.startedAt,
  title: 'アプリ③ 中央 IdP がロールを MCP サーバーと scope に変換する',
  lanes: LANES,
});
console.log(
  `\n動きの記録（ブラウザで開くと、シーケンス図で一歩ずつ見られる）\n  ファイル: ${viewer.file}\n  サーバー（npm run trace で起動したとき）: ${viewer.server}`,
);
acme.server.close();
globex.server.close();
process.exit(ok ? 0 : 1);
