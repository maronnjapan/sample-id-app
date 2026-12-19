/**
 * アプリ②のケース。どれも、Agent がツールを呼ぶ流れを一度動かし、アクセストークンをどう取り直すかを見る。
 *
 * 変えるのは、Agent の設定と、ツールを呼ぶ時刻だけで、リクエストを手で組み立てることはしない。図には、その設定で実際に通った経路が出る。
 * npm run app2 <ケース> で一つを、npm run app2 all ですべてを動かす（report.ts）。
 */
import type { AgentEvent, WagMcpClientOptions } from './agent.js';
import { expectTokenError, type Case } from './report.js';

const WIP_ISSUER = 'https://localhost:4201';
/** ランチャーに設定する認可サーバー。Agent は、見つけた認可サーバーがこれかどうかを確かめる。 */
const AUTHORIZATION_SERVER = { issuer: 'https://localhost:4202' };
/** Agent が最初に知っている、MCP サーバーの URL。 */
const RESOURCE = 'https://localhost:4203/mcp';
/** WAG の有効期間（秒）。期限切れを短い時間で見られるよう、アプリ①より短くした。 */
const WAG_LIFETIME_SECONDS = 10;
/** 認可サーバーが許す時刻のずれ（秒）。生成物の WAG_DRAFT_02_CLOCK_SKEW_SEC と同じ値。 */
const AUTHORIZATION_SERVER_CLOCK_SKEW = 60;

/** ふつうの設定。ケースは、このうちのどれかを変える。 */
export const DEFAULTS = {
  wip: {
    issuer: WIP_ISSUER,
    authorizationServers: [AUTHORIZATION_SERVER.issuer],
    lifetimeSeconds: WAG_LIFETIME_SECONDS,
    // 鍵はファイルに置き、次に動かしたときも同じ鍵を使う。npm run app2:servers で起動したままの認可サーバーが、キャッシュした鍵で検証できる。
    keyFile: '../../certs/app2-wip-key.pem',
  },
  /** ランチャーが作る Agent の nickname */
  nickname: 'Ticket triage',
  agent: {
    resource: RESOURCE,
    trustedAuthorizationServers: [AUTHORIZATION_SERVER.issuer],
    renewBeforeExpirySeconds: 2,
  } satisfies WagMcpClientOptions,
};

/** Agent の仕事で起きたこと。 */
export interface Outcome {
  /** 1 回目の呼び出しで、Agent に起きたこと */
  first: AgentEvent[];
  /** 2 回目の呼び出しで、Agent に起きたこと（もう一度呼んだときだけ） */
  second?: AgentEvent[];
  /** 呼び出しが失敗したときの理由 */
  error?: string;
}

export interface App2Case extends Case {
  /** Agent の設定のうち、変えるもの */
  agent?: Partial<WagMcpClientOptions>;
  /** 1 回目のあと、アクセストークンの残りがこの秒数になったら、もう一度ツールを呼ぶ。負の値なら、期限を過ぎてから */
  callAgainAtRemainingSeconds?: number;
  /** Agent が前もって WAG を作っておき、この秒数がたってから、最初の交換に使う */
  staleWagSeconds?: number;
  /** Agent の仕事で起きたことを確かめる。期待どおりなら結果の説明を返し、違えば例外を投げる */
  verify(outcome: Outcome): string;
}

/** 認可サーバーが WAG を拒否するのは、exp から 60 秒を過ぎてから。WAG を作ってから、これだけたてば拒否される。 */
const STALE_WAG_SECONDS = WAG_LIFETIME_SECONDS + AUTHORIZATION_SERVER_CLOCK_SKEW + 1;

