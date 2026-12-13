/**
 * アプリ②：アクセストークンの期限切れのあとに WAG を作り直す。
 *
 * このプロセスが Agent Platform である（WIP、ランチャー、Agent のランタイム）。
 * アプリ①との違いは Agent だけで、Agent は MCP サーバーの URL だけを知っていて、認可サーバーは 401 から見つける。
 * アクセストークンが切れたら、WAG を作り直して交換し、1 回だけ再試行する。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { WagMcpClient, type WagMcpClientOptions } from './agent.js';
import { runChecks } from './checks.js';
import { createLauncher } from './launcher.js';
import { printResults, show } from './report.js';
import { createWorkloadIdentityProvider } from './wip.js';

const WIP_ISSUER = 'https://localhost:4201';
/** ランチャーに設定する認可サーバー。Agent は、見つけた認可サーバーがこれかどうかを確かめる。 */
const AUTHORIZATION_SERVER = { issuer: 'https://localhost:4202', tokenEndpoint: 'https://localhost:4202/token' };
/** Agent が最初に知っている、MCP サーバーの URL。 */
const RESOURCE = 'https://localhost:4203/mcp';
/** WAG の有効期間（秒）。期限切れを短い時間で見られるよう、アプリ①より短くした。 */
const WAG_LIFETIME_SECONDS = 10;

// HTTPS の証明書（npm run certs が作る）。署名鍵より先に読み、証明書がなければここで止まる。
const tls = { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') };

const wip = await createWorkloadIdentityProvider({
  issuer: WIP_ISSUER,
  authorizationServers: [AUTHORIZATION_SERVER.issuer],
  lifetimeSeconds: WAG_LIFETIME_SECONDS,
  // 鍵はファイルに置き、次に動かしたときも同じ鍵を使う。npm run app2:servers で起動したままの認可サーバーが、キャッシュした鍵で検証できる。
  keyFile: '../../certs/app2-wip-key.pem',
});
const server = serve({
  fetch: wip.routes.fetch,
  port: Number(new URL(WIP_ISSUER).port),
  createServer,
  serverOptions: tls,
});

const launcher = createLauncher(wip);
const clientOptions: Omit<WagMcpClientOptions, 'renewBeforeExpirySeconds'> = {
  resource: RESOURCE,
  trustedAuthorizationServers: [AUTHORIZATION_SERVER.issuer],
};

// 流れをひととおり動かす。Agent は MCP サーバーの URL だけを知っている。
const agent = launcher.launch({ nickname: 'Ticket triage' });
show('ランチャー：Agent を作った', { sub: agent.sub, nickname: agent.nickname, resource: RESOURCE });
const client = new WagMcpClient(agent, { ...clientOptions, renewBeforeExpirySeconds: 2 });
const whoami = await client.callTool('whoami');
const discovered = client.events.find((event) => event.type === 'discovered');
show('Agent：見つけた認可サーバーのメタデータ（WAG に関わる 2 項目）', discovered && {
  metadata: discovered.metadataUrl,
  grant_types_supported: discovered.grantTypesSupported,
  authorization_grant_profiles_supported: discovered.authorizationGrantProfilesSupported,
});
show('Agent：MCP サーバーの whoami の結果', whoami);
await client.close();

const ok = printResults(
  await runChecks({ launcher, client: clientOptions, authorizationServer: AUTHORIZATION_SERVER, wagLifetimeSeconds: WAG_LIFETIME_SECONDS }),
);
server.close();
process.exit(ok ? 0 : 1);
