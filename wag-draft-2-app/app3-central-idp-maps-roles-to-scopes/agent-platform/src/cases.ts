/**
 * アプリ③のケース。どれも、ランチャーが Agent を一つ作り、Agent が MCP サーバー X と Y を順に呼ぶ流れを一度動かす。
 *
 * 変えるのは、Agent を作るプラットフォームとロール、WIP と Agent の設定、中央 IdP の管理者の作業だけで、リクエストを手で組み立てることはしない。
 * 図には、その設定で実際に通った経路が出る。
 * npm run app3 <ケース> で一つを、npm run app3 all ですべてを動かす（report.ts）。
 */
import type { AgentEvent, ToolCall } from './agent.js';
import { expectTokenError, type Case } from './report.js';
import type { WipSettings } from './wip.js';

const ACME_WIP = 'https://localhost:4301';
const GLOBEX_WIP = 'https://localhost:4305';
/** ランチャーに設定する認可サーバー（中央 IdP）と、管理者の API に付けるトークン。 */
export const CENTRAL_IDP = { issuer: 'https://localhost:4302', adminToken: 'local-admin-token' };
/** Agent が最初に知っている、MCP サーバーの URL。 */
export const MCP = { x: 'https://localhost:4303/mcp', y: 'https://localhost:4304/mcp' };
export type McpServer = keyof typeof MCP;

/** プラットフォーム。それぞれが自分の WIP（issuer と鍵）とランチャーを持つ。`lane` は、動きの記録で WIP を置く列（trace.ts）。 */
export const PLATFORMS = {
  acme: {
    name: 'Acme',
    lane: 'wip',
    // 鍵はファイルに置き、次に動かしたときも同じ鍵を使う。npm run app3:servers で起動したままの中央 IdP が、キャッシュした鍵で検証できる。
    wip: { issuer: ACME_WIP, authorizationServers: [CENTRAL_IDP.issuer], lifetimeSeconds: 45, keyFile: '../../certs/app3-acme-wip-key.pem' },
  },
  globex: {
    name: 'Globex',
    lane: 'wip-globex',
    wip: { issuer: GLOBEX_WIP, authorizationServers: [CENTRAL_IDP.issuer], lifetimeSeconds: 45, keyFile: '../../certs/app3-globex-wip-key.pem' },
  },
} satisfies Record<string, { name: string; lane: string; wip: WipSettings }>;

/** ふつうの設定。ケースは、このうちのどれかを変える。 */
export const DEFAULTS = {
  platform: 'acme' as keyof typeof PLATFORMS,
  nickname: 'Database Migration helper',
  /** Agent のロール。ロールの値の意味は、Agent を作るプラットフォーム（ここでは Acme）が決める */
  roles: ['databases-team'],
  agent: { trustedAuthorizationServers: [CENTRAL_IDP.issuer], renewBeforeExpirySeconds: 5 },
};

/** MCP サーバーごとに、Agent に起きたこと。 */
export interface ServerOutcome {
  server: McpServer;
  events: AgentEvent[];
  /** 呼べたツールの結果。ツールの名前ごと */
  results: Record<string, any>;
  /** batch を送ったときの応答 */
  batch?: { status: number; challenge: string | null };
  /** 呼べなかったときの理由。そこで、この MCP サーバーの仕事をやめる */
  error?: string;
}

/** Agent の仕事で起きたこと。 */
export interface Outcome {
  /** 呼んだ MCP サーバーの順に */
  servers: ServerOutcome[];
  /** 中央 IdP の管理者が読んだ、この Agent の判定の記録 */
  decisions?: Record<string, any>[];
}

export interface App3Case extends Case {
  /** Agent を作るプラットフォーム */
  platform?: keyof typeof PLATFORMS;
  /** WIP の設定のうち、変えるもの */
  wip?: Partial<WipSettings>;
  nickname?: string;
  /** ランチャーが Agent に設定するロール */
  roles?: string[];
  /** 中央 IdP の管理者が、Agent を作ったあとに入れる (iss, sub) の個別設定。MCP サーバーごとに、許可する scope を書く */
  permissions?: Partial<Record<McpServer, string[]>>;
  /** Agent が呼ぶ MCP サーバーとツール。この順に呼ぶ。batch は、ツールを呼んだあとに、配列に入れて送る */
  calls: { server: McpServer; tools: ToolCall[]; batch?: ToolCall[] }[];
  /** Agent の動きのうち、変えるもの */
  agent?: {
    /** WAG で主張する scope */
    wagScope?: string;
    /** トークンリクエストの scope */
    requestScope?: string;
    /** 前の MCP サーバーのために作った WAG を、次の MCP サーバーにも出す */
    reuseWag?: boolean;
    /** 前の MCP サーバー向けのアクセストークンを、次の MCP サーバーにも付ける */
    shareToken?: boolean;
  };
  /** 最後に、中央 IdP の管理者が判定の記録を読む */
  readDecisions?: boolean;
  /** Agent の仕事で起きたことを確かめる。期待どおりなら結果の説明を返し、違えば例外を投げる */
  verify(outcome: Outcome): string;
}

