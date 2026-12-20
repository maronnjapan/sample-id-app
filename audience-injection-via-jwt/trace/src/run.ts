/**
 * 流れを一度動かし、結果を表示して、その回の記録を HTML にまとめる。どの参加者の仕組みでもない、動かすための道具である。
 *
 * 各アプリのクライアントが、流れの全体を `run` に渡して呼ぶ。
 * 端末に見出し（資料のどこに当たるかと期待）と結果を出し、各プロセスの記録を traces/<アプリ>.html に書き出す。
 */
import type { Tracer } from './index.js';
import { writeViewer, type Lane, type ViewerAbout } from './viewer.js';

export async function runFlow(
  tracer: Tracer,
  options: {
    /** アプリの名前（例: app1）。npm run <アプリ> で動かし、記録は traces/<アプリ>/ にある */
    app: string;
    /** 動きの記録の題 */
    title: string;
    about: ViewerAbout;
    /** シーケンス図の列 */
    lanes: Lane[];
    /** 流れを一度動かす。期待どおりなら結果の説明を返し、違えば例外を投げる */
    run(): Promise<string>;
  },
): Promise<boolean> {
  // この回の記録の始まり。HTML には、ここから後の記録（と、各プロセスの起動時のメモ）だけを入れる。
  const since = tracer.now();
  tracer.chapter(options.title, options.about.source, `期待: ${options.about.expect}`);
  let ok = true;
  let detail: string;
  try {
    detail = await options.run();
  } catch (error) {
    ok = false;
    detail = error instanceof Error ? error.message : String(error);
  }
  tracer.verdict(ok, detail);

  const viewer = writeViewer({
    directory: `../../traces/${options.app}`,
    output: `../../traces/${options.app}.html`,
    since,
    title: options.title,
    about: options.about,
    lanes: options.lanes,
  });
  console.log(`\n動きの記録: ${viewer.server}（npm run trace で起動したサーバー）\n  ファイル: ${viewer.file}`);
  return ok;
}

/**
 * 応答の状態コードが `status` であることを確かめ、本文の JSON を返す。違えば、状態コードと本文を書いた例外を投げる。
 * 流れの中で、期待した応答が返ったかを確かめるのに使う。
 */
export async function expectJson<T = any>(response: Response, status: number): Promise<T> {
  const text = await response.text();
  if (response.status !== status) throw new Error(`${response.url} が ${status} ではなく ${response.status} を返した: ${text}`);
  return JSON.parse(text) as T;
}
