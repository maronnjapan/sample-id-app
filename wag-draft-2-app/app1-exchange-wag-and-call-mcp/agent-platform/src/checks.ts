/**
 * アプリ①の「確かめること」。どれも、認可サーバーのトークンエンドポイントがどう答えるかを見る。
 *
 * 書き換えた WAG は、WIP の `forChecks` で組み立てて署名する。
 * 本来の WIP は、ランタイムに発行関数しか渡さないので、こうした WAG は作れない。
 * 書き換えた WAG は、Agent のランタイムを通さず、確かめること（checker）がトークンエンドポイントに直接出す。
 */
import { SignJWT, generateKeyPair } from 'jose';
import { JWT_BEARER, decodeJwt, discoverAuthorizationServer, exchangeWag, runAgent, type AgentConfig } from './agent.js';
import type { LaunchedAgent } from './launcher.js';
import { check, expectTokenError, type CheckResult } from './report.js';
import { checker } from './trace.js';
import { createWorkloadIdentityProvider, type WagParts, type WorkloadIdentityProvider } from './wip.js';

export async function runChecks(options: {
  wip: WorkloadIdentityProvider;
  agent: LaunchedAgent;
  config: AgentConfig;
}): Promise<CheckResult[]> {
  const { wip, agent, config } = options;
  const audience = config.authorizationServer.issuer;
  const { tokenEndpoint } = await discoverAuthorizationServer(audience, checker);
  /** WAG をトークンエンドポイントに出す。`what` は、どんな WAG かの説明で、記録にだけ使う。 */
  const exchange = (assertion: string, what = 'WAG', resource = config.resource) => {
    checker.note(`${what} をトークンエンドポイントに出す（resource は ${resource}）`);
    return exchangeWag(tokenEndpoint, { assertion, resource }, checker.fetch);
  };
  /** この Agent に正しく発行される WAG と同じヘッダーとクレーム。書き換えてから署名する。 */
  const parts = (): WagParts => wip.forChecks.build(agent, { audience, scope: config.scope });
  const results: CheckResult[] = [];

  results.push(
    await check(
      '正常',
      {
        how: 'そのまま交換して MCP サーバーを呼ぶ',
        expect: '200。応答に refresh_token がなく、アクセストークンの aud が MCP サーバー',
      },
      async () => {
        const { token, whoami } = await runAgent(agent, config);
        if ('refresh_token' in token.body) throw new Error('the token response has a refresh_token');
        const { claims } = decodeJwt(token.body.access_token);
        const aud = [claims.aud].flat();
        if (aud.length !== 1 || aud[0] !== config.resource) throw new Error(`aud is ${JSON.stringify(claims.aud)}`);
        return `200。応答のキーは ${Object.keys(token.body).join(', ')}。aud は ${JSON.stringify(claims.aud)}。RS の whoami は ${JSON.stringify(whoami)}`;
      },
    ),
  );

  results.push(
    await check(
      '未登録の iss',
      { how: '認可サーバーに登録していない WIP（4109）が発行した WAG', expect: '400 invalid_grant' },
      async () => {
        // 認可サーバーに登録していない WIP（別の issuer と別の鍵）が、同じ形で発行した WAG。
        const unregistered = await createWorkloadIdentityProvider({
          issuer: 'https://localhost:4109',
          authorizationServers: [audience],
          lifetimeSeconds: 45,
          party: { lane: 'wip-unregistered', name: '未登録の WIP' },
        });
        const wag = await unregistered.issueWag(agent, { audience });
        return expectTokenError(await exchange(wag, '登録していない WIP（https://localhost:4109）が発行した WAG'), 'invalid_grant');
      },
    ),
  );

  results.push(
    await check(
      '署名の不一致',
      { how: 'iss と kid は正しいまま、別の鍵で署名した WAG', expect: '400 invalid_grant' },
      async () => {
        // 登録した WIP と同じ iss と kid を名乗り、別の鍵で署名した WAG。
        const { privateKey } = await generateKeyPair('ES256');
        const { header, claims } = parts();
        const wag = await new SignJWT(claims).setProtectedHeader(header).sign(privateKey);
        return expectTokenError(await exchange(wag, 'iss と kid は正しいまま、その場で作った別の鍵（ES256）で署名した WAG'), 'invalid_grant');
      },
    ),
  );

  results.push(
    await check('typ 違い', { how: 'typ を JWT にした WAG', expect: '400 invalid_grant' }, async () => {
      const wag = parts();
      wag.header.typ = 'JWT';
      return expectTokenError(await exchange(await wip.forChecks.sign(wag), 'typ を JWT にした WAG'), 'invalid_grant');
    }),
  );

  results.push(
    await check('aud 違い', { how: 'aud をほかの認可サーバーにした WAG', expect: '400 invalid_grant' }, async () => {
      const wag = parts();
      wag.claims.aud = 'https://localhost:4999';
      return expectTokenError(await exchange(await wip.forChecks.sign(wag), 'aud を https://localhost:4999 にした WAG'), 'invalid_grant');
    }),
  );

  results.push(
    await check('期限切れ', { how: 'exp を 120 秒前にした WAG', expect: '400 invalid_grant' }, async () => {
      // 認可サーバーは時刻のずれを 60 秒まで許すので、それより前に切れた WAG にする。
      const wag = parts();
      const now = Math.floor(Date.now() / 1000);
      wag.claims.iat = now - 165;
      wag.claims.exp = now - 120;
      return expectTokenError(await exchange(await wip.forChecks.sign(wag), 'exp を 120 秒前にした WAG'), 'invalid_grant');
    }),
  );

  results.push(
    await check(
      'jti の再利用',
      { how: '同じ WAG を 2 回交換する', expect: '1 回目は 200、2 回目は 400 invalid_grant' },
      async () => {
        const wag = await agent.issueWag({ audience, scope: config.scope });
        const first = await exchange(wag);
        if (first.status !== 200) throw new Error(`the first presentation answered ${first.status}`);
        return `1 回目は 200、2 回目は ${expectTokenError(await exchange(wag, '1 回目と同じ WAG'), 'invalid_grant')}`;
      },
    ),
  );

  results.push(
    await check(
      '許可していない resource',
      { how: 'resource を https://localhost:4103/admin にする', expect: '400 invalid_target' },
      async () => {
        const wag = await agent.issueWag({ audience, scope: config.scope });
        return expectTokenError(await exchange(wag, 'WAG', 'https://localhost:4103/admin'), 'invalid_target');
      },
    ),
  );

  // ここからは、「確かめること」に加えて、仕様部分の実装（invalid_scope、client_id）を確かめる。
  results.push(
    await check(
      '（追加）許可していない scope',
      { how: '登録の方針が許可しない tickets:write も scope に入れた WAG', expect: '400 invalid_scope' },
      async () => {
        // 登録の方針が許可するのは tickets:read だけなので、tickets:write も主張した WAG は拒否される。
        const wag = parts();
        wag.claims.scope = 'tickets:read tickets:write';
        return expectTokenError(await exchange(await wip.forChecks.sign(wag), 'tickets:write も主張した WAG'), 'invalid_scope');
      },
    ),
  );

  results.push(
    await check(
      '（追加）client_id に意味を持たせない',
      {
        how: 'トークンリクエストに client_id=some-client を付ける',
        expect: '200。アクセストークンの client_id は acme-platform:agent/… のまま',
      },
      async () => {
        // 仕様は client_id を求めない（draft-02 §5）。送られても、Agent を表す値は WAG の iss と sub から決まる。
        const form = new URLSearchParams({
          grant_type: JWT_BEARER,
          assertion: await agent.issueWag({ audience, scope: config.scope }),
          resource: config.resource,
          client_id: 'some-client',
        });
        checker.note('WAG に client_id=some-client を添えて、トークンエンドポイントに出す');
        const response = await checker.fetch(tokenEndpoint, { method: 'POST', body: form });
        const body = await response.json();
        if (response.status !== 200) throw new Error(`${response.status} ${JSON.stringify(body)}`);
        const { claims } = decodeJwt(body.access_token);
        if (claims.client_id === 'some-client') throw new Error('the access token carries the client_id that was sent');
        return `client_id=some-client を付けても 200。アクセストークンの client_id は ${claims.client_id}`;
      },
    ),
  );

  return results;
}