const whoami: ToolCall = { name: 'whoami' };
const closeTicket: ToolCall = { name: 'close_ticket', arguments: { ticket: 'DB-1' } };
const searchLogs: ToolCall = { name: 'search_logs', arguments: { service: 'orders-db' } };

/** 最初のケース（正常）は、引数なしで動かすもの。 */
export const CASES: App3Case[] = [
  {
    id: 'normal',
    name: '正常',
    setting: 'なし（ふつうの設定で動かす。Acme のロール databases-team の Agent が、X と Y を呼ぶ）',
    expect: 'X は tickets:read comments:write、Y は logs:read logs:write で、どのツールも呼べる。Y では中央 IdP のメタデータを取り直さない',
    calls: [
      { server: 'x', tools: [whoami, { name: 'list_tickets' }, { name: 'add_comment', arguments: { ticket: 'DB-1', text: 'The migration plan is ready.' } }] },
      { server: 'y', tools: [whoami, searchLogs] },
    ],
    verify(outcome) {
      const x = grantedScope(outcome, 'x');
      const y = grantedScope(outcome, 'y');
      expect(x === 'tickets:read comments:write', `X: the scope is ${x}`);
      expect(y === 'logs:read logs:write', `Y: the scope is ${y}`);
      const events = serverOutcome(outcome, 'y').events;
      expect(events.some((event) => event.type === 'reused'), 'Y: the agent discovered the authorization server again');
      return `X は scope「${x}」で whoami、list_tickets、add_comment を、Y は scope「${y}」で whoami、search_logs を呼べた。Y では中央 IdP のメタデータを取り直さなかった`;
    },
  },
  {
    id: 'close-ticket',
    name: '変換表で許可した scope だけが入る',
    setting: 'Agent が、X で whoami のあとに close_ticket（tickets:write が要る）を呼ぶ',
    expect: 'WAG は X の scopes_supported の 3 つを主張するが、アクセストークンの scope は tickets:read comments:write。close_ticket は 403 insufficient_scope',
    calls: [{ server: 'x', tools: [whoami, closeTicket] }],
    verify(outcome) {
      const x = serverOutcome(outcome, 'x');
      const scope = x.results.whoami?.scope;
      expect(scope === 'tickets:read comments:write', `the scope is ${scope}`);
      const forbidden = x.events.find((event) => event.type === 'forbidden');
      expect(
        forbidden?.type === 'forbidden' && forbidden.challenge.error === 'insufficient_scope' && x.error !== undefined,
        'close_ticket was not refused with insufficient_scope',
      );
      return `アクセストークンの scope は「${scope}」。close_ticket（tickets:write）は 403 insufficient_scope`;
    },
  },
  {
    id: 'agent-permissions',
    name: '個別設定が変換表より先に効く',
    setting: '中央 IdP の管理者が、Agent に「X で tickets:read tickets:write」の個別設定を入れる。Agent は X で whoami と close_ticket を、Y で whoami を呼ぶ',
    expect: 'X は個別設定どおり tickets:read tickets:write で、close_ticket も呼べる。Y は 400 invalid_target（変換表は見ない）',
    // 変換表なら、databases-team は X で tickets:read comments:write、Y で logs:read logs:write を得る。
    permissions: { x: ['tickets:read', 'tickets:write'] },
    calls: [
      { server: 'x', tools: [whoami, closeTicket] },
      { server: 'y', tools: [whoami] },
    ],
    verify(outcome) {
      const scope = grantedScope(outcome, 'x');
      expect(scope === 'tickets:read tickets:write', `X: the scope is ${scope}`);
      return `X は scope「${scope}」で close_ticket も呼べた。Y は ${refusedWith(outcome, 'y', 'invalid_target')}`;
    },
  },
  {
    id: 'unregistered-issuer',
    name: '未登録の issuer',
    setting: 'Acme の WIP の issuer を、中央 IdP に登録していない https://localhost:4309 にする（鍵も別）',
    expect: 'X で 400 invalid_grant',
    wip: { issuer: 'https://localhost:4309', keyFile: undefined },
    calls: [{ server: 'x', tools: [whoami] }],
    verify: (outcome) => `X で ${refusedWith(outcome, 'x', 'invalid_grant')}`,
  },
  {
    id: 'expired',
    name: '期限切れ',
    // 中央 IdP は時刻のずれを 60 秒まで許すので、それより前に切れた WAG にする。
    setting: 'Acme の WIP の時計を 165 秒遅らせる（WAG の exp が 120 秒前になる）',
    expect: 'X で 400 invalid_grant',
    wip: { clockSkewSeconds: -165 },
    calls: [{ server: 'x', tools: [whoami] }],
    verify: (outcome) => `X で ${refusedWith(outcome, 'x', 'invalid_grant')}`,
  },
  {
    id: 'jti-reuse',
    name: 'jti の再利用',
    setting: 'Agent が、X のために作った WAG を、Y の交換にも使う',
    expect: 'X は 200、Y は 400 invalid_grant',
    agent: { reuseWag: true },
    calls: [
      { server: 'x', tools: [whoami] },
      { server: 'y', tools: [whoami] },
    ],
    verify: (outcome) =>
      `X は 200（scope「${grantedScope(outcome, 'x')}」）、同じ WAG を出した Y は ${refusedWith(outcome, 'y', 'invalid_grant')}`,
  },
  {
    id: 'frontend-team',
    name: '許可のない resource',
    // frontend-team は、変換表で X にしか対応づけていない。
    setting: 'ランチャーが、ロール frontend-team の Agent を作る。Agent は X と Y を呼ぶ',
    expect: 'X は 200（tickets:read）、Y は 400 invalid_target',
    nickname: 'Frontend helper',
    roles: ['frontend-team'],
    calls: [
      { server: 'x', tools: [whoami] },
      { server: 'y', tools: [whoami] },
    ],
    verify(outcome) {
      const scope = grantedScope(outcome, 'x');
      expect(scope === 'tickets:read', `X: the scope is ${scope}`);
      return `X は 200（scope「${scope}」）、Y は ${refusedWith(outcome, 'y', 'invalid_target')}`;
    },
  },
  {
    id: 'marketing',
    name: '表にないロール値',
    setting: 'ランチャーが、ロール marketing（変換表にない）の Agent を作る',
    expect: 'X で 400 invalid_target',
    nickname: 'Marketing helper',
    roles: ['marketing'],
    calls: [{ server: 'x', tools: [whoami] }],
    verify: (outcome) => `X で ${refusedWith(outcome, 'x', 'invalid_target')}`,
  },
  {
    id: 'globex',
    name: '別の issuer が出した同名ロール',
    // Globex の変換表には auditors（Y で logs:read）しかない。Acme の表にある databases-team を名乗っても、同じ意味とはみなさない。
    setting: 'Globex のランチャーが、ロール databases-team と auditors の Agent を作る。Agent は X と Y を呼ぶ',
    expect: 'X は 400 invalid_target（Globex の変換表に databases-team はない）。Y は auditors で 200（logs:read）',
    platform: 'globex',
    nickname: 'Globex helper',
    roles: ['databases-team', 'auditors'],
    calls: [
      { server: 'x', tools: [whoami] },
      { server: 'y', tools: [whoami, searchLogs] },
    ],
    verify(outcome) {
      const refused = refusedWith(outcome, 'x', 'invalid_target');
      const scope = grantedScope(outcome, 'y');
      expect(scope === 'logs:read', `Y: the scope is ${scope}`);
      return `X は ${refused}。Y は 200（scope「${scope}」）`;
    },
  },
  {
    id: 'token-mixing',
    name: 'X 向けのトークンを Y で使う',
    setting: 'Agent が、X 向けのアクセストークンを、Y にも付ける',
    expect: 'Y は 401 invalid_token。Agent は Y 向けのアクセストークンを取り直し、再試行で 200',
    agent: { shareToken: true },
    calls: [
      { server: 'x', tools: [whoami] },
      { server: 'y', tools: [whoami] },
    ],
    verify(outcome) {
      const y = serverOutcome(outcome, 'y');
      const [unauthorized] = y.events;
      expect(
        unauthorized?.type === 'unauthorized' && unauthorized.challenge.error === 'invalid_token',
        `Y: the first event is ${JSON.stringify(unauthorized)}`,
      );
      const scope = grantedScope(outcome, 'y');
      return `Y は 401 invalid_token（X 向けのトークン）。Y 向けに取り直した scope「${scope}」のトークンで、再試行は 200`;
    },
  },
  // ここからの 2 つは、仕様部分の実装（invalid_scope、batch）を確かめるために足したもの。
  {
    id: 'unasserted-scope',
    name: '（追加）WAG が主張していない scope を求める',
    // 変換表は comments:write も許可するが、WIP が主張していない scope は出さない（draft-02 §5.1）。
    setting: 'Agent が、WAG では tickets:read だけを主張し、トークンリクエストで tickets:read comments:write を求める',
    expect: 'X で 400 invalid_scope',
    agent: { wagScope: 'tickets:read', requestScope: 'tickets:read comments:write' },
    calls: [{ server: 'x', tools: [whoami] }],
    verify: (outcome) => `X で ${refusedWith(outcome, 'x', 'invalid_scope')}`,
  },
  {
    id: 'batch',
    name: '（追加）batch で scope の確認を素通りしない',
    setting: 'ロール frontend-team（X は tickets:read だけ）の Agent が、X で whoami のあと、close_ticket の tools/call を配列（JSON-RPC の batch）に入れて送る',
    expect: '403 insufficient_scope',
    nickname: 'Frontend helper',
    roles: ['frontend-team'],
    calls: [{ server: 'x', tools: [whoami], batch: [closeTicket] }],
    verify(outcome) {
      const x = serverOutcome(outcome, 'x');
      const scope = grantedScope(outcome, 'x');
      const challenge = x.batch?.challenge ?? '';
      expect(x.batch?.status === 403 && challenge.includes('error="insufficient_scope"'), `X answered ${JSON.stringify(x.batch)}`);
      return `scope「${scope}」のトークンで batch を送ると 403（WWW-Authenticate: ${challenge}）`;
    },
  },
  {
    id: 'decisions',
    name: '判定の記録が残る',
    setting: 'ロール frontend-team と marketing の Agent が X と Y を呼んだあと、中央 IdP の管理者が判定の記録を読む',
    expect: 'この Agent の判定が、根拠とともに残る。X は発行（変換表。marketing は無視した）、Y は拒否（invalid_target）',
    nickname: 'Frontend helper',
    roles: ['frontend-team', 'marketing'],
    calls: [
      { server: 'x', tools: [whoami] },
      { server: 'y', tools: [whoami] },
    ],
    readDecisions: true,
    verify({ decisions = [] }) {
      const x = decisions.find((decision) => decision.resource === MCP.x);
      const y = decisions.find((decision) => decision.resource === MCP.y);
      if (x === undefined || x.result !== 'granted' || x.basis?.source !== 'role-table' || !x.basis.ignoredRoles.includes('marketing')) {
        throw new Error(`X: ${JSON.stringify(x)}`);
      }
      if (y === undefined || y.result !== 'refused' || y.error !== 'invalid_target') throw new Error(`Y: ${JSON.stringify(y)}`);
      return `この Agent の判定は ${decisions.length} 件。X は${describeDecision(x)}、Y は${describeDecision(y)}`;
    },
  },
];

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function serverOutcome(outcome: Outcome, server: McpServer): ServerOutcome {
  const found = outcome.servers.find((candidate) => candidate.server === server);
  if (found === undefined) throw new Error(`the agent did not call ${server}`);
  return found;
}

