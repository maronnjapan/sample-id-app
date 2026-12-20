/**
 * このプロセスの動きの記録（../../trace）。どの参加者の仕組みでもない、動きを見るための道具である。
 *
 * 受けたリクエストと応答、処理の途中のメモを ../../traces/app6/authorization-server.jsonl に記録し、要点を端末にも出す。
 * このプロセスが送るリクエスト（クライアントの jwks_uri の取得）にも、認可サーバーとして名乗らせる。
 */
import { createTracer } from '@aud-sample/trace';

export const tracer = createTracer({
  process: 'authorization-server',
  file: '../../traces/app6/authorization-server.jsonl',
});

/** 認可サーバー。メモはこの名前で記録する。 */
export const authorizationServer = tracer.as({ lane: 'as', name: '認可サーバー' });

tracer.identifyOutgoingRequests(authorizationServer.party);
