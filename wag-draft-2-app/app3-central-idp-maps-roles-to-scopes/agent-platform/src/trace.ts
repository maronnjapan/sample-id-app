/**
 * このプロセスの動きの記録（../../trace）。どのロールの仕組みでもない、動きを見るための道具である。
 *
 * 受けたリクエストと応答、各ロールのメモを ../../traces/app3/agent-platform.jsonl に記録し、要点を端末にも出す。
 * 終わる前に、中央 IdP と MCP サーバー X、Y の記録とまとめて、../../traces/app3.html に書き出す（index.ts）。
 * このプロセスには、2 つのプラットフォーム（Acme と Globex）の WIP とランチャー、Agent のランタイム、確かめることがあるので、
 * 端末の行の先頭にそれぞれの名前を付ける。
 */
import { createTracer, type Lane, type Party } from '@wag-sample/trace';

export const tracer = createTracer({
  process: 'agent-platform',
  file: '../../traces/app3/agent-platform.jsonl',
  prefixNames: true,
});

/** シーケンス図の列。左から、この順に並べる。 */
export const LANES: Lane[] = [
  { id: 'checks', name: '確かめること', detail: 'checks.ts' },
  { id: 'launcher', name: 'ランチャー', detail: 'Acme と Globex' },
  { id: 'wip', name: 'WIP Acme', detail: 'localhost:4301' },
  { id: 'wip-globex', name: 'WIP Globex', detail: 'localhost:4305' },
  { id: 'wip-unregistered', name: '未登録の WIP', detail: 'localhost:4309' },
  { id: 'agent', name: 'Agent' },
  { id: 'idp', name: '中央 IdP', detail: 'localhost:4302' },
  { id: 'mcp-x', name: 'MCP サーバー X', detail: 'localhost:4303/mcp' },
  { id: 'mcp-y', name: 'MCP サーバー Y', detail: 'localhost:4304/mcp' },
];

/** Agent。どの Agent も同じ列に、nickname で見分けて並ぶ。 */
export function agentParty(agent: { sub: string; nickname?: string }): Party {
  return { lane: 'agent', name: `Agent「${agent.nickname ?? agent.sub}」` };
}

/** 確かめること（checks.ts）。書き換えた WAG や、別の MCP サーバー向けのトークンを、Agent のランタイムを通さずに直接出す。 */
export const checker = tracer.as({ lane: 'checks', name: '確かめること' });

/** 中央 IdP の管理者の作業（個別設定を入れる、判定の記録を読む）。確かめることが、代わりにする。 */
export const administrator = tracer.as({ lane: 'checks', name: '中央 IdP の管理者' });
