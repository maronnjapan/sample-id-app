/**
 * アプリ③：認可サーバーを中央 IdP にまとめる。
 *
 * このプロセスが Agent Platform である。プラットフォーム（Acme か Globex）は、それぞれ自分の WIP（issuer と鍵）とランチャーを持つ。
 * ランチャーは、Agent ごとに設定したロールを、WAG の roles クレームに入れる。
 * MCP サーバー X と Y は、どちらも保護リソースメタデータで中央 IdP だけを案内する。
 * コマンドの引数で選んだケース（cases.ts）の設定で、流れを一度動かす。引数がなければ正常のケースを、all ならすべてのケースを順に動かす。
 * ケースごとに、各プロセスの動きの記録を、ブラウザで一歩ずつ見られる ../../traces/app3.html（正常）か ../../traces/app3-<ケース>.html にまとめる。
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import { serve } from '@hono/node-server';
import { WagMcpClient, type AuthorizationServerCache } from './agent.js';
import { CASES, CENTRAL_IDP, DEFAULTS, MCP, PLATFORMS, type App3Case, type Outcome, type ServerOutcome } from './cases.js';
import { createLauncher, type LaunchedAgent } from './launcher.js';
import { runCases } from './report.js';
import { administrator, lanes, tracer } from './trace.js';
import { createWorkloadIdentityProvider } from './wip.js';

// HTTPS の証明書（npm run certs が作る）。署名鍵より先に読み、証明書がなければここで止まる。
const tls = { key: readFileSync('../../certs/localhost-key.pem'), cert: readFileSync('../../certs/localhost.pem') };

/** ケースを一つ動かす。ケースが変える設定のほかは、ふつうの設定（DEFAULTS）のまま動かす。 */
async function run(c: App3Case): Promise<string> {
  // Agent を作るプラットフォームの WIP を公開する。
  const platform = PLATFORMS[c.platform ?? DEFAULTS.platform];
  const party = { lane: platform.lane, name: `WIP ${platform.name}` };
  const wip = await createWorkloadIdentityProvider({ ...platform.wip, ...c.wip, party });
  const server = serve({
    fetch: wip.routes.fetch,
    port: Number(new URL(wip.issuer).port),
    createServer,
    serverOptions: tls,
  }) as Server;
  tracer.as(party).note(`openid-configuration と JWK Set（${wip.jwksUri}）を公開した`);
  try {
    const launcher = createLauncher(wip, { lane: 'launcher', name: `ランチャー（${platform.name}）` });
    const agent = launcher.launch({ nickname: c.nickname ?? DEFAULTS.nickname, roles: c.roles ?? DEFAULTS.roles });
    if (c.permissions !== undefined) await putPermissions(wip.issuer, agent, c.permissions);
    const outcome = await work(agent, c);
    if (c.readDecisions) outcome.decisions = await readDecisions(agent);
    return c.verify(outcome);
  } finally {
    // 次のケースが同じポートで WIP を公開できるよう、つながったままの接続も切って閉じる。
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

/**
 * Agent の仕事。Agent は MCP サーバー X と Y の URL だけを知っていて、ケースが決めた順にツールを呼ぶ。
 * MCP サーバーごとに WagMcpClient を作り、確認した認可サーバーの情報は、その間で使い回す。
 * ある MCP サーバーで呼べなくなったら、その MCP サーバーの仕事はやめて、次の MCP サーバーに進む。
 */
async function work(agent: LaunchedAgent, c: App3Case): Promise<Outcome> {
  const authorizationServers: AuthorizationServerCache = new Map();
  const outcome: Outcome = { servers: [] };
  let previous: WagMcpClient | undefined;
  for (const call of c.calls) {
    const client = new WagMcpClient(agent, {
      ...DEFAULTS.agent,
      resource: MCP[call.server],
      authorizationServers,
      wagScope: c.agent?.wagScope,
      requestScope: c.agent?.requestScope,
      wagToReuse: c.agent?.reuseWag ? previous?.lastWag : undefined,
      borrowedToken: c.agent?.shareToken ? previous?.accessToken : undefined,
    });
    const result: ServerOutcome = { server: call.server, events: [], results: {} };
    try {
      for (const tool of call.tools) result.results[tool.name] = await client.callTool(tool.name, tool.arguments);
      if (call.batch !== undefined) result.batch = await client.sendBatch(call.batch);
    } catch (error) {
      result.error = error instanceof Error ? error.message : String(error);
    }
    await client.close();
    result.events = [...client.events];
    outcome.servers.push(result);
    previous = client;
  }
  return outcome;
}

/** 中央 IdP の管理者の API を呼ぶ。 */
function admin(path: string, init?: RequestInit): Promise<Response> {
  return administrator.fetch(`${CENTRAL_IDP.issuer}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${CENTRAL_IDP.adminToken}`, 'content-type': 'application/json' },
  });
}

/** 中央 IdP の管理者が、Agent に (iss, sub) の個別設定を入れる。個別設定は、変換表より先に効く。 */
async function putPermissions(issuer: string, agent: LaunchedAgent, permissions: NonNullable<App3Case['permissions']>) {
  const byResource = Object.fromEntries(
    Object.entries(permissions).map(([server, scopes]) => [MCP[server as keyof typeof MCP], scopes]),
  );
  administrator.note(`Agent「${agent.nickname}」に、(iss, sub) の個別設定 ${JSON.stringify(byResource)} を入れる`);
  const response = await admin('/admin/agent-permissions', {
    method: 'PUT',
    body: JSON.stringify({ iss: issuer, sub: agent.sub, permissions: byResource }),
  });
  if (!response.ok) throw new Error(`the admin API answered ${response.status}`);
}

/** 中央 IdP の管理者が、判定の記録を読む。この Agent の分だけを返す。 */
async function readDecisions(agent: LaunchedAgent): Promise<Record<string, any>[]> {
  administrator.note(`中央 IdP の判定の記録を読み、Agent「${agent.nickname}」の分を見る`);
  const decisions: Record<string, any>[] = await (await admin('/admin/decisions')).json();
  return decisions.filter((decision) => decision.sub === agent.sub);
}

const ok = await runCases({
  cases: CASES,
  arg: process.argv[2],
  app: 'app3',
  title: 'アプリ③ 中央 IdP がロールを MCP サーバーと scope に変換する',
  lanes: (c) => {
    const platform = PLATFORMS[c.platform ?? DEFAULTS.platform];
    return lanes({ lane: platform.lane, name: `WIP ${platform.name}`, issuer: c.wip?.issuer ?? platform.wip.issuer });
  },
  run,
});
process.exit(ok ? 0 : 1);
