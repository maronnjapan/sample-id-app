/**
 * アプリ①：Agent の起動時に WAG を発行し、アクセストークンの発行からリソースサーバーへのアクセスまでを行う。
 *
 * このプロセスが Agent Platform である。WIP（WAG の発行関数）、ランチャー、Agent のランタイムが、同じプロセスの中にある。
 * WIP の openid-configuration と JWK Set は、このプロセスが HTTPS で公開する。
 * 流れをひととおり動かしたあと、「確かめること」を実行し、すべて期待どおりなら終了コード 0 で終わる。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { decodeJwt, runAgent, type AgentConfig } from './agent.js';
import { runChecks } from './checks.js';
import { createLauncher } from './launcher.js';
import { printResults, show } from './report.js';
import { createWorkloadIdentityProvider } from './wip.js';

/** WIP の issuer identifier。https の URL でなければならない（draft-02 §5.1）。 */
const WIP_ISSUER = 'https://localhost:4101';
/** 認可サーバーの issuer。ランチャーに設定する値（流れの 2）。トークンエンドポイントは、Agent がメタデータから見つける。 */
const AUTHORIZATION_SERVER = { issuer: 'https://localhost:4102' };
/** リソースサーバー（MCP サーバー）。 */
const RESOURCE = 'https://localhost:4103/mcp';

// HTTPS の証明書（npm run certs が作る）。署名鍵より先に読み、証明書がなければここで止まる。
const tls = { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') };

// 流れの 1、2：署名用の鍵を作り、WAG を発行してよい認可サーバーの issuer を設定する。
// WAG の有効期間は、Anthropic の実装例と同じく短く（45 秒）する（§5 の SHOULD）。
const wip = await createWorkloadIdentityProvider({
  issuer: WIP_ISSUER,
  authorizationServers: [AUTHORIZATION_SERVER.issuer],
  lifetimeSeconds: 45,
  // 鍵はファイルに置き、次に動かしたときも同じ鍵を使う。npm run app1:servers で起動したままの認可サーバーが、キャッシュした鍵で検証できる。
  keyFile: '../../certs/app1-wip-key.pem',
});
const server = serve({
  fetch: wip.routes.fetch,
  port: Number(new URL(WIP_ISSUER).port),
  createServer,
  serverOptions: tls,
});
show('WIP', { issuer: wip.issuer, openid_configuration: `${WIP_ISSUER}/.well-known/openid-configuration`, jwks_uri: wip.jwksUri });

// 流れの 4：ランチャーが Agent を作り、sub を割り当てる。
const launcher = createLauncher(wip);
const agent = launcher.launch({ nickname: 'Ticket triage' });
show('ランチャー：Agent を作った', { sub: agent.sub, nickname: agent.nickname });

// 流れの 5〜9：Agent のランタイムが、認可サーバーを見つけ、WAG を作り、アクセストークンに引き換え、MCP サーバーを呼ぶ。
const config: AgentConfig = { authorizationServer: AUTHORIZATION_SERVER, resource: RESOURCE, scope: 'tickets:read' };
const { authorizationServer, wag, token, whoami, tickets } = await runAgent(agent, config);
show('Agent：認可サーバーのメタデータ', {
  url: authorizationServer.metadataUrl,
  issuer: authorizationServer.metadata.issuer,
  token_endpoint: authorizationServer.tokenEndpoint,
  grant_types_supported: authorizationServer.metadata.grant_types_supported,
  authorization_grant_profiles_supported: authorizationServer.metadata.authorization_grant_profiles_supported,
});
show('Agent：発行関数で作った WAG', decodeJwt(wag));
show('Agent：トークンエンドポイントの応答（access_token は復号して表示）', {
  status: token.status,
  body: { ...token.body, access_token: decodeJwt(token.body.access_token) },
});
show('Agent：MCP サーバーのツールの結果', { whoami, list_tickets: tickets });

const ok = printResults(await runChecks({ wip, agent: launcher.launch({ nickname: 'Check agent' }), config }));
server.close();
process.exit(ok ? 0 : 1);
