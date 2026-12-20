/**
 * このプロセスの動きの記録（../../trace）。どの参加者の仕組みでもない、動きを見るための道具である。
 *
 * このプロセスには、クライアントと、ユーザーの操作を自動にした認証デバイス（ブラウザ）がいる。
 * 受けたリクエストと応答、それぞれのメモを ../../traces/app6/client.jsonl に記録し、要点を端末にも出す（行の先頭に名前を付ける）。
 * 流れを動かし終えたら、認可サーバーの記録とまとめて ../../traces/app6.html に書き出す（src/index.ts）。
 */
import { createTracer, type Lane } from '@aud-sample/trace';

export const tracer = createTracer({ process: 'client', file: '../../traces/app6/client.jsonl', prefixNames: true });

/** クライアント（CIBA の consumption device）。メモと、送るリクエストは、この名前で記録する。 */
export const client = tracer.as({ lane: 'client', name: 'クライアント' });

/** ユーザーの認証デバイス（src/user-agent.ts）。認可サーバーの画面（/ciba）で、クライアントからのリクエストを承認する。 */
export const device = tracer.as({ lane: 'device', name: '認証デバイス（ユーザー）' });

// ライブラリ（jose）が送るリクエスト（認可サーバーの JWK Set の取得）は、クライアントとして名乗らせる。
tracer.identifyOutgoingRequests(client.party);

/** シーケンス図の列。左から、この順に並べる。 */
export const lanes: Lane[] = [
  { id: 'client', name: 'クライアント', detail: 'localhost:4601' },
  { id: 'as', name: '認可サーバー', detail: 'localhost:4602' },
  { id: 'device', name: '認証デバイス（ユーザー）' },
];
