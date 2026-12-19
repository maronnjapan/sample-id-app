/**
 * Workload Identity Provider（WIP）と、WAG の発行関数（draft-02 §2、§5、§5.1、§6.1）。
 *
 * プラットフォームの一部で、Agent のランタイムから呼ばれる関数として WAG を発行する。
 * 署名鍵（ES256）は WIP だけが使う（certs/ の PEM から読み、このモジュールの中に持つ）。Agent には渡さない。
 * 公開鍵は、issuer の URL 配下で、openid-configuration と JWK Set として公開する。
 */
import { randomUUID } from 'node:crypto';
import { summarizeJwt, type Party } from '@wag-sample/trace';
import { Hono } from 'hono';
import { SignJWT, generateKeyPair, type JWTPayload } from 'jose';
import { loadSigningKey } from './signing-key.js';
import { agentParty, tracer } from './trace.js';

/** WAG の JOSE ヘッダーの typ（§5.1 の MUST）。この WIP は、ほかの種類の JWT にこの値を使わない。 */
export const WAG_TYP = 'oauth-wag+jwt';

/** WIP が WAG に書く、Agent についての値。ランチャーが Agent を作るときに決める。 */
export interface AgentIdentity {
  /** Agent Identifier（§4）。ランチャーが割り当て、別の Agent に使い回さない */
  sub: string;
  /** 表示のためだけの名前（§5.1）。認可の判断には使われない（§10） */
  nickname?: string;
}

/** ランタイムが発行関数に渡す要求。 */
export interface WagRequest {
  /** 宛先の認可サーバーの issuer identifier。WAG の aud になる（§5.1） */
  audience: string;
  /** この要求で主張するスコープ（§5.1 の scope。任意） */
  scope?: string;
}

/** WAG の JOSE ヘッダーとクレーム。 */
interface WagParts {
  header: { typ: string; alg: string; kid: string };
  claims: JWTPayload;
}

/**
 * WIP の設定。
 *
 * typ、signWithUnpublishedKey、clockSkewSeconds は、誤った設定の WIP が出した WAG を、認可サーバーが拒否するケース（cases.ts）を動かすためだけにある。
 */
export interface WipSettings {
  /** この WIP の issuer identifier。https の URL（§5.1） */
  issuer: string;
  /** WAG を発行してよい認可サーバーの issuer identifier。ランチャーに設定する */
  authorizationServers: readonly string[];
  /** WAG の有効期間（秒）。短くする（§5 の SHOULD） */
  lifetimeSeconds: number;
  /** 署名鍵を置くファイル。次に起動したときも同じ鍵を使う（signing-key.ts）。省略すると、鍵はメモリーにだけある */
  keyFile?: string;
  /** WAG の JOSE ヘッダーの typ。省略すると oauth-wag+jwt（§5.1 の MUST） */
  typ?: string;
  /** JWK Set に載せていない鍵で署名する。ヘッダーの kid は、載せている鍵のままにする（鍵を入れ替えて、JWK Set を更新し忘れた WIP） */
  signWithUnpublishedKey?: boolean;
  /** WIP の時計のずれ（秒）。負の値なら遅れている。WAG の iat と exp が、その分ずれる */
  clockSkewSeconds?: number;
}

export interface WorkloadIdentityProvider {
  issuer: string;
  jwksUri: string;
  /** issuer の URL 配下で公開するもの（openid-configuration と JWK Set）。 */
  routes: Hono;
  /** WAG の発行関数。ランチャーが、Agent ごとにその Agent の値を束縛してランタイムに渡す。 */
  issueWag(agent: AgentIdentity, request: WagRequest): Promise<string>;
}

/**
 * WIP を作る。
 *
 * 署名用の鍵の組（ES256）を作り（流れの 1）、WAG を発行してよい認可サーバー（流れの 2）を覚える。
 */
