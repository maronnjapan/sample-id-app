import { createCibaLoginTransaction } from '../../../verification.js';
import { buildCibaLoginBindingCookie } from '../../../cookies.js';
import { parseSessionId } from '../../../../../cookies.js';
import { type CibaDeviceRequestInput, type CibaOutcome, remainingSeconds, listPendingRequests } from '../outcome.js';
import { step } from '../../../../../endpoints/step.js';
import type { ProviderDependencies } from '../../../../../dependencies.js';

export const meta = step({
  id: 'prepare-device',
  endpoint: 'ciba',
  feature: 'ciba',
  kind: 'resolve',
  label: '保留中のリクエストを並べるか、ログインを始める',
  function: 'prepareCibaDevice',
  consumes: ['input'],
  produces: ['loginTransaction'],
  removable: false,
});

/**
 * 保留中の一覧か、ログインフォームを出す結果を返す。
 *
 * `GET /ciba` の処理である。
 * ストアは依存（`deps`）から、`Cookie` ヘッダーの値は `input`（`request.ts` の `cibaDeviceRequestOf()`）から受け取る。
 * `Cookie` ヘッダーが示す OP のセッションがストアにあれば、そのユーザー宛ての保留中のリクエストを `listPendingRequests()` で取得し、`pending_requests` の結果を返す。
 * セッションがなければ、ログイントランザクションを作ってストアに保存し、フォームに埋め込むトランザクション ID と CSRF トークン、バインディング Cookie を持つ `login` の結果を返す。
 * ログインフォームの送信（`POST /ciba/login`）には、このバインディング Cookie が必要である。
 */
export async function prepareCibaDevice(
  deps: Pick<
    ProviderDependencies,
    'browserSessionStore' | 'cibaLoginTransactionStore' | 'cibaAuthenticationRequestStore'
  >,
  input: CibaDeviceRequestInput,
): Promise<CibaOutcome> {
  const browserSessionStore = deps.browserSessionStore;
  const loginTransactionStore = deps.cibaLoginTransactionStore;

  const sessionId = parseSessionId(input.cookie);
  const session = sessionId ? await browserSessionStore.get(sessionId) : undefined;
  if (session) {
    return { kind: 'pending_requests', requests: await listPendingRequests(deps, session.subject), cookies: [] };
  }

  const { record, bindingSecret } = await createCibaLoginTransaction(loginTransactionStore);
  const cookie = buildCibaLoginBindingCookie(
    record.id,
    bindingSecret,
    remainingSeconds(record.expiresAt),
  );
  return {
    kind: 'login',
    loginTransactionId: record.id,
    csrfToken: record.csrfToken,
    cookies: [cookie],
  };
}
