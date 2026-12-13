/**
 * 「確かめること」を一つずつ実行し、結果を表示する。どのロールでもない、確かめるための道具である。
 */
import type { TokenResponse } from './agent.js';

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

/** 確かめることを一つ実行する。`run` が返した文を結果に、投げた例外を失敗の理由にする。 */
export async function check(name: string, run: () => Promise<string>): Promise<CheckResult> {
  try {
    return { name, ok: true, detail: await run() };
  } catch (error) {
    return { name, ok: false, detail: (error as Error).message };
  }
}

/** トークンエンドポイントが、HTTP 400 と、そのエラーコードで答えたことを確かめる（RFC 6749 §5.2）。 */
export function expectTokenError(response: TokenResponse, error: string): string {
  if (response.status !== 400 || response.body.error !== error) {
    throw new Error(`expected 400 ${error}, got ${response.status} ${JSON.stringify(response.body)}`);
  }
  return `400 ${response.body.error}（${response.body.error_description}）`;
}

/** 確かめた結果を並べて表示し、すべて期待どおりだったかを返す。 */
export function printResults(results: CheckResult[]): boolean {
  console.log('\n== 確かめること ==');
  for (const result of results) {
    console.log(`${result.ok ? '✔' : '✘'} ${result.name}\n    → ${result.detail}`);
  }
  const passed = results.filter((result) => result.ok).length;
  console.log(`\n${passed}/${results.length} 件が期待どおり`);
  return passed === results.length;
}

/** 見出しと値を表示する。 */
export function show(label: string, value?: unknown): void {
  console.log(`\n[${label}]`);
  if (value !== undefined) console.dir(value, { depth: null });
}
