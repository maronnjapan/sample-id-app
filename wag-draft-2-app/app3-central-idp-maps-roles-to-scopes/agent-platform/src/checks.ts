/**
 * アプリ③の「確かめること」。
 *
 * 中央 IdP の管理者の作業（個別設定を入れる、判定の記録を読む）も、ここで代わりにする。
 * 書き換えた WAG や、別の MCP サーバー向けのトークンは、Agent のランタイムを通さず、確かめること（checker）が直接出す。
 */
import { exchangeWag, WagMcpClient, type AuthorizationServerCache } from './agent.js';
import type { createLauncher, LaunchedAgent } from './launcher.js';
import { check, expectTokenError, type CheckResult } from './report.js';
import { administrator, checker } from './trace.js';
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
    administrator.fetch(`${centralIdp.issuer}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${centralIdp.adminToken}`, 'content-type': 'application/json' },
    });
  /** WAG をトークンエンドポイントに出す。`what` は、どんな WAG かの説明で、記録にだけ使う。 */
  const exchange = (params: { assertion: string; resource: string; scope?: string; what?: string }) => {
    const { what = 'WAG', ...request } = params;
    checker.note(
      `${what} をトークンエンドポイントに出す（resource は ${request.resource}、${request.scope === undefined ? 'scope は求めない' : `scope は ${request.scope}`}）`,
    );
    return exchangeWag(centralIdp.tokenEndpoint, request, checker.fetch);
  };
  /** WAG を作り、resource を指定して交換する。scope は求めず、中央 IdP が変換表で決める。 */
  const exchangeFor = async (agent: LaunchedAgent, resource: string, what = `ロール ${agent.roles.join(' ')} の WAG`) =>
    exchange({ assertion: await agent.issueWag({ audience }), resource, what });
  /** MCP サーバーに、アクセストークンを付けた JSON-RPC のメッセージを、MCP の SDK を通さずに直接送る。 */
  const postMcp = (resource: string, accessToken: string, message: unknown) =>
    checker.fetch(resource, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(message),
    });
  const expectGranted = (response: Awaited<ReturnType<typeof exchangeWag>>) => {
    if (response.status !== 200) throw new Error(`expected 200, got ${response.status} ${JSON.stringify(response.body)}`);
    return `200（scope「${response.body.scope}」）`;
  };
  const results: CheckResult[] = [];

  results.push(
    await check(
      '変換表で許可した scope だけが入る',
      {
        how: 'databases-team の Agent が、X の scopes_supported の 3 つを WAG で主張する',
        expect: 'アクセストークンの scope は tickets:read comments:write。close_ticket は 403 insufficient_scope',
      },
      async () => {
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
      },
    ),
  );

  results.push(
    await check(
      '個別設定が変換表より先に効く',
      {
        how: 'databases-team の Agent に、X で tickets:read tickets:write の個別設定を入れる',
        expect: 'X は tickets:read tickets:write。Y は 400 invalid_target（変換表は見ない）',
      },
      async () => {
        // 変換表なら、databases-team は X で tickets:read comments:write、Y で logs:read logs:write を得る。
        const agent = acme.launcher.launch({ nickname: 'Individually configured', roles: ['databases-team'] });
        const permissions = { [mcpX]: ['tickets:read', 'tickets:write'] };
        administrator.note(`Agent「${agent.nickname}」に、(iss, sub) の個別設定 ${JSON.stringify(permissions)} を入れる`);
        const put = await admin('/admin/agent-permissions', {
          method: 'PUT',
          body: JSON.stringify({ iss: acme.wip.issuer, sub: agent.sub, permissions }),
        });
        if (!put.ok) throw new Error(`the admin API answered ${put.status}`);
        const x = await exchangeFor(agent, mcpX);
        if (x.body.scope !== 'tickets:read tickets:write') throw new Error(`X: ${JSON.stringify(x.body)}`);
        return `個別設定 ${JSON.stringify(permissions)} を入れた Agent は、X で ${expectGranted(x)}、Y で ${expectTokenError(await exchangeFor(agent, mcpY), 'invalid_target')}`;
      },
    ),
  );

  results.push(
    await check('未登録の issuer', { how: '登録していない WIP（4309）の WAG', expect: '400 invalid_grant' }, async () => {
      const unregistered = await createWorkloadIdentityProvider({
        issuer: 'https://localhost:4309',
        authorizationServers: [audience],
        lifetimeSeconds: 45,
        party: { lane: 'wip-unregistered', name: '未登録の WIP' },
      });
      const wag = await unregistered.issueWag({ sub: 'agent/unregistered', roles: ['databases-team'] }, { audience });
      return expectTokenError(
        await exchange({ assertion: wag, resource: mcpX, what: '登録していない WIP（https://localhost:4309）が発行した WAG' }),
        'invalid_grant',
      );
    }),
  );

  results.push(
    await check('期限切れ', { how: 'exp を過去にした WAG', expect: '400 invalid_grant' }, async () => {
      const agent = acme.launcher.launch({ nickname: 'Expired', roles: ['databases-team'] });
      const wag = acme.wip.forChecks.build(agent, { audience });
      const now = Math.floor(Date.now() / 1000);
      wag.claims.iat = now - 165;
      wag.claims.exp = now - 120;
      checker.note('正しく組み立てた WAG の iat を 165 秒前に、exp を 120 秒前に書き換えて、WIP に署名させる');
      return expectTokenError(
        await exchange({ assertion: await acme.wip.forChecks.sign(wag), resource: mcpX, what: 'exp を 120 秒前にした WAG' }),
        'invalid_grant',
      );
    }),
  );

  results.push(
    await check('jti の再利用', { how: '同じ WAG を X と Y に使う', expect: 'X は 200、Y は 400 invalid_grant' }, async () => {
      const agent = acme.launcher.launch({ nickname: 'Replay', roles: ['databases-team'] });
      const wag = await agent.issueWag({ audience });
      const first = await exchange({ assertion: wag, resource: mcpX });
      const second = await exchange({ assertion: wag, resource: mcpY, what: 'X に出したのと同じ WAG' });
      return `1 回目（X）は ${expectGranted(first)}、同じ WAG の 2 回目（Y）は ${expectTokenError(second, 'invalid_grant')}`;
    }),
  );

  results.push(
    await check(
      '許可のない resource',
      { how: 'frontend-team の Agent が X と Y を求める', expect: 'X は 200、Y は 400 invalid_target' },
      async () => {
        // frontend-team は、変換表で X にしか対応づけていない。
        const agent = acme.launcher.launch({ nickname: 'Frontend helper', roles: ['frontend-team'] });
        return `X は ${expectGranted(await exchangeFor(agent, mcpX))}、Y は ${expectTokenError(await exchangeFor(agent, mcpY), 'invalid_target')}`;
      },
    ),
  );

  results.push(
    await check('表にないロール値', { how: 'marketing の Agent が X を求める', expect: '400 invalid_target' }, async () => {
      const agent = acme.launcher.launch({ nickname: 'Marketing helper', roles: ['marketing'] });
      return expectTokenError(await exchangeFor(agent, mcpX), 'invalid_target');
    }),
  );

  results.push(
    await check(
      '別の issuer が出した同名ロール',
      { how: 'Globex の databases-team の Agent が X を求める', expect: '400 invalid_target（Globex の auditors は Y で 200）' },
      async () => {
        // Globex の Agent が、Acme の表にある databases-team を名乗る。Globex の表には databases-team がない。
        const sameName = globex.launcher.launch({ nickname: 'Globex DB helper', roles: ['databases-team'] });
        const refused = expectTokenError(await exchangeFor(sameName, mcpX, 'WIP Globex が発行した、ロール databases-team の WAG'), 'invalid_target');
        // Globex の登録そのものは有効で、Globex の表にある auditors なら Y を使える。
        const auditor = globex.launcher.launch({ nickname: 'Globex auditor', roles: ['auditors'] });
        const granted = expectGranted(await exchangeFor(auditor, mcpY, 'WIP Globex が発行した、ロール auditors の WAG'));
        return `Globex の databases-team は X で ${refused}。Globex の auditors は Y で ${granted}`;
      },
    ),
  );

  results.push(
    await check('X 向けのトークンを Y で使う', { how: 'X 向けのアクセストークンで Y を呼ぶ', expect: 'Y が 401 invalid_token' }, async () => {
      const agent = acme.launcher.launch({ nickname: 'Token mixer', roles: ['databases-team'] });
      const token = await exchangeFor(agent, mcpX);
      expectGranted(token);
      checker.note('X 向けのアクセストークン（aud は X）を付けて、Y のツール whoami を直接呼ぶ');
      const response = await postMcp(mcpY, token.body.access_token, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'whoami', arguments: {} },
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
    await check(
      '（追加）WAG が主張していない scope を求める',
      {
        how: 'WAG は tickets:read だけを主張し、トークンリクエストで tickets:read comments:write を求める',
        expect: '400 invalid_scope',
      },
      async () => {
        // WAG は tickets:read だけを主張する。変換表は comments:write も許可するが、WIP が主張していない scope は出さない（draft-02 §5.1）。
        const agent = acme.launcher.launch({ nickname: 'Scope stretcher', roles: ['databases-team'] });
        const assertion = await agent.issueWag({ audience, scope: 'tickets:read' });
        return expectTokenError(
          await exchange({ assertion, resource: mcpX, scope: 'tickets:read comments:write', what: 'tickets:read だけを主張した WAG' }),
          'invalid_scope',
        );
      },
    ),
  );

  results.push(
    await check(
      '（追加）batch で scope の確認を素通りしない',
      {
        how: 'frontend-team（X は tickets:read だけ）のトークンで、close_ticket を配列に入れて送る',
        expect: '403 insufficient_scope',
      },
      async () => {
        // frontend-team の X での scope は tickets:read だけ。close_ticket（tickets:write）を、配列に入れて呼ぶ。
        const agent = acme.launcher.launch({ nickname: 'Batch sender', roles: ['frontend-team'] });
        const token = await exchangeFor(agent, mcpX);
        expectGranted(token);
        checker.note(`scope ${token.body.scope} のアクセストークンで、close_ticket の tools/call を配列（JSON-RPC の batch）に入れて、X に直接送る`);
        const response = await postMcp(mcpX, token.body.access_token, [
          { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'close_ticket', arguments: { ticket: 'DB-1' } } },
        ]);
        const challenge = response.headers.get('www-authenticate') ?? '';
        if (response.status !== 403 || !challenge.includes('error="insufficient_scope"')) {
          throw new Error(`X answered ${response.status} ${challenge} ${await response.text()}`);
        }
        return `scope「${token.body.scope}」のトークンで batch を送ると 403（WWW-Authenticate: ${challenge}）`;
      },
    ),
  );

  results.push(
    await check('判定の記録が残る', { how: 'GET /admin/decisions を読む', expect: '発行も拒否も、根拠とともに残っている' }, async () => {
      administrator.note('中央 IdP の判定の記録を読む');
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