/** 最初のケース（初回）は、引数なしで動かすもの。 */
export const CASES: App2Case[] = [
  {
    id: 'normal',
    name: '初回',
    setting: 'なし（ふつうの設定で動かす。Agent は、トークンを持たずにツールを呼ぶ）',
    expect: '401（error なし、resource_metadata あり）→ その URL から認可サーバーを見つける → 交換 → 再試行で 200',
    verify({ first, error }) {
      expect(error === undefined, `the call failed: ${error}`);
      const [unauthorized, discovered, renewed, retried] = first;
      // 401 の WWW-Authenticate は、error を付けず、resource_metadata で保護リソースメタデータを案内する（RFC 6750 §3.1、RFC 9728 §5.1）。
      expect(
        unauthorized?.type === 'unauthorized' &&
          unauthorized.challenge.error === undefined &&
          unauthorized.challenge.resource_metadata !== undefined,
        `the first event is ${JSON.stringify(unauthorized)}`,
      );
      // Agent は、401 が案内した URL から保護リソースメタデータを取る。
      expect(
        unauthorized?.type === 'unauthorized' &&
          discovered?.type === 'discovered' &&
          discovered.resourceMetadata === unauthorized.challenge.resource_metadata,
        `the second event is ${JSON.stringify(discovered)}`,
      );
      expect(renewed?.type === 'renewed' && renewed.reason === 'after-401', `the third event is ${JSON.stringify(renewed)}`);
      expect(retried?.type === 'retried' && retried.status === 200, `the fourth event is ${JSON.stringify(retried)}`);
      return first.map(summarize).join(' → ');
    },
  },
  {
    id: 'token-expired',
    name: 'アクセストークン切れ',
    setting: 'Agent が、期限の前に作り直さない。アクセストークンが切れた 1 秒後に、もう一度ツールを呼ぶ',
    expect: '2 回目は 401（invalid_token）→ 見つけ直さずに交換 → 再試行で 200',
    agent: { renewBeforeExpirySeconds: 0 },
    callAgainAtRemainingSeconds: -1,
    verify({ second = [], error }) {
      expect(error === undefined, `the call failed: ${error}`);
      const [unauthorized, renewed, retried] = second;
      expect(
        unauthorized?.type === 'unauthorized' && unauthorized.challenge.error === 'invalid_token',
        `the first event is ${JSON.stringify(unauthorized)}`,
      );
      expect(!second.some((event) => event.type === 'discovered'), 'the agent discovered the authorization server again');
      expect(renewed?.type === 'renewed' && renewed.reason === 'after-401', `the second event is ${JSON.stringify(renewed)}`);
      expect(retried?.type === 'retried' && retried.status === 200, `the third event is ${JSON.stringify(retried)}`);
      return `期限の 1 秒後に呼んだ: ${second.map(summarize).join(' → ')}`;
    },
  },
  {
    id: 'renew-before-expiry',
    name: '期限前の作り直し',
    setting: 'アクセストークンの残りが 1.5 秒のときに、もう一度ツールを呼ぶ（Agent は、残りが 2 秒を切ったら作り直す）',
    expect: '2 回目は、呼ぶ前に作り直し、401 が出ない',
    callAgainAtRemainingSeconds: 1.5,
    verify({ second = [], error }) {
      expect(error === undefined, `the call failed: ${error}`);
      expect(!second.some((event) => event.type === 'unauthorized'), `the agent received a 401: ${JSON.stringify(second)}`);
      expect(second[0]?.type === 'renewed' && second[0].reason === 'before-expiry', `the events are ${JSON.stringify(second)}`);
      return `残りが 2 秒を切ってから呼んだ: ${second.map(summarize).join(' → ')}（401 なし）`;
    },
  },
  {
    id: 'wag-expired',
    name: 'WAG 切れ',
    // WAG の有効期間は 10 秒だが、認可サーバーは時刻のずれを 60 秒まで許すので、10 + 60 + 1 秒待つ。
    setting: `Agent が前もって作った WAG を、作ってから ${STALE_WAG_SECONDS} 秒後に、最初の交換に使う`,
    expect: '400 invalid_grant',
    staleWagSeconds: STALE_WAG_SECONDS,
    verify({ first, error }) {
      const refused = first.find((event) => event.type === 'refused');
      if (refused?.type !== 'refused') throw new Error(`the token endpoint did not refuse: ${JSON.stringify(first)}`);
      expect(error !== undefined, 'the call succeeded');
      return `作ってから ${STALE_WAG_SECONDS} 秒後に交換した: ${expectTokenError(refused.response, 'invalid_grant')}`;
    },
  },
];

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

/** 起きたことを、短い語にする。 */
function summarize(event: AgentEvent): string {
  switch (event.type) {
    case 'unauthorized':
      return `401${event.challenge.error === undefined ? '（error なし）' : `（${event.challenge.error}）`}`;
    case 'discovered':
      return `AS を発見（${event.authorizationServer}）`;
    case 'renewed':
      return event.reason === 'after-401' ? 'WAG を作って交換' : '期限前に WAG を作って交換';
    case 'refused':
      return `交換を断られた（${event.response.status} ${event.response.body.error}）`;
    case 'retried':
      return `再試行 ${event.status}`;
  }
}
