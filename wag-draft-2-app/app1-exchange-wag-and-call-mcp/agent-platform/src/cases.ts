/**
 * アプリ①のケース。ふつうの設定（正常）と、WIP か Agent の設定を変えて、認可サーバーが WAG を拒否するようにしたものである。
 *
 * どのケースも、同じ流れ（ランチャーが Agent を作り、Agent が WAG を交換して MCP サーバーを呼ぶ）を一度動かす。
 * 変えるのは設定だけで、リクエストを手で組み立てることはしない。図には、その設定で実際に通った経路が出る。
 * npm run app1 <ケース> で一つを、npm run app1 all ですべてを動かす（report.ts）。
 */
import { decodeJwt, type AgentConfig, type AgentRun, type TokenResponse } from './agent.js';
import { expectTokenError, type Case } from './report.js';
import type { WipSettings } from './wip.js';

/** WIP の issuer identifier。https の URL でなければならない（draft-02 §5.1）。 */
const WIP_ISSUER = 'https://localhost:4101';
/** 認可サーバーの issuer。ランチャーに設定する値（流れの 2）。トークンエンドポイントは、Agent がメタデータから見つける。 */
const AUTHORIZATION_SERVER = { issuer: 'https://localhost:4102' };
/** リソースサーバー（MCP サーバー）。 */
const RESOURCE = 'https://localhost:4103/mcp';

/** ふつうの設定。ケースは、このうちのどれかを変える。 */
export const DEFAULTS = {
  wip: {
    issuer: WIP_ISSUER,
    authorizationServers: [AUTHORIZATION_SERVER.issuer],
    // WAG の有効期間は、Anthropic の実装例と同じく短く（45 秒）する（§5 の SHOULD）。
    lifetimeSeconds: 45,
    // 鍵はファイルに置き、次に動かしたときも同じ鍵を使う。npm run app1:servers で起動したままの認可サーバーが、キャッシュした鍵で検証できる。
    keyFile: '../../certs/app1-wip-key.pem',
  } satisfies WipSettings,
  /** ランチャーが作る Agent の nickname */
  nickname: 'Ticket triage',
  agent: { authorizationServer: AUTHORIZATION_SERVER, resource: RESOURCE, scope: 'tickets:read' } satisfies AgentConfig,
  /** Agent に仕事をさせる回数 */
  jobs: 1,
};

export interface App1Case extends Case {
  /** WIP の設定のうち、変えるもの */
  wip?: Partial<WipSettings>;
  /** ランチャーが Agent に設定する値のうち、変えるもの */
  agent?: Partial<AgentConfig>;
  /** Agent に仕事をさせる回数 */
  jobs?: number;
  /** Agent の仕事の結果を確かめる。期待どおりなら結果の説明を返し、違えば例外を投げる */
  verify(runs: AgentRun[]): string;
}

