/**
 * アプリ②：アクセストークンの期限切れのあとに WAG を作り直す。
 *
 * このプロセスが Agent Platform である（WIP、ランチャー、Agent のランタイム）。
 * アプリ①との違いは Agent だけで、Agent は MCP サーバーの URL だけを知っていて、認可サーバーは 401 から見つける。
 * アクセストークンが切れたら、WAG を作り直して交換し、1 回だけ再試行する。
 * コマンドの引数で選んだケース（cases.ts）の設定で、流れを一度動かす。引数がなければ初回のケースを、all ならすべてのケースを順に動かす。
 * ケースごとに、各プロセスの動きの記録を、ブラウザで一歩ずつ見られる ../../traces/app2.html（初回）か ../../traces/app2-<ケース>.html にまとめる。
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import { serve } from '@hono/node-server';
import { WagMcpClient } from './agent.js';
import { CASES, DEFAULTS, type App2Case, type Outcome } from './cases.js';
import { createLauncher, type LaunchedAgent } from './launcher.js';
import { runCases } from './report.js';
import { LANES, agentParty, tracer } from './trace.js';
import { createWorkloadIdentityProvider } from './wip.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// HTTPS の証明書（npm run certs が作る）。署名鍵より先に読み、証明書がなければここで止まる。
const tls = { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') };

/** ケースを一つ動かす。ケースが変える設定のほかは、ふつうの設定（DEFAULTS）のまま動かす。 */
async function run(c: App2Case): Promise<string> {
  const party = { lane: 'wip', name: 'WIP' };
  const wip = await createWorkloadIdentityProvider({ ...DEFAULTS.wip, party });
  const server = serve({
    fetch: wip.routes.fetch,
    port: Number(new URL(wip.issuer).port),
    createServer,
    serverOptions: tls,
  }) as Server;
  tracer.as(party).note(`openid-configuration と JWK Set（${wip.jwksUri}）を公開した`);
  try {
    const agent = createLauncher(wip).launch({ nickname: DEFAULTS.nickname });
    return c.verify(await work(agent, c));
  } finally {
    // 次のケースが同じポートで WIP を公開できるよう、つながったままの接続も切って閉じる。
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

/**
 * Agent の仕事。Agent は MCP サーバーの URL だけを知っていて、ツール whoami を呼ぶ。
 * ケースが決めていれば、アクセストークンの残りがその秒数になったときに、もう一度呼ぶ。
 */
async function work(agent: LaunchedAgent, c: App2Case): Promise<Outcome> {
  const actor = tracer.as(agentParty(agent));
  let preparedWag: string | undefined;
  if (c.staleWagSeconds !== undefined) {
    // 前もって WAG を作っておく。aud は、ランチャーに設定した認可サーバー。
    const [audience] = DEFAULTS.agent.trustedAuthorizationServers;
    actor.note(`前もって WAG を作っておく（aud は ${audience}）`);
    preparedWag = await agent.issueWag({ audience });
    actor.note(`作っておいた WAG を使うまで、${c.staleWagSeconds} 秒待つ`);
    await sleep(c.staleWagSeconds * 1000);
  }

  const client = new WagMcpClient(agent, { ...DEFAULTS.agent, ...c.agent, preparedWag });
  const outcome: Outcome = { first: [] };
  /** ツールを呼ぶ。呼べなければ、その理由を覚えて、仕事をやめる */
  const call = async () => {
    try {
      await client.callTool('whoami');
    } catch (error) {
      outcome.error = error instanceof Error ? error.message : String(error);
    }
  };

  await call();
  outcome.first = [...client.events];
  if (outcome.error === undefined && c.callAgainAtRemainingSeconds !== undefined) {
    const remaining = c.callAgainAtRemainingSeconds;
    const wait = Math.max(0, (client.tokenExpiresAt ?? 0) - remaining * 1000 - Date.now());
    const when = remaining < 0 ? `期限の ${-remaining} 秒後` : `残りが ${remaining} 秒になる`;
    actor.note(`アクセストークンの${when}まで、${(wait / 1000).toFixed(1)} 秒待ってから、もう一度ツールを呼ぶ`);
    await sleep(wait);
    await call();
    outcome.second = client.events.slice(outcome.first.length);
  }
  await client.close();
  return outcome;
}

const ok = await runCases({
  cases: CASES,
  arg: process.argv[2],
  app: 'app2',
  title: 'アプリ② アクセストークンが切れたら WAG を作り直す',
  lanes: () => LANES,
  run,
});
process.exit(ok ? 0 : 1);
