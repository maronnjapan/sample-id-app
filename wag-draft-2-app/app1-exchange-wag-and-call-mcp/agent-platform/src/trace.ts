/**
 * このプロセスの動きの記録（../../trace）。どのロールの仕組みでもない、動きを見るための道具である。
 *
 * 受けたリクエストと応答、各ロールのメモを ../../traces/app1/agent-platform.jsonl に記録し、要点を端末にも出す。
 * ケースを一つ動かすごとに、認可サーバーと MCP サーバーの記録とまとめて、../../traces/ の HTML に書き出す（report.ts）。
 * このプロセスには、WIP、ランチャー、Agent のランタイムがあるので、端末の行の先頭にそれぞれの名前を付ける。
 */
import { createTracer, type Lane, type Party } from '@wag-sample/trace';

export const tracer = createTracer({
  process: 'agent-platform',
  file: '../../traces/app1/agent-platform.jsonl',
  prefixNames: true,
});

/** シーケンス図の列。左から、この順に並べる。WIP の列には、そのケースの WIP の issuer を添える。 */
export function lanes(wipIssuer: string): Lane[] {
  return [
    { id: 'launcher', name: 'ランチャー' },
    { id: 'wip', name: 'WIP', detail: new URL(wipIssuer).host },
    { id: 'agent', name: 'Agent' },
    { id: 'as', name: '認可サーバー', detail: 'localhost:4102' },
    { id: 'mcp', name: 'MCP サーバー', detail: 'localhost:4103/mcp' },
  ];
}

/** Agent。どの Agent も同じ列に、nickname で見分けて並ぶ。 */
export function agentParty(agent: { sub: string; nickname?: string }): Party {
  return { lane: 'agent', name: `Agent「${agent.nickname ?? agent.sub}」` };
}