/** 最初のケース（正常）は、引数なしで動かすもの。 */
export const CASES: App1Case[] = [
  {
    id: 'normal',
    name: '正常',
    setting: 'なし（ふつうの設定で動かす）',
    expect: '200。refresh_token がなく、アクセストークンの aud は MCP サーバーだけ。MCP サーバーのツールを呼べる',
    verify([run]) {
      const { body } = expectToken(run.token);
      if ('refresh_token' in body) throw new Error('the token response has a refresh_token');
      const { claims } = decodeJwt(body.access_token);
      const aud = [claims.aud].flat();
      if (aud.length !== 1 || aud[0] !== RESOURCE) throw new Error(`aud is ${JSON.stringify(claims.aud)}`);
      if (run.tools === undefined) throw new Error('the agent did not call the tools');
      return `200。応答のキーは ${Object.keys(body).join(', ')}。aud は ${JSON.stringify(claims.aud)}。MCP サーバーの whoami は ${JSON.stringify(run.tools.whoami)}`;
    },
  },
  {
    id: 'unregistered-iss',
    name: '未登録の iss',
    setting: 'WIP の issuer を、認可サーバーに登録していない https://localhost:4109 にする（鍵も別）',
    expect: '400 invalid_grant',
    wip: { issuer: 'https://localhost:4109', keyFile: undefined },
    verify: ([run]) => expectTokenError(run.token, 'invalid_grant'),
  },
  {
    id: 'wrong-key',
    name: '署名の不一致',
    setting: 'WIP が、JWK Set に載せていない鍵で署名する（iss と kid は正しいまま）',
    expect: '400 invalid_grant',
    wip: { signWithUnpublishedKey: true },
    verify: ([run]) => expectTokenError(run.token, 'invalid_grant'),
  },
  {
    id: 'typ',
    name: 'typ 違い',
    setting: 'WIP が、WAG の typ を JWT にする',
    expect: '400 invalid_grant',
    wip: { typ: 'JWT' },
    verify: ([run]) => expectTokenError(run.token, 'invalid_grant'),
  },
  {
    id: 'aud',
    name: 'aud 違い',
    setting: 'Agent が、別の認可サーバー（https://localhost:4999）宛てに作った WAG を出す',
    expect: '400 invalid_grant',
    // WIP は、どちらの認可サーバー宛てにも WAG を発行してよい設定にする。
    wip: { authorizationServers: [AUTHORIZATION_SERVER.issuer, 'https://localhost:4999'] },
    agent: { audience: 'https://localhost:4999' },
    verify: ([run]) => expectTokenError(run.token, 'invalid_grant'),
  },
  {
    id: 'expired',
    name: '期限切れ',
    // 認可サーバーは時刻のずれを 60 秒まで許すので、それより前に切れた WAG にする。
    setting: 'WIP の時計を 165 秒遅らせる（WAG の exp が 120 秒前になる）',
    expect: '400 invalid_grant',
    wip: { clockSkewSeconds: -165 },
    verify: ([run]) => expectTokenError(run.token, 'invalid_grant'),
  },
  {
    id: 'jti-reuse',
    name: 'jti の再利用',
    setting: 'Agent が仕事を 2 回して、2 回目は 1 回目の WAG をもう一度出す',
    expect: '1 回目は 200、2 回目は 400 invalid_grant',
    agent: { reuseWag: true },
    jobs: 2,
    verify([first, second]) {
      expectToken(first.token);
      return `1 回目は 200、2 回目は ${expectTokenError(second.token, 'invalid_grant')}`;
    },
  },
  {
    id: 'resource',
    name: '許可していない resource',
    setting: 'Agent の resource を https://localhost:4103/admin にする',
    expect: '400 invalid_target',
    agent: { resource: 'https://localhost:4103/admin' },
    verify: ([run]) => expectTokenError(run.token, 'invalid_target'),
  },
  // ここからの 2 件は、仕様部分の実装（invalid_scope、client_id）を確かめるために足したもの。
  {
    id: 'scope',
    name: '（追加）許可していない scope',
    setting: 'Agent が、登録の方針が許可しない tickets:write も、WAG の scope に入れる',
    expect: '400 invalid_scope',
    agent: { scope: 'tickets:read tickets:write' },
    verify: ([run]) => expectTokenError(run.token, 'invalid_scope'),
  },
  {
    id: 'client-id',
    name: '（追加）client_id に意味を持たせない',
    // 仕様は client_id を求めない（draft-02 §5）。送られても、Agent を表す値は WAG の iss と sub から決まる。
    setting: 'Agent が、トークンリクエストに client_id=some-client を付ける',
    expect: '200。アクセストークンの client_id は acme-platform:agent/… のまま',
    agent: { clientId: 'some-client' },
    verify([run]) {
      const { claims } = decodeJwt(expectToken(run.token).body.access_token);
      if (claims.client_id === 'some-client') throw new Error('the access token carries the client_id that was sent');
      return `client_id=some-client を付けても 200。アクセストークンの client_id は ${claims.client_id}`;
    },
  },
];

/** トークンエンドポイントが、アクセストークンを発行した（200）ことを確かめる。 */
function expectToken(response: TokenResponse): TokenResponse {
  if (response.status !== 200) throw new Error(`expected 200, got ${response.status} ${JSON.stringify(response.body)}`);
  return response;
}
