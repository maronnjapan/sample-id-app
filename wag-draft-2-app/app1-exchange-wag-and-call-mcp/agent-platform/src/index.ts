/**
 * アプリ①：Agent の起動時に WAG を発行し、アクセストークンの発行からリソースサーバーへのアクセスまでを行う。
 *
 * このプロセスが Agent Platform である。WIP（WAG の発行関数）、ランチャー、Agent のランタイムが、同じプロセスの中にある。
 * WIP の openid-configuration と JWK Set は、このプロセスが HTTPS で公開する。
 * コマンドの引数で選んだケース（cases.ts）の設定で、流れを一度動かす。引数がなければ正常のケースを、all ならすべてのケースを順に動かす。
 * ケースごとに、各プロセスの動きの記録を、ブラウザで一歩ずつ見られる ../../traces/app1.html（正常）か ../../traces/app1-<ケース>.html にまとめる。
 * どのケースも期待どおりなら、終了コード 0 で終わる。
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import { serve } from '@hono/node-server';
import { runAgent, type AgentRun } from './agent.js';
import { CASES, DEFAULTS, type App1Case } from './cases.js';
import { createLauncher } from './launcher.js';
import { runCases } from './report.js';
import { lanes, tracer } from './trace.js';
import { createWorkloadIdentityProvider } from './wip.js';

// HTTPS の証明書（npm run certs が作る）。署名鍵より先に読み、証明書がなければここで止まる。
const tls = { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') };

/** ケースを一つ動かす。ケースが変える設定のほかは、ふつうの設定（DEFAULTS）のまま動かす。 */
async function run(c: App1Case): Promise<string> {
  // 流れの 1、2：署名用の鍵を用意し、WAG を発行してよい認可サーバーの issuer を設定して、WIP を公開する。
  const party = { lane: 'wip', name: 'WIP' };
  const wip = await createWorkloadIdentityProvider({ ...DEFAULTS.wip, ...c.wip, party });
  const server = serve({
    fetch: wip.routes.fetch,
    port: Number(new URL(wip.issuer).port),
    createServer,
    serverOptions: tls,
  }) as Server;
  tracer.as(party).note(`openid-configuration と JWK Set（${wip.jwksUri}）を公開した`);
  try {
    // 流れの 4：ランチャーが Agent を作り、sub を割り当てる。
    const agent = createLauncher(wip).launch({ nickname: DEFAULTS.nickname });
    // 流れの 5〜9：Agent のランタイムが、認可サーバーを見つけ、WAG を作り、アクセストークンに引き換え、MCP サーバーを呼ぶ。
    const config = { ...DEFAULTS.agent, ...c.agent };
    const runs: AgentRun[] = [];
    for (let job = 0; job < (c.jobs ?? DEFAULTS.jobs); job++) runs.push(await runAgent(agent, config, runs.at(-1)));
    return c.verify(runs);
  } finally {
    // 次のケースが同じポートで WIP を公開できるよう、つながったままの接続も切って閉じる。
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

const ok = await runCases({
  cases: CASES,
  arg: process.argv[2],
  app: 'app1',
  title: 'アプリ① WAG を交換して MCP サーバーを呼ぶ',
  lanes: (c) => lanes(c.wip?.issuer ?? DEFAULTS.wip.issuer),
  run,
});
process.exit(ok ? 0 : 1);
