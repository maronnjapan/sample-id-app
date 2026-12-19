/**
 * 「確かめること」を一つずつ実行し、結果を表示する。どのロールでもない、確かめるための道具である。
 *
 * 一つ実行するごとに、動きの記録に区切り（作り方と期待）と結果を入れる。ブラウザで、区切りごとに見られる。
 */
import type { TokenResponse } from './agent.js';
import { tracer } from './trace.js';

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

/** 確かめることの通し番号。 */
let count = 0;

/** 確かめることを一つ実行する。`run` が返した文を結果に、投げた例外を失敗の理由にする。 */
export async function check(
  name: string,
  plan: { how: string; expect: string },
  run: () => Promise<string>,
): Promise<CheckResult> {
  tracer.chapter(`確かめること ${++count}: ${name}`, `作り方: ${plan.how}`, `期待: ${plan.expect}`);
  let result: CheckResult;
  try {
    result = { name, ok: true, detail: await run() };
  } catch (error) {
    result = { name, ok: false, detail: (error as Error).message };
  }
  tracer.verdict(result.ok, result.detail);
  return result;
}

/** トークンエンドポイントが、HTTP 400 と、そのエラーコードで答えたことを確かめる（RFC 6749 §5.2）。 */
export function expectTokenError(response: TokenResponse, error: string): string {
  if (response.status !== 400 || response.body.error !== error) {
    throw new Error(`expected 400 ${error}, got ${response.status} ${JSON.stringify(response.body)}`);
  }
  return `400 ${response.body.error}（${response.body.error_description}）`;
}

/** 確かめた結果を並べて表示し、すべて期待どおりだったかを返す。期待と違ったものは、理由も出す。 */
export function printResults(results: CheckResult[]): boolean {
  console.log('\n== 確かめることの結果 ==');
  for (const result of results) {
    console.log(`${result.ok ? '✔' : '✘'} ${result.name}${result.ok ? '' : `\n    → ${result.detail}`}`);
  }
  const passed = results.filter((result) => result.ok).length;
  console.log(`\n${passed}/${results.length} 件が期待どおり`);
  return passed === results.length;
}
