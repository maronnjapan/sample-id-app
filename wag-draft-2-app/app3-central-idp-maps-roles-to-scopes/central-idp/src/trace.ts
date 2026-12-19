/**
 * このプロセスの動きの記録（../../trace）。どのロールの仕組みでもない、動きを見るための道具である。
 *
 * 受けたリクエストと応答、処理の途中のメモ（変換表での判定を含む）を ../../traces/app3/central-idp.jsonl に記録し、要点を端末にも出す。
 * このプロセスが送るリクエスト（WIP の JWK Set の取得）にも、中央 IdP として名乗らせる。
 */
import { createTracer } from '@wag-sample/trace';

export const tracer = createTracer({ process: 'central-idp', file: '../../traces/app3/central-idp.jsonl' });

/** 中央 IdP。メモはこの名前で記録する。 */
export const centralIdp = tracer.as({ lane: 'idp', name: '中央 IdP' });

tracer.identifyOutgoingRequests(centralIdp.party);
