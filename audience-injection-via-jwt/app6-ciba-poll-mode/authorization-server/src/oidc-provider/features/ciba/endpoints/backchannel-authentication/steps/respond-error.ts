import { TokenError } from '../../../../../core/index.js';
import { BackchannelAuthenticationError } from '../../../errors.js';
import { BackchannelAuthenticationEndpointError, noStore } from '../response.js';
import { step } from '../../../../../endpoints/step.js';
import type { EndpointResponse } from '../../../../../endpoints/response.js';

export const meta = step({
  id: 'respond-error',
  endpoint: 'backchannel-authentication',
  feature: 'ciba',
  kind: 'respond',
  label: 'OAuth のエラーレスポンスで応答する',
  spec: 'CIBA Core 1.0 §13',
  function: 'respondBackchannelAuthenticationError',
  consumes: [],
  produces: [],
  removable: false,
});

/**
 * エラーに応じた OAuth のエラーレスポンスで応答する。
 *
 * ボディは `error` と `error_description` を持つ JSON で、どの場合も `noStore()` でキャッシュを禁じる（CIBA §13、RFC 6749 §5.2）。
 * エラーの種類ごとに、次のように応答する。
 * - `BackchannelAuthenticationEndpointError`（ステップが決めた固定のレスポンス）: そのステータス、ヘッダー、ボディのまま返す。
 * - `BackchannelAuthenticationError`（CIBA の検証で拒否したリクエスト）: 400 で返す。
 * - `TokenError`（core のクライアント認証の失敗）: そのステータス（`invalid_client` なら 401）で返し、`WWW-Authenticate` の値があればヘッダーに付ける。
 * - それ以外: 500 の `server_error` を返す。
 *
 * @spec CIBA Core 1.0 §13
 * @spec RFC 6749 §5.2
 */
export function respondBackchannelAuthenticationError(error: unknown): EndpointResponse {
  if (error instanceof BackchannelAuthenticationEndpointError) {
    return noStore(error.response);
  }
  if (error instanceof BackchannelAuthenticationError) {
    return noStore({ status: error.statusCode, body: { error: error.code, error_description: error.errorDescription } });
  }
  if (error instanceof TokenError) {
    return noStore({
      status: error.statusCode,
      body: { error: error.error, error_description: error.errorDescription },
      headers: error.wwwAuthenticate ? { 'WWW-Authenticate': error.wwwAuthenticate } : undefined,
    });
  }
  return noStore({ status: 500, body: { error: 'server_error' } });
}
