/**
 * ランチャー（プラットフォーム）。Agent を作り、sub（Agent Identifier）を割り当てる（draft-02 §3 の 2、§4）。
 *
 * Agent を作っても、認可サーバーにもリソースサーバーにも何も送らない。
 */
import { randomUUID } from 'node:crypto';
import { tracer } from './trace.js';
import type { WagRequest, WorkloadIdentityProvider } from './wip.js';

/** ランチャーが作った Agent。ランタイムに渡すのは、これだけである。 */
export interface LaunchedAgent {
  sub: string;
  nickname: string;
  /** WAG の発行関数。この Agent の sub に束縛してあり、Agent はほかの sub の WAG を作れない */
  issueWag(request: WagRequest): Promise<string>;
}

export function createLauncher(wip: WorkloadIdentityProvider) {
  /** これまでに割り当てた sub。Agent を消しても、同じ値は二度と割り当てない（§4 の MUST NOT）。 */
  const assigned = new Set<string>();
  const launcher = tracer.as({ lane: 'launcher', name: 'ランチャー' });

  return {
    /** 流れの 4：Agent を作り、sub を割り当てる。 */
    launch(spec: { nickname: string }): LaunchedAgent {
      const sub = `agent/${randomUUID()}`;
      if (assigned.has(sub)) throw new Error(`The Agent Identifier ${sub} was already assigned`);
      assigned.add(sub);
      // nickname は表示のためだけの値で、64 文字までにする（§5.1 の SHOULD）。
      const identity = { sub, nickname: spec.nickname.slice(0, 64) };
      launcher.note(`Agent を作った: sub ${sub}、nickname ${identity.nickname}`);
      return {
        ...identity,
        // 発行関数を、この Agent の値に束縛して渡す。署名鍵は WIP の中にあり、Agent は持たない。
        issueWag: (request) => wip.issueWag(identity, request),
      };
    },
  };
}
