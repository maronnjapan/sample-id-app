/**
 * ケース（cases.ts）を選んで動かし、結果を表示する。どのロールでもない、動かすための道具である。
 *
 * ケースは、コマンドの引数で選ぶ。引数がなければ最初のケース（正常）を、all ならすべてのケースを、一つずつ動かす。
 * 一つ動かすごとに、端末に見出し（設定と期待）と結果を出し、その回に実際に通った経路を、動きの記録（HTML）に書き出す。
 * 記録は、最初のケースなら traces/<アプリ>.html、ほかは traces/<アプリ>-<ケース>.html に書く。
 */
import { writeViewer, type Lane } from '@wag-sample/trace';
import type { TokenResponse } from './agent.js';
import { tracer } from './trace.js';

/** ケース。正常の動かし方から、設定を変えたもの。 */
export interface Case {
  /** コマンドの引数で選ぶときの名前（例: typ） */
  id: string;
  name: string;
  /** 正常の動かし方から変える設定 */
  setting: string;
  /** 期待する結果 */
  expect: string;
}

/**
 * コマンドの引数で選んだケースを、一つずつ動かし、すべて期待どおりだったかを返す。
 * 知らないケースが選ばれたら、選べるケースを出して、終了コード 1 で終わる。
 */
export async function runCases<C extends Case>(options: {
  cases: C[];
  /** コマンドの引数（ケースの id か all）。省略すると最初のケース */
  arg: string | undefined;
  /** アプリの名前（例: app1）。npm run <アプリ> で動かし、記録は traces/<アプリ>/ にある */
  app: string;
  /** 動きの記録の題 */
  title: string;
  /** シーケンス図の列 */
  lanes(c: C): Lane[];
  /** ケースを一つ動かす。期待どおりなら結果の説明を返し、違えば例外を投げる */
  run(c: C): Promise<string>;
}): Promise<boolean> {
  const { cases, arg, app } = options;
  // ケースを選ぶコマンド。このパッケージのディレクトリで npm start を実行したとき（npm run <アプリ>:servers で
  // サーバーを起動したまま動かすとき）は npm start、ルートの npm run <アプリ> から動かしたときは、それを案内する。
  const command = process.env.INIT_CWD === process.cwd() ? 'npm start' : `npm run ${app}`;
  const selected = arg === undefined ? [cases[0]] : arg === 'all' ? cases : cases.filter((c) => c.id === arg);
  if (selected.length === 0) {
    const width = Math.max(...cases.map((c) => c.id.length));
    console.error(`ケース ${arg} はない。${command} <ケース> で、次のどれかを選ぶ:`);
    for (const c of cases) console.error(`  ${c.id.padEnd(width)}  ${c.name}`);
    console.error(`  ${'all'.padEnd(width)}  すべてを順に動かす`);
    process.exit(1);
  }

  const results: { c: C; ok: boolean; detail: string; server: string }[] = [];
  for (const [index, c] of selected.entries()) {
    // この回の記録の始まり。HTML には、ここから後の記録だけを入れる。
    const since = tracer.now();
    const position = selected.length === 1 ? '' : ` ${index + 1}/${selected.length}`;
    tracer.chapter(`ケース${position}: ${c.name}`, `設定: ${c.setting}`, `期待: ${c.expect}`);
    let ok = true;
    let detail: string;
    try {
      detail = await options.run(c);
    } catch (error) {
      ok = false;
      detail = error instanceof Error ? error.message : String(error);
    }
    tracer.verdict(ok, detail);

    const order = cases.indexOf(c);
    const viewer = writeViewer({
      directory: `../../traces/${app}`,
      output: `../../traces/${order === 0 ? app : `${app}-${c.id}`}.html`,
      since,
      title: options.title,
      case: { id: c.id, order, name: c.name, setting: c.setting, expect: c.expect },
      lanes: options.lanes(c),
    });
    console.log(`動きの記録: ${viewer.server}（npm run trace で起動したサーバー）\n  ファイル: ${viewer.file}`);
    results.push({ c, ok, detail, server: viewer.server });
  }

  if (selected.length > 1) {
    console.log('\n== 結果 ==');
    for (const { c, ok, detail } of results) console.log(`${ok ? '✔' : '✘'} ${c.name}${ok ? '' : `\n    → ${detail}`}`);
    const passed = results.filter((result) => result.ok).length;
    console.log(`\n${passed}/${results.length} 件が期待どおり。動きの記録の一覧は ${new URL('/', results[0].server).href}`);
  } else if (arg === undefined) {
    console.log(`\nほかのケース（${command} <ケース>。all ですべて）: ${cases.slice(1).map((c) => c.id).join('、')}`);
  }
  return results.every((result) => result.ok);
}

/** トークンエンドポイントが、HTTP 400 と、そのエラーコードで答えたことを確かめる（RFC 6749 §5.2）。 */
export function expectTokenError(response: TokenResponse, error: string): string {
  if (response.status !== 400 || response.body.error !== error) {
    throw new Error(`expected 400 ${error}, got ${response.status} ${JSON.stringify(response.body)}`);
  }
  return `400 ${response.body.error}（${response.body.error_description}）`;
}
