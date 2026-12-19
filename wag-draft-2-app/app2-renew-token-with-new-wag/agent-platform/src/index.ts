/**
 * アプリ②：アクセストークンの期限切れのあとに WAG を作り直す。
 *
 * このプロセスが Agent Platform である（WIP、ランチャー、Agent のランタイム）。
 * アプリ①との違いは Agent だけで、Agent は MCP サーバーの URL だけを知っていて、認可サーバーは 401 から見つける。
 * アクセストークンが切れたら、WAG を作り直して交換し、1 回だけ再試行する。
 * 終わる前に、各プロセスの動きの記録を、ブラウザで一歩ずつ見られる ../../traces/app2.html にまとめる。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { writeViewer } from '@wag-sample/trace';
import { WagMcpClient, type WagMcpClientOptions } from './agent.js';
import { runChecks } from './checks.js';
import { createLauncher } from './launcher.js';
import { printResults } from './report.js';
import { LANES, tracer } from './trace.js';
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
  party: { lane: 'wip', name: 'WIP' },
});
const server = serve({
  fetch: wip.routes.fetch,
  port: Number(new URL(WIP_ISSUER).port),
  createServer,
  serverOptions: tls,
});
tracer.as({ lane: 'wip', name: 'WIP' }).note(`openid-configuration と JWK Set（${wip.jwksUri}）を公開した`);

const launcher = createLauncher(wip);
const clientOptions: Omit<WagMcpClientOptions, 'renewBeforeExpirySeconds'> = {
  resource: RESOURCE,
  trustedAuthorizationServers: [AUTHORIZATION_SERVER.issuer],
};

// 流れをひととおり動かす。Agent は MCP サーバーの URL だけを知っている。
tracer.chapter(
  '流れをひととおり動かす',
  `Agent は MCP サーバーの URL（${RESOURCE}）だけを知っている。401 から認可サーバーを見つけ、WAG をアクセストークンに引き換えて、ツールを呼び直す`,
);
const agent = launcher.launch({ nickname: 'Ticket triage' });
const client = new WagMcpClient(agent, { ...clientOptions, renewBeforeExpirySeconds: 2 });
await client.callTool('whoami');
await client.close();

tracer.chapter('確かめることの準備', '「WAG 切れ」に使う WAG を先に作り、期限の前に作り直さない Agent を用意する');
const ok = printResults(
  await runChecks({ launcher, client: clientOptions, authorizationServer: AUTHORIZATION_SERVER, wagLifetimeSeconds: WAG_LIFETIME_SECONDS }),
);

const viewer = writeViewer({
  directory: '../../traces/app2',
  output: '../../traces/app2.html',
  since: tracer.startedAt,
  title: 'アプリ② アクセストークンが切れたら WAG を作り直す',
  lanes: LANES,
});
console.log(
  `\n動きの記録（ブラウザで開くと、シーケンス図で一歩ずつ見られる）\n  ファイル: ${viewer.file}\n  サーバー（npm run trace で起動したとき）: ${viewer.server}`,
);
server.close();
process.exit(ok ? 0 : 1);
