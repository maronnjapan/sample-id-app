/**
 * ランチャー（プラットフォーム）。Agent を作り、sub（Agent Identifier）を割り当てる（draft-02 §3 の 2、§4）。
 *
 * Agent を作っても、認可サーバーにもリソースサーバーにも何も送らない。
 */
import { randomUUID } from 'node:crypto';
import type { Party } from '@wag-sample/trace';
import { tracer } from './trace.js';
import type { WagRequest, WorkloadIdentityProvider } from './wip.js';

/** ランチャーが作った Agent。ランタイムに渡すのは、これだけである。 */
export interface LaunchedAgent {
  sub: string;
  nickname: string;
  roles: string[];
  /** WAG の発行関数。この Agent の sub に束縛してあり、Agent はほかの sub の WAG を作れない */
  issueWag(request: WagRequest): Promise<string>;
}

/** `party` は、動きの記録での列と名前（trace.ts）。 */
export function createLauncher(wip: WorkloadIdentityProvider, party: Party) {
  /** これまでに割り当てた sub。Agent を消しても、同じ値は二度と割り当てない（§4 の MUST NOT）。 */
  const assigned = new Set<string>();
  const launcher = tracer.as(party);

  return {
    /** Agent を作り、sub を割り当てる。ロールは、Agent ごとの設定（spec.roles）から WAG の roles クレームに入れる。 */
    launch(spec: { nickname: string; roles: string[] }): LaunchedAgent {
      const sub = `agent/${randomUUID()}`;
      if (assigned.has(sub)) throw new Error(`The Agent Identifier ${sub} was already assigned`);
      assigned.add(sub);
      // nickname は表示のためだけの値で、64 文字までにする（§5.1 の SHOULD）。
      const identity = { sub, nickname: spec.nickname.slice(0, 64), roles: [...spec.roles] };
      launcher.note(`Agent を作った: sub ${sub}、nickname ${identity.nickname}、roles ${identity.roles.join(' ')}`);
      return {
        ...identity,
        // 発行関数を、この Agent の値に束縛して渡す。署名鍵は WIP の中にあり、Agent は持たない。
        issueWag: (request) => wip.issueWag(identity, request),
      };
    },
  };
}
