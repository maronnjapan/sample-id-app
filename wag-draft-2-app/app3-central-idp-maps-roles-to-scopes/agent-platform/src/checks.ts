/**
 * アプリ③の「確かめること」。
 *
 * 中央 IdP の管理者の作業（個別設定を入れる、判定の記録を読む）も、ここで代わりにする。
 */
import { exchangeWag, WagMcpClient, type AuthorizationServerCache } from './agent.js';
import type { createLauncher, LaunchedAgent } from './launcher.js';
import { check, expectTokenError, type CheckResult } from './report.js';
import { createWorkloadIdentityProvider, type WorkloadIdentityProvider } from './wip.js';

interface Platform {
  wip: WorkloadIdentityProvider;
  launcher: ReturnType<typeof createLauncher>;
}

export async function runChecks(options: {
  acme: Platform;
  globex: Platform;
  centralIdp: { issuer: string; tokenEndpoint: string; adminToken: string };
  mcpX: string;
  mcpY: string;
}): Promise<CheckResult[]> {
  const { acme, globex, centralIdp, mcpX, mcpY } = options;
  const audience = centralIdp.issuer;
  const admin = (path: string, init?: RequestInit) =>
    fetch(`${centralIdp.issuer}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${centralIdp.adminToken}`, 'content-type': 'application/json' },
    });
  /** WAG を作り、resource を指定して交換する。scope は求めず、中央 IdP が変換表で決める。 */
  const exchangeFor = async (agent: LaunchedAgent, resource: string) =>
    exchangeWag(centralIdp.tokenEndpoint, { assertion: await agent.issueWag({ audience }), resource });
  const expectGranted = (response: Awaited<ReturnType<typeof exchangeWag>>) => {
    if (response.status !== 200) throw new Error(`expected 200, got ${response.status} ${JSON.stringify(response.body)}`);
    return `200（scope「${response.body.scope}」）`;
  };
  const results: CheckResult[] = [];

  results.push(
    await check('変換表で許可した scope だけがアクセストークンに入る', async () => {
      const agent = acme.launcher.launch({ nickname: 'Scope check', roles: ['databases-team'] });
      const client = new WagMcpClient(agent, {
        resource: mcpX,
        trustedAuthorizationServers: [audience],
        renewBeforeExpirySeconds: 5,
        authorizationServers: new Map() as AuthorizationServerCache,
      });
      const whoami = await client.callTool('whoami');
      const refused = await client.callTool('close_ticket', { ticket: 'DB-1' }).then(
        () => undefined,
        (error: Error) => error.message,
      );
      await client.close();
      const forbidden = client.events.find((event) => event.type === 'forbidden');
      if (whoami.scope !== 'tickets:read comments:write') throw new Error(`the scope is ${whoami.scope}`);
      if (refused === undefined || forbidden?.type !== 'forbidden' || forbidden.challenge.error !== 'insufficient_scope') {
        throw new Error('close_ticket was not refused with insufficient_scope');
      }
      return (
        'WAG で X の scopes_supported（tickets:read comments:write tickets:write）を主張し、' +
        `アクセストークンの scope は「${whoami.scope}」。close_ticket（tickets:write）は 403 ${forbidden.challenge.error}`
      );
    }),
  );

  results.push(
    await check('(iss, sub) の個別設定が、変換表より先に効く', async () => {
      // 変換表なら、databases-team は X で tickets:read comments:write、Y で logs:read logs:write を得る。
      const agent = acme.launcher.launch({ nickname: 'Individually configured', roles: ['databases-team'] });
      const permissions = { [mcpX]: ['tickets:read', 'tickets:write'] };
      const put = await admin('/admin/agent-permissions', {
        method: 'PUT',
        body: JSON.stringify({ iss: acme.wip.issuer, sub: agent.sub, permissions }),
      });
      if (!put.ok) throw new Error(`the admin API answered ${put.status}`);
      const x = await exchangeFor(agent, mcpX);
      if (x.body.scope !== 'tickets:read tickets:write') throw new Error(`X: ${JSON.stringify(x.body)}`);
      return `個別設定 ${JSON.stringify(permissions)} を入れた Agent は、X で ${expectGranted(x)}、Y で ${expectTokenError(await exchangeFor(agent, mcpY), 'invalid_target')}`;
    }),
  );

  results.push(
    await check('未登録の issuer: invalid_grant', async () => {
      const unregistered = await createWorkloadIdentityProvider({
        issuer: 'https://localhost:4309',
        authorizationServers: [audience],
        lifetimeSeconds: 45,
      });
      const wag = await unregistered.issueWag({ sub: 'agent/unregistered', roles: ['databases-team'] }, { audience });
      return expectTokenError(await exchangeWag(centralIdp.tokenEndpoint, { assertion: wag, resource: mcpX }), 'invalid_grant');
    }),
  );

  results.push(
    await check('期限切れ: invalid_grant', async () => {
      const agent = acme.launcher.launch({ nickname: 'Expired', roles: ['databases-team'] });
      const wag = acme.wip.forChecks.build(agent, { audience });
      const now = Math.floor(Date.now() / 1000);
      wag.claims.iat = now - 165;
      wag.claims.exp = now - 120;
      const response = await exchangeWag(centralIdp.tokenEndpoint, { assertion: await acme.wip.forChecks.sign(wag), resource: mcpX });
      return expectTokenError(response, 'invalid_grant');
    }),
  );

  results.push(
    await check('jti の再利用: invalid_grant', async () => {
      const agent = acme.launcher.launch({ nickname: 'Replay', roles: ['databases-team'] });
      const wag = await agent.issueWag({ audience });
      const first = await exchangeWag(centralIdp.tokenEndpoint, { assertion: wag, resource: mcpX });
      const second = await exchangeWag(centralIdp.tokenEndpoint, { assertion: wag, resource: mcpY });
      return `1 回目（X）は ${expectGranted(first)}、同じ WAG の 2 回目（Y）は ${expectTokenError(second, 'invalid_grant')}`;
    }),
  );

  results.push(
    await check('許可のない resource: invalid_target', async () => {
      // frontend-team は、変換表で X にしか対応づけていない。
      const agent = acme.launcher.launch({ nickname: 'Frontend helper', roles: ['frontend-team'] });
      return `X は ${expectGranted(await exchangeFor(agent, mcpX))}、Y は ${expectTokenError(await exchangeFor(agent, mcpY), 'invalid_target')}`;
    }),
  );

  results.push(
    await check('表にないロール値: 許可にならない（invalid_target）', async () => {
      const agent = acme.launcher.launch({ nickname: 'Marketing helper', roles: ['marketing'] });
      return expectTokenError(await exchangeFor(agent, mcpX), 'invalid_target');
    }),
  );

  results.push(
    await check('別の issuer が出した同名ロール: 許可にならない（invalid_target）', async () => {
      // Globex の Agent が、Acme の表にある databases-team を名乗る。Globex の表には databases-team がない。
      const sameName = globex.launcher.launch({ nickname: 'Globex DB helper', roles: ['databases-team'] });
      const refused = expectTokenError(await exchangeFor(sameName, mcpX), 'invalid_target');
      // Globex の登録そのものは有効で、Globex の表にある auditors なら Y を使える。
      const auditor = globex.launcher.launch({ nickname: 'Globex auditor', roles: ['auditors'] });
      return `Globex の databases-team は X で ${refused}。Globex の auditors は Y で ${expectGranted(await exchangeFor(auditor, mcpY))}`;
    }),
  );

  results.push(
    await check('X 向けのアクセストークンを Y で使う: Y が 401（invalid_token）', async () => {
      const agent = acme.launcher.launch({ nickname: 'Token mixer', roles: ['databases-team'] });
      const token = await exchangeFor(agent, mcpX);
      expectGranted(token);
      const response = await fetch(mcpY, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token.body.access_token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } }),
      });
      const challenge = response.headers.get('www-authenticate') ?? '';
      if (response.status !== 401 || !challenge.includes('error="invalid_token"')) {
        throw new Error(`Y answered ${response.status} ${challenge}`);
      }
      return `401（WWW-Authenticate: ${challenge}）`;
    }),
  );

  // ここからの 2 つは、「確かめること」に加えて確かめる。
  results.push(
    await check('（追加）WAG が主張していない scope を、トークンリクエストで求める: invalid_scope', async () => {
      // WAG は tickets:read だけを主張する。変換表は comments:write も許可するが、WIP が主張していない scope は出さない（draft-02 §5.1）。
      const agent = acme.launcher.launch({ nickname: 'Scope stretcher', roles: ['databases-team'] });
      const assertion = await agent.issueWag({ audience, scope: 'tickets:read' });
      const response = await exchangeWag(centralIdp.tokenEndpoint, { assertion, resource: mcpX, scope: 'tickets:read comments:write' });
      return expectTokenError(response, 'invalid_scope');
    }),
  );

  results.push(
    await check('（追加）JSON-RPC の batch で送っても、ツールの scope の確認を素通りしない: 403', async () => {
      // frontend-team の X での scope は tickets:read だけ。close_ticket（tickets:write）を、配列に入れて呼ぶ。
      const agent = acme.launcher.launch({ nickname: 'Batch sender', roles: ['frontend-team'] });
      const token = await exchangeFor(agent, mcpX);
      expectGranted(token);
      const response = await fetch(mcpX, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token.body.access_token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify([
          { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'close_ticket', arguments: { ticket: 'DB-1' } } },
        ]),
      });
      const challenge = response.headers.get('www-authenticate') ?? '';
      if (response.status !== 403 || !challenge.includes('error="insufficient_scope"')) {
        throw new Error(`X answered ${response.status} ${challenge} ${await response.text()}`);
      }
      return `scope「${token.body.scope}」のトークンで batch を送ると 403（WWW-Authenticate: ${challenge}）`;
    }),
  );

  results.push(
    await check('判定の記録が残る', async () => {
      const response = await admin('/admin/decisions');
      const decisions: Record<string, any>[] = await response.json();
      const granted = decisions.filter((decision) => decision.result === 'granted');
      const refused = decisions.filter((decision) => decision.result === 'refused');
      const ignored = decisions.find((decision) => decision.basis?.ignoredRoles?.includes('marketing'));
      const individual = decisions.find((decision) => decision.basis?.source === 'agent-permissions');
      if (ignored === undefined || individual === undefined) throw new Error('the decisions do not show the basis');
      return (
        `${decisions.length} 件（発行 ${granted.length} 件、拒否 ${refused.length} 件）。例: ` +
        `${JSON.stringify({ sub: ignored.sub, resource: ignored.resource, basis: ignored.basis, result: ignored.result, error: ignored.error })}、` +
        `${JSON.stringify({ sub: individual.sub, resource: individual.resource, basis: individual.basis, result: individual.result, scope: individual.scope })}`
      );
    }),
  );

  return results;
}
