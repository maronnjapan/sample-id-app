/**
 * What the backchannel authentication endpoint answers, and the failure a
 * step answers with a fixed response.
 */

import type { EndpointResponse } from '../../../../endpoints/response.js';

/** What the backchannel authentication endpoint answers; respondBackchannelAuthentication() turns it into HTTP. */
export interface BackchannelAuthenticationEndpointResponse {
  status: number;
  body: object;
  headers?: Record<string, string>;
}

/** A failure a step answers with a fixed response (a malformed request). */
export class BackchannelAuthenticationEndpointError extends Error {
  constructor(readonly response: BackchannelAuthenticationEndpointResponse) {
    const details = (response.body ?? {}) as { error?: unknown; error_description?: unknown };
    super(String(details.error_description ?? details.error ?? 'backchannel authentication endpoint error'));
    this.name = 'BackchannelAuthenticationEndpointError';
  }
}

/**
 * レスポンスの記述に、キャッシュを禁じるヘッダーを足して返す。
 *
 * `Cache-Control: no-store` と `Pragma: no-cache` を足す。
 * 記述がすでに持つヘッダーは、そのまま残す。
 * `auth_req_id` はトークンの取得に使う秘密の値なので、このエンドポイントの応答はトークンレスポンスの規則に従う。
 *
 * @spec RFC 6749 §5.1
 * @spec RFC 6749 §5.2
 */
export function noStore(response: EndpointResponse): EndpointResponse {
  // `auth_req_id` はトークンの取得に使う秘密の値なので、トークンレスポンスと同じくキャッシュを禁じる（RFC 6749 §5.1、§5.2）。
  return { ...response, headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache', ...response.headers } };
}
