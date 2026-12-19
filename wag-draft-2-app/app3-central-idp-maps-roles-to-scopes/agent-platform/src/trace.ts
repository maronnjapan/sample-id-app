/**
 * このプロセスの動きの記録（../../trace）。どのロールの仕組みでもない、動きを見るための道具である。
 *
 * 受けたリクエストと応答、各ロールのメモを ../../traces/app3/agent-platform.jsonl に記録し、要点を端末にも出す。
 * ケースを一つ動かすごとに、中央 IdP と MCP サーバー X、Y の記録とまとめて、../../traces/ の HTML に書き出す（report.ts）。
 * このプロセスには、プラットフォーム（Acme か Globex）の WIP とランチャー、Agent のランタイム、中央 IdP の管理者の作業があるので、
 * 端末の行の先頭にそれぞれの名前を付ける。
 */
import { createTracer, type Lane, type Party } from '@wag-sample/trace';

export const tracer = createTracer({
  process: 'agent-platform',
  file: '../../traces/app3/agent-platform.jsonl',
  prefixNames: true,
});

/** シーケンス図の列。左から、この順に並べる。WIP の列は、そのケースで Agent を作るプラットフォームの WIP にする。 */
export function lanes(wip: { lane: string; name: string; issuer: string }): Lane[] {
  return [
    { id: 'admin', name: '中央 IdP の管理者' },
    { id: 'launcher', name: 'ランチャー' },
    { id: wip.lane, name: wip.name, detail: new URL(wip.issuer).host },
    { id: 'agent', name: 'Agent' },
    { id: 'idp', name: '中央 IdP', detail: 'localhost:4302' },
    { id: 'mcp-x', name: 'MCP サーバー X', detail: 'localhost:4303/mcp' },
    { id: 'mcp-y', name: 'MCP サーバー Y', detail: 'localhost:4304/mcp' },
  ];
}

/** Agent。どの Agent も同じ列に、nickname で見分けて並ぶ。 */
export function agentParty(agent: { sub: string; nickname?: string }): Party {
  return { lane: 'agent', name: `Agent「${agent.nickname ?? agent.sub}」` };
}

/** 中央 IdP の管理者の作業（個別設定を入れる、判定の記録を読む）。 */
export const administrator = tracer.as({ lane: 'admin', name: '中央 IdP の管理者' });
