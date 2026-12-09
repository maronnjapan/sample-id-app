import { WAG_DRAFT_02_GRANT_TYPE } from '@maronn-openid-connect/experimental/wag-draft-02';
import type { EndpointResponse } from '../../../endpoints/response.js';
import { step } from '../../../endpoints/step.js';
import type { TokenRequestBody } from '../../../endpoints/token/response.js';
import { redeemPresentedWagDraft02, type RedeemWagDraft02Dependencies } from '../redemption.js';

export const meta = step({
  id: 'dispatch-authenticated-wag-draft-02',
  endpoint: 'token',
  feature: 'wag-draft-02',
  kind: 'dispatch',
  label: 'クライアントを認証したリクエストの Workload Authorization Grant を引き換える',
  spec: 'WAG draft-02 §5 / RFC 7523 §3.1',
  function: 'redeemAuthenticatedWagDraft02',
  consumes: ['params'],
  produces: [],
  removable: false,
  after: ['authenticate-client'],
  before: ['verify-dpop-proof', 'validate-grant-type'],
});

/**
 * クライアントの資格情報を送り、クライアントの認証を通ったリクエストが提示した Workload Authorization Grant（WAG）を、その Agent のアクセストークンに引き換える。
 *
 * `grant_type` が `jwt-bearer` グラントの URN（RFC 7523 §2.1）で、アサーションの `typ` が `oauth-wag+jwt` のときに応答し、ほかのグラントタイプには `undefined` を返す。
 * `undefined` のときは、パイプラインは次のブロックに移る。
 *
 * パイプラインは、このステップをクライアントの認証のすぐ後に実行する。
 * ここに届く WAG のリクエストは、クライアントの資格情報を送ったものだけである。資格情報のないリクエストには、認証の前のブロック（`dispatch-wag-draft-02`）が応答している。
 * 資格情報が正しくないリクエストは、クライアントの認証のブロックが 401 の `invalid_client` で拒否しているので、ここには届かない（RFC 7523 §3.1 の MUST）。
 *
 * 認証したクライアントは読まない。
 * アクセストークンが表すのは Agent であり、認証したクライアントではないからである（draft-02 §4、§5）。
 * クライアントが登録したグラントタイプも確かめない。Agent ごとのクライアントの登録を求めてはならないからである（draft-02 §5 の MUST NOT）。
 * DPoP proof も検証せず、発行するトークンは `Bearer` である。
 * `dpop` の機能があるときは、`DPoP` ヘッダーを送ったリクエストは、ここに届く前に、nonce を求めるブロック（`require-dpop-nonce`）を通る。
 *
 * 検証することと、発行するアクセストークンは、`redeemPresentedWagDraft02()`（redemption.ts）に書いてある。
 *
 * @spec WAG draft-02 §5
 * @spec RFC 7523 §2.1
 * @spec RFC 7523 §3.1
 * @throws {TokenEndpointError} 400 の `invalid_grant`、`invalid_request`、`invalid_scope`、`invalid_target`: アサーションやリクエストが検証を通らないとき
 */
export async function redeemAuthenticatedWagDraft02(
  deps: RedeemWagDraft02Dependencies,
  params: TokenRequestBody,
): Promise<EndpointResponse | undefined> {
  if (params.grant_type !== WAG_DRAFT_02_GRANT_TYPE) return undefined;

  return redeemPresentedWagDraft02(deps, params);
}