export async function createWorkloadIdentityProvider(
  options: WipSettings & {
    /** 動きの記録での列と名前（trace.ts） */
    party: Party;
  },
): Promise<WorkloadIdentityProvider> {
  const { issuer, authorizationServers, lifetimeSeconds, typ = WAG_TYP, clockSkewSeconds = 0 } = options;
  const wip = tracer.as(options.party);

  // 流れの 1：署名用の鍵の組を作る（ファイルがあれば、前に作った鍵を読む）。
  const { privateKey, publicJwk, kid, origin } = await loadSigningKey({ alg: 'ES256', file: options.keyFile });
  const jwks = { keys: [publicJwk] };
  const jwksUri = `${issuer}/jwks.json`;
  wip.note(`署名鍵（ES256）を${origin}。kid は ${kid}`);
  wip.note(`WAG を発行してよい認可サーバー: ${authorizationServers.join('、')}。WAG の有効期間は ${lifetimeSeconds} 秒`);

  // 誤った設定（WipSettings）。どれも、認可サーバーに WAG を拒否させるためのもの。
  const signingKey = options.signWithUnpublishedKey ? (await generateKeyPair('ES256')).privateKey : privateKey;
  if (options.signWithUnpublishedKey) wip.note(`署名には、JWK Set に載せていない別の鍵を使う（ヘッダーの kid は ${kid} のまま）`);
  if (typ !== WAG_TYP) wip.note(`WAG の typ を ${typ} にする（正しくは ${WAG_TYP}）`);
  if (clockSkewSeconds !== 0) {
    wip.note(`WIP の時計が ${Math.abs(clockSkewSeconds)} 秒${clockSkewSeconds < 0 ? '遅れて' : '進んで'}いる。WAG の iat と exp も、その分ずれる`);
  }

  // issuer の URL 配下で、メタデータと公開鍵を公開する（§6.1）。
  // 認可サーバーは、登録した jwks_uri から鍵を取る。鍵を入れ替えても、認可サーバーの管理者の作業は要らない（§6.1 の SHOULD）。
  const routes = new Hono();
  // 受けたリクエストと応答を記録する（動きを見るためだけ）。
  routes.use(tracer.middleware(options.party));
  routes.get('/.well-known/openid-configuration', (c) => c.json({ issuer, jwks_uri: jwksUri }));
  routes.get('/jwks.json', (c) => c.json(jwks));

  function build(agent: AgentIdentity, request: WagRequest): WagParts {
    const now = Math.floor(Date.now() / 1000) + clockSkewSeconds;
    return {
      header: { typ, alg: 'ES256', kid },
      claims: {
        iss: issuer,
        sub: agent.sub,
        // aud は、宛先の認可サーバーの issuer identifier を一つだけ入れる（§5.1）。
        aud: request.audience,
        iat: now,
        exp: now + lifetimeSeconds,
        // WAG ごとに違う値にする。認可サーバーは、この値で同じ WAG の再提示を見分けられる。
        jti: randomUUID(),
        ...(agent.nickname === undefined ? {} : { nickname: agent.nickname }),
        ...(request.scope === undefined ? {} : { scope: request.scope }),
      },
    };
  }

  function sign({ header, claims }: WagParts): Promise<string> {
    return new SignJWT(claims).setProtectedHeader(header).sign(signingKey);
  }

  return {
    issuer,
    jwksUri,
    routes,
    issueWag(agent, request) {
      // Agent のランタイムから発行関数への呼び出しとして記録する。
      return tracer.call(
        agentParty(agent),
        options.party,
        'WAG の発行関数を呼ぶ',
        async () => {
          // ランチャーに設定した認可サーバーにだけ発行する（流れの 2）。
          if (!authorizationServers.includes(request.audience)) {
            wip.note(`${request.audience} は、WAG を発行してよい認可サーバーではないので、発行しない`);
            throw new Error(`The platform does not issue a WAG for ${request.audience}`);
          }
          const parts = build(agent, request);
          const wag = await sign(parts);
          wip.note(`WAG に署名した: ${summarizeJwt(parts)}`);
          return wag;
        },
        { args: request, describe: () => 'WAG' },
      );
    },
  };
}
