/**
 * アプリ①：Agent の起動時に WAG を発行し、アクセストークンの発行からリソースサーバーへのアクセスまでを行う。
 *
 * このプロセスが Agent Platform である。WIP（WAG の発行関数）、ランチャー、Agent のランタイムが、同じプロセスの中にある。
 * WIP の openid-configuration と JWK Set は、このプロセスが HTTPS で公開する。
 * 流れをひととおり動かしたあと、「確かめること」を実行し、すべて期待どおりなら終了コード 0 で終わる。
 * 終わる前に、各プロセスの動きの記録を、ブラウザで一歩ずつ見られる ../../traces/app1.html にまとめる。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { writeViewer } from '@wag-sample/trace';
import { runAgent, type AgentConfig } from './agent.js';
import { runChecks } from './checks.js';
import { createLauncher } from './launcher.js';
import { printResults } from './report.js';
import { LANES, tracer } from './trace.js';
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
  party: { lane: 'wip', name: 'WIP' },
});
const server = serve({
  fetch: wip.routes.fetch,
  port: Number(new URL(WIP_ISSUER).port),
  createServer,
  serverOptions: tls,
});
tracer.as({ lane: 'wip', name: 'WIP' }).note(`openid-configuration と JWK Set（${wip.jwksUri}）を公開した`);

tracer.chapter(
  '流れをひととおり動かす',
  'ランチャーが Agent を作り、Agent が WAG をアクセストークンに引き換えて、MCP サーバーのツールを呼ぶ',
);
// 流れの 4：ランチャーが Agent を作り、sub を割り当てる。
const launcher = createLauncher(wip);
const agent = launcher.launch({ nickname: 'Ticket triage' });

// 流れの 5〜9：Agent のランタイムが、認可サーバーを見つけ、WAG を作り、アクセストークンに引き換え、MCP サーバーを呼ぶ。
const config: AgentConfig = { authorizationServer: AUTHORIZATION_SERVER, resource: RESOURCE, scope: 'tickets:read' };
await runAgent(agent, config);

tracer.chapter('確かめることの準備', '確かめることに使う Agent を作り、トークンエンドポイントを認可サーバーのメタデータから見つけておく');
const ok = printResults(await runChecks({ wip, agent: launcher.launch({ nickname: 'Check agent' }), config }));

const viewer = writeViewer({
  directory: '../../traces/app1',
  output: '../../traces/app1.html',
  since: tracer.startedAt,
  title: 'アプリ① WAG を交換して MCP サーバーを呼ぶ',
  lanes: LANES,
});
console.log(
  `\n動きの記録（ブラウザで開くと、シーケンス図で一歩ずつ見られる）\n  ファイル: ${viewer.file}\n  サーバー（npm run trace で起動したとき）: ${viewer.server}`,
);
server.close();
process.exit(ok ? 0 : 1);
