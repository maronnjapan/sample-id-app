/**
 * 各プロセスの記録（traces/<アプリ>/*.jsonl）を時刻順に並べ、ブラウザで開く 1 枚の HTML にまとめる。
 *
 * HTML は viewer.html に記録を埋め込んだもので、ほかのファイルもネットワークも使わない。
 * 開くと、リクエストと応答をシーケンス図に並べ、一歩ずつ進めながら、その一歩の短い説明と実際の値を見られる。
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TraceEvent } from './index.js';

/** シーケンス図の列。左から、この順に並べる。記録に出てこない列は出さない。 */
export interface Lane {
  id: string;
  name: string;
  /** 列の見出しの下に出す補足（例: URL） */
  detail?: string;
}

/**
 * 記録を HTML にまとめて書き出し、そのファイルの URL を返す。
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
  description?: string;
  lanes: Lane[];
}): string {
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

  const data = {
    title: options.title,
    description: options.description ?? '',
    lanes: options.lanes,
    since: options.since,
    generatedAt: new Date().toISOString(),
    events,
  };
  const template = readFileSync(new URL('../viewer.html', import.meta.url), 'utf8');
  // </script> で埋め込みが閉じないよう、< をエスケープする。
  const html = template.replace('__TRACE_DATA__', () => JSON.stringify(data).replace(/</g, '\\u003c'));
  mkdirSync(dirname(options.output), { recursive: true });
  writeFileSync(options.output, html);
  return pathToFileURL(resolve(options.output)).href;
}
