/**
 * このプロセスの動きの記録（../../trace）。どの参加者の仕組みでもない、動きを見るための道具である。
 *
 * このプロセスには、クライアントと、ユーザーの操作を自動にしたブラウザがいる。
 * 受けたリクエストと応答、それぞれのメモを ../../traces/app4/client.jsonl に記録し、要点を端末にも出す（行の先頭に名前を付ける）。
 * 流れを動かし終えたら、認可サーバーの記録とまとめて ../../traces/app4.html に書き出す（src/index.ts）。
 */
import { createTracer, type Lane } from '@aud-sample/trace';

export const tracer = createTracer({ process: 'client', file: '../../traces/app4/client.jsonl', prefixNames: true });

/** クライアント。メモと、送るリクエストは、この名前で記録する。 */
export const client = tracer.as({ lane: 'client', name: 'クライアント' });

/** ユーザーのブラウザ（src/user-agent.ts）。 */
export const browser = tracer.as({ lane: 'browser', name: 'ブラウザ（ユーザー）' });

// ライブラリ（jose）が送るリクエスト（認可サーバーの JWK Set の取得）は、クライアントとして名乗らせる。
tracer.identifyOutgoingRequests(client.party);

/** シーケンス図の列。左から、この順に並べる。 */
export const lanes: Lane[] = [
  { id: 'browser', name: 'ブラウザ（ユーザー）' },
  { id: 'client', name: 'クライアント', detail: 'localhost:4401' },
  { id: 'as', name: '認可サーバー', detail: 'localhost:4402' },
];
