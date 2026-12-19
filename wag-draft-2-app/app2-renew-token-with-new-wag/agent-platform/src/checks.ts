/**
 * アプリ②の「確かめること」。
 *
 * どれも、Agent に起きたこと（`WagMcpClient.events`）と、認可サーバーの応答を見る。
 */
import { exchangeWag, WagMcpClient, type AgentEvent, type WagMcpClientOptions } from './agent.js';
import type { createLauncher } from './launcher.js';
import { check, expectTokenError, type CheckResult } from './report.js';
import { checker } from './trace.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 認可サーバーが許す時刻のずれ（秒）。生成物の WAG_DRAFT_02_CLOCK_SKEW_SEC と同じ値。 */
const AUTHORIZATION_SERVER_CLOCK_SKEW = 60;

export async function runChecks(options: {
  launcher: ReturnType<typeof createLauncher>;
  client: Omit<WagMcpClientOptions, 'renewBeforeExpirySeconds'>;
  authorizationServer: { issuer: string; tokenEndpoint: string };
  wagLifetimeSeconds: number;
}): Promise<CheckResult[]> {
  const { launcher, authorizationServer } = options;
  const results: CheckResult[] = [];

  // 「WAG 切れ」に使う WAG を最初に作っておき、ほかを確かめている間に時間を進める。
  checker.note('「WAG 切れ」に使う WAG を、先に作っておく。ほかの 3 件を確かめている間に、時間を進める');
  const staleWag = await launcher.launch({ nickname: 'Slow agent' }).issueWag({ audience: authorizationServer.issuer });
  const staleWagIssuedAt = Date.now();

  // 期限の前に作り直さない Agent。「初回」と「アクセストークン切れ」に使う。
  const lazy = new WagMcpClient(launcher.launch({ nickname: 'Lazy agent' }), { ...options.client, renewBeforeExpirySeconds: 0 });

  results.push(
    await check(
      '初回',
      {
        how: 'トークンを持たない Agent がツールを呼ぶ',
        expect: '401（error なし、resource_metadata あり）→ その URL から認可サーバーを見つける → 交換 → 再試行で 200',
      },
      async () => {
        await lazy.callTool('whoami');
        const [first, second, third, fourth] = lazy.events;
        // 401 の WWW-Authenticate は、error を付けず、resource_metadata で保護リソースメタデータを案内する（RFC 6750 §3.1、RFC 9728 §5.1）。
        expect(
          first?.type === 'unauthorized' && first.challenge.error === undefined && first.challenge.resource_metadata !== undefined,
          `the first event is ${JSON.stringify(first)}`,
        );
        // Agent は、401 が案内した URL から保護リソースメタデータを取る。
        expect(
          first?.type === 'unauthorized' && second?.type === 'discovered' && second.resourceMetadata === first.challenge.resource_metadata,
          `the second event is ${JSON.stringify(second)}`,
        );
        expect(third?.type === 'renewed' && third.reason === 'after-401', `the third event is ${JSON.stringify(third)}`);
        expect(fourth?.type === 'retried' && fourth.status === 200, `the fourth event is ${JSON.stringify(fourth)}`);
        return lazy.events.map(summarize).join(' → ');
      },
    ),
  );

  results.push(
    await check(
      'アクセストークン切れ',
      {
        how: '期限の前に作り直さない Agent で、期限の 1 秒後に呼ぶ',
        expect: '401（invalid_token）→ 見つけ直さずに交換 → 再試行で 200',
      },
      async () => {
        const expiresAt = lazy.tokenExpiresAt ?? 0;
        checker.note(`アクセストークンの期限の 1 秒後まで、${Math.max(0, (expiresAt + 1000 - Date.now()) / 1000).toFixed(1)} 秒待つ`);
        await sleep(Math.max(0, expiresAt + 1000 - Date.now()));
        const before = lazy.events.length;
        await lazy.callTool('whoami');
        const events = lazy.events.slice(before);
        const [first, second, third] = events;
        expect(first?.type === 'unauthorized' && first.challenge.error === 'invalid_token', `the first event is ${JSON.stringify(first)}`);
        expect(!events.some((event) => event.type === 'discovered'), 'the agent discovered the authorization server again');
        expect(second?.type === 'renewed' && second.reason === 'after-401', `the second event is ${JSON.stringify(second)}`);
        expect(third?.type === 'retried' && third.status === 200, `the third event is ${JSON.stringify(third)}`);
        return `期限の 1 秒後に呼んだ: ${events.map(summarize).join(' → ')}`;
      },
    ),
  );
  await lazy.close();

  results.push(
    await check(
      '期限前の作り直し',
      { how: '残りが 2 秒を切ったら作り直す Agent で、期限の 1.5 秒前に呼ぶ', expect: '呼ぶ前に作り直し、401 が出ない' },
      async () => {
        const eager = new WagMcpClient(launcher.launch({ nickname: 'Eager agent' }), { ...options.client, renewBeforeExpirySeconds: 2 });
        await eager.callTool('whoami');
        // 残りが 2 秒を切るまで待ってから呼ぶ。
        const expiresAt = eager.tokenExpiresAt ?? 0;
        checker.note(`アクセストークンの期限の 1.5 秒前まで、${Math.max(0, (expiresAt - 1500 - Date.now()) / 1000).toFixed(1)} 秒待つ`);
        await sleep(Math.max(0, expiresAt - 1500 - Date.now()));
        const before = eager.events.length;
        await eager.callTool('whoami');
        await eager.close();
        const events = eager.events.slice(before);
        expect(!events.some((event) => event.type === 'unauthorized'), `the agent received a 401: ${JSON.stringify(events)}`);
        expect(events[0]?.type === 'renewed' && events[0].reason === 'before-expiry', `the events are ${JSON.stringify(events)}`);
        return `残りが 2 秒を切ってから呼んだ: ${events.map(summarize).join(' → ')}（401 なし）`;
      },
    ),
  );

  results.push(
    await check(
      'WAG 切れ',
      {
        how: `作ってから ${options.wagLifetimeSeconds + AUTHORIZATION_SERVER_CLOCK_SKEW + 1} 秒たった WAG を交換する`,
        expect: '400 invalid_grant',
      },
      async () => {
        // 認可サーバーは時刻のずれを 60 秒まで許すので、WAG の有効期間に 60 秒と 1 秒を足した時間を空ける。
        const waitSeconds = options.wagLifetimeSeconds + AUTHORIZATION_SERVER_CLOCK_SKEW + 1;
        const remaining = staleWagIssuedAt + waitSeconds * 1000 - Date.now();
        if (remaining > 0) {
          checker.note(`WAG を作ってから ${waitSeconds} 秒たつまで、あと ${Math.ceil(remaining / 1000)} 秒待つ`);
          await sleep(remaining);
        }
        checker.note(`最初に作っておいた WAG を、作ってから ${Math.round((Date.now() - staleWagIssuedAt) / 1000)} 秒後にトークンエンドポイントに出す`);
        const response = await exchangeWag(
          authorizationServer.tokenEndpoint,
          { assertion: staleWag, resource: options.client.resource },
          checker.fetch,
        );
        return `作ってから ${Math.round((Date.now() - staleWagIssuedAt) / 1000)} 秒後に交換した: ${expectTokenError(response, 'invalid_grant')}`;
      },
    ),
  );

  return results;
}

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
    case 'retried':
      return `再試行 ${event.status}`;
  }
}
