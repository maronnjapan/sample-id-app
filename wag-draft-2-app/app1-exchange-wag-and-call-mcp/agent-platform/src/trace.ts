/**
 * このプロセスの動きの記録（../../trace）。どのロールの仕組みでもない、動きを見るための道具である。
 *
 * 受けたリクエストと応答、各ロールのメモを ../../traces/app1/agent-platform.jsonl に記録し、要点を端末にも出す。
 * 終わる前に、認可サーバーと MCP サーバーの記録とまとめて、../../traces/app1.html に書き出す（index.ts）。
 * このプロセスには、WIP、ランチャー、Agent のランタイム、確かめることがあるので、端末の行の先頭にそれぞれの名前を付ける。
 */
import { createTracer, type Lane, type Party } from '@wag-sample/trace';

export const tracer = createTracer({
  process: 'agent-platform',
  file: '../../traces/app1/agent-platform.jsonl',
  prefixNames: true,
});

/** シーケンス図の列。左から、この順に並べる。 */
export const LANES: Lane[] = [
  { id: 'checks', name: '確かめること', detail: 'checks.ts' },
  { id: 'launcher', name: 'ランチャー' },
  { id: 'wip', name: 'WIP', detail: 'localhost:4101' },
  { id: 'wip-unregistered', name: '未登録の WIP', detail: 'localhost:4109' },
  { id: 'agent', name: 'Agent' },
  { id: 'as', name: '認可サーバー', detail: 'localhost:4102' },
  { id: 'mcp', name: 'MCP サーバー', detail: 'localhost:4103/mcp' },
];

/** Agent。どの Agent も同じ列に、nickname で見分けて並ぶ。 */
export function agentParty(agent: { sub: string; nickname?: string }): Party {
  return { lane: 'agent', name: `Agent「${agent.nickname ?? agent.sub}」` };
}

/** 確かめること（checks.ts）。書き換えた WAG を、Agent のランタイムを通さずに、トークンエンドポイントへ直接出す。 */
export const checker = tracer.as({ lane: 'checks', name: '確かめること' });
