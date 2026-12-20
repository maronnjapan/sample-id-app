/**
 * このプロセスの動きの記録（../../trace）。どの参加者の仕組みでもない、動きを見るための道具である。
 *
 * 受けたリクエストと応答（jwks_uri の取得）、クライアントのメモを ../../traces/app3/client.jsonl に記録し、要点を端末にも出す。
 * 流れを動かし終えたら、認可サーバーの記録とまとめて ../../traces/app3.html に書き出す（src/index.ts）。
 */
import { createTracer, type Lane } from '@aud-sample/trace';

export const tracer = createTracer({ process: 'client', file: '../../traces/app3/client.jsonl' });

/** クライアント。メモと、送るリクエストは、この名前で記録する。 */
export const client = tracer.as({ lane: 'client', name: 'クライアント' });

/** シーケンス図の列。左から、この順に並べる。 */
export const lanes: Lane[] = [
  { id: 'client', name: 'クライアント', detail: 'localhost:4301' },
  { id: 'as', name: '認可サーバー', detail: 'localhost:4302' },
];