/** その MCP サーバーのツールをどれも呼べたことを確かめ、アクセストークンの scope（whoami の結果）を返す。 */
function grantedScope(outcome: Outcome, server: McpServer): string {
  const found = serverOutcome(outcome, server);
  if (found.error !== undefined) throw new Error(`${server}: ${found.error}`);
  return found.results.whoami?.scope;
}

/** その MCP サーバーのためのトークンリクエストを、中央 IdP が `error` で断ったことを確かめる。 */
function refusedWith(outcome: Outcome, server: McpServer, error: string): string {
  const found = serverOutcome(outcome, server);
  const refused = found.events.find((event) => event.type === 'refused');
  if (refused?.type !== 'refused') throw new Error(`${server}: the token endpoint did not refuse (${found.error ?? 'no error'})`);
  return expectTokenError(refused.response, error);
}

/** 判定の記録を、短い文にする。 */
function describeDecision(decision: Record<string, any>): string {
  const basis = decision.basis;
  const list = (values: string[]) => (values.length === 0 ? 'なし' : values.join(' '));
  const why =
    basis?.source === 'role-table'
      ? `根拠は変換表、使ったロール ${list(basis.usedRoles)}、無視したロール ${list(basis.ignoredRoles)}`
      : basis?.source === 'agent-permissions'
        ? '根拠は (iss, sub) の個別設定'
        : '根拠なし';
  return decision.result === 'granted' ? `発行（scope ${decision.scope}。${why}）` : `拒否（${decision.error}。${why}）`;
}
