/**
 * アプリ①の「確かめること」。どれも、認可サーバーのトークンエンドポイントがどう答えるかを見る。
 *
 * 書き換えた WAG は、WIP の `forChecks` で組み立てて署名する。
 * 本来の WIP は、ランタイムに発行関数しか渡さないので、こうした WAG は作れない。
 */
import { SignJWT, generateKeyPair } from 'jose';
import { JWT_BEARER, decodeJwt, discoverAuthorizationServer, exchangeWag, runAgent, type AgentConfig } from './agent.js';
import type { LaunchedAgent } from './launcher.js';
import { check, expectTokenError, type CheckResult } from './report.js';
import { createWorkloadIdentityProvider, type WagParts, type WorkloadIdentityProvider } from './wip.js';

export async function runChecks(options: {
  wip: WorkloadIdentityProvider;
  agent: LaunchedAgent;
  config: AgentConfig;
}): Promise<CheckResult[]> {
  const { wip, agent, config } = options;
  const audience = config.authorizationServer.issuer;
  const { tokenEndpoint } = await discoverAuthorizationServer(audience);
  const exchange = (assertion: string, resource = config.resource) => exchangeWag(tokenEndpoint, { assertion, resource });
  /** この Agent に正しく発行される WAG と同じヘッダーとクレーム。書き換えてから署名する。 */
  const parts = (): WagParts => wip.forChecks.build(agent, { audience, scope: config.scope });
  const results: CheckResult[] = [];

  results.push(
    await check('正常: 交換して RS を呼べる。トークン応答に refresh_token がない。アクセストークンの aud が RS', async () => {
      const { token, whoami } = await runAgent(agent, config);
      if ('refresh_token' in token.body) throw new Error('the token response has a refresh_token');
      const { claims } = decodeJwt(token.body.access_token);
      const aud = [claims.aud].flat();
      if (aud.length !== 1 || aud[0] !== config.resource) throw new Error(`aud is ${JSON.stringify(claims.aud)}`);
      return `200。応答のキーは ${Object.keys(token.body).join(', ')}。aud は ${JSON.stringify(claims.aud)}。RS の whoami は ${JSON.stringify(whoami)}`;
    }),
  );

  results.push(
    await check('未登録の iss: invalid_grant', async () => {
      // 認可サーバーに登録していない WIP（別の issuer と別の鍵）が、同じ形で発行した WAG。
      const unregistered = await createWorkloadIdentityProvider({
        issuer: 'https://localhost:4109',
        authorizationServers: [audience],
        lifetimeSeconds: 45,
      });
      return expectTokenError(await exchange(await unregistered.issueWag(agent, { audience })), 'invalid_grant');
    }),
  );

  results.push(
    await check('署名の不一致: invalid_grant', async () => {
      // 登録した WIP と同じ iss と kid を名乗り、別の鍵で署名した WAG。
      const { privateKey } = await generateKeyPair('ES256');
      const { header, claims } = parts();
      return expectTokenError(await exchange(await new SignJWT(claims).setProtectedHeader(header).sign(privateKey)), 'invalid_grant');
    }),
  );

  results.push(
    await check('typ 違い: invalid_grant', async () => {
      const wag = parts();
      wag.header.typ = 'JWT';
      return expectTokenError(await exchange(await wip.forChecks.sign(wag)), 'invalid_grant');
    }),
  );

  results.push(
    await check('aud 違い: invalid_grant', async () => {
      const wag = parts();
      wag.claims.aud = 'https://localhost:4999';
      return expectTokenError(await exchange(await wip.forChecks.sign(wag)), 'invalid_grant');
    }),
  );

  results.push(
    await check('期限切れ: invalid_grant', async () => {
      // 認可サーバーは時刻のずれを 60 秒まで許すので、それより前に切れた WAG にする。
      const wag = parts();
      const now = Math.floor(Date.now() / 1000);
      wag.claims.iat = now - 165;
      wag.claims.exp = now - 120;
      return expectTokenError(await exchange(await wip.forChecks.sign(wag)), 'invalid_grant');
    }),
  );

  results.push(
    await check('jti の再利用: invalid_grant', async () => {
      const wag = await agent.issueWag({ audience, scope: config.scope });
      const first = await exchange(wag);
      if (first.status !== 200) throw new Error(`the first presentation answered ${first.status}`);
      return `1 回目は 200、2 回目は ${expectTokenError(await exchange(wag), 'invalid_grant')}`;
    }),
  );

  results.push(
    await check('許可していない resource: invalid_target', async () => {
      const wag = await agent.issueWag({ audience, scope: config.scope });
      return expectTokenError(await exchange(wag, 'https://localhost:4103/admin'), 'invalid_target');
    }),
  );

  // ここからは、「確かめること」に加えて、仕様部分の実装（invalid_scope、client_id）を確かめる。
  results.push(
    await check('（追加）許可していない scope: invalid_scope', async () => {
      // 登録の方針が許可するのは tickets:read だけなので、tickets:write も主張した WAG は拒否される。
      const wag = parts();
      wag.claims.scope = 'tickets:read tickets:write';
      return expectTokenError(await exchange(await wip.forChecks.sign(wag)), 'invalid_scope');
    }),
  );

  results.push(
    await check('（追加）client_id に意味を持たせない: 送っても無視して発行する', async () => {
      // 仕様は client_id を求めない（draft-02 §5）。送られても、Agent を表す値は WAG の iss と sub から決まる。
      const form = new URLSearchParams({
        grant_type: JWT_BEARER,
        assertion: await agent.issueWag({ audience, scope: config.scope }),
        resource: config.resource,
        client_id: 'some-client',
      });
      const response = await fetch(tokenEndpoint, { method: 'POST', body: form });
      const body = await response.json();
      if (response.status !== 200) throw new Error(`${response.status} ${JSON.stringify(body)}`);
      const { claims } = decodeJwt(body.access_token);
      if (claims.client_id === 'some-client') throw new Error('the access token carries the client_id that was sent');
      return `client_id=some-client を付けても 200。アクセストークンの client_id は ${claims.client_id}`;
    }),
  );

  return results;
}
