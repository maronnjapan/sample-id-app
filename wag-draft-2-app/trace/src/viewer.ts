/**
 * 各プロセスの記録（traces/<アプリ>/*.jsonl）を時刻順に並べ、ブラウザで開く 1 枚の HTML にまとめる。
 *
 * HTML は viewer.html に記録を埋め込んだもので、ほかのファイルもネットワークも使わない。
 * 開くと、リクエストと応答をシーケンス図に並べ、一歩ずつ進めながら、その一歩の短い説明と実際の値を見られる。
 * ファイルのまま開くほか、npm run trace で起動するサーバー（server.ts）からも見られる。
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TraceEvent } from './index.js';

/** シーケンス図の列。左から、この順に並べる。記録に出てこない列は出さない。 */
export interface Lane {
  id: string;
  name: string;
  /** 列の見出しの下に出す補足（例: URL） */
  detail?: string;
}

/** 動かしたケース。図の上に出す。 */
export interface ViewerCase {
  /** npm run app1 <id> の id */
  id: string;
  /** アプリのケースの中での順番。一覧はこの順に並べる */
  order: number;
  name: string;
  /** 正常の動かし方から変えた設定 */
  setting: string;
  /** 期待する結果 */
  expect: string;
}

/** HTML に埋め込む記録。viewer.html が読む。 */
export interface ViewerData {
  title: string;
  case?: ViewerCase;
  lanes: Lane[];
  since: number;
  generatedAt: string;
  events: TraceEvent[];
}

/** npm run trace で起動するサーバー（server.ts）。traces/<アプリ>.html を、<サーバー>/<アプリ>.html で見せる。 */
export const viewerServer = 'http://localhost:4000';

/**
 * 記録を HTML にまとめて書き出し、そのファイルの URL と、サーバーから見るときの URL を返す。
 *
 * 使う記録は、`since` より後のものと、各プロセスの起動時のメモである。
 * サーバーを起動したままにして Agent Platform を何度も動かしたときも、今回の分だけが入る。
 */
export function writeViewer(options: {
  /** 記録のあるディレクトリ（traces/<アプリ>） */
  directory: string;
  /** 書き出す HTML */
  output: string;
  /** 今回の分の始まり（単調増加の時計、ミリ秒） */
  since: number;
  title: string;
  /** 動かしたケース */
  case?: ViewerCase;
  lanes: Lane[];
}): { file: string; server: string } {
  const events: TraceEvent[] = [];
  const files = readdirSync(options.directory)
    .filter((name) => name.endsWith('.jsonl'))
    .sort();
  for (const name of files) {
    for (const line of readFileSync(join(options.directory, name), 'utf8').split('\n')) {
      if (line === '') continue;
      let event: TraceEvent;
      try {
        event = JSON.parse(line);
      } catch {
        // 書き込みの途中の行は飛ばす。
        continue;
      }
      if (event.t >= options.since || (event.kind === 'note' && event.startup === true)) events.push(event);
    }
  }
  events.sort((a, b) => a.t - b.t);

  const data: ViewerData = {
    title: options.title,
    ...(options.case === undefined ? {} : { case: options.case }),
    lanes: options.lanes,
    since: options.since,
    generatedAt: new Date().toISOString(),
    events,
  };
  const template = readFileSync(new URL('../viewer.html', import.meta.url), 'utf8');
  // </script> で埋め込みが閉じないよう、< をエスケープする。
  const html = template.replace('__TRACE_DATA__', () => JSON.stringify(data).replace(/</g, '\\u003c'));
  mkdirSync(dirname(options.output), { recursive: true });
  // サーバーが書きかけのファイルを読まないよう、別の名前で書いてから置き換える。
  writeFileSync(`${options.output}.tmp`, html);
  renameSync(`${options.output}.tmp`, options.output);
  return {
    file: pathToFileURL(resolve(options.output)).href,
    server: `${viewerServer}/${basename(options.output)}`,
  };
}

/** writeViewer が書き出した HTML から、埋め込んだ記録を取り出す。取り出せなければ undefined を返す。 */
export function readViewerData(html: string): ViewerData | undefined {
  const embedded = /<script type="application\/json" id="trace-data">([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (embedded === undefined) return undefined;
  try {
    return JSON.parse(embedded) as ViewerData;
  } catch {
    return undefined;
  }
}
