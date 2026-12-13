import { WAG_DRAFT_02_GRANT_TYPE } from '@maronn-openid-connect/experimental/wag-draft-02';
import type { EndpointResponse } from '../../../endpoints/response.js';
import { step } from '../../../endpoints/step.js';
import type { TokenRequestBody } from '../../../endpoints/token/response.js';
import { redeemPresentedWagDraft02, type RedeemWagDraft02Dependencies } from '../redemption.js';

export const meta = step({
  id: 'dispatch-wag-draft-02',
  endpoint: 'token',
  feature: 'wag-draft-02',
  kind: 'dispatch',
  label: 'jwt-bearer グラントで Workload Authorization Grant を引き換える',
  spec: 'WAG draft-02 §5 / §6.1 / RFC 7523 §2.1',
  function: 'redeemWagDraft02',
  consumes: ['params', 'authorization'],
  produces: [],
  removable: false,
  before: ['authenticate-client'],
});

/**
 * クライアントの資格情報を送らないリクエストが提示した Workload Authorization Grant（WAG）を、その Agent のアクセストークンに引き換える。
 *
 * `grant_type` が `jwt-bearer` グラントの URN（RFC 7523 §2.1）で、アサーションの `typ` が `oauth-wag+jwt` のときに応答し、ほかのグラントタイプには `undefined` を返す。
 * `undefined` のときは、パイプラインは次のブロックに移る。
 *
 * パイプラインは、このステップをクライアントの認証より前に実行する。
 * WAG のトークンリクエストにはクライアント認証が要らず、Agent ごとのクライアントの登録を求めてはならないからである（draft-02 §5 の MUST NOT）。
 * `client_id` には意味を持たせない。登録のない `client_id` を送ったリクエストにも応答する。
 *
 * クライアントの資格情報を送ったリクエストには、ここでは応答せず、`undefined` を返す。
 * 資格情報は、クライアントの認証のブロックが、ほかのグラントと同じ手順で検証する（RFC 7523 §3.1 の MUST）。
 * 認証を通ったリクエストの WAG は、その後ろのブロック（`dispatch-authenticated-wag-draft-02`）が引き換える。
 *
 * 検証することと、発行するアクセストークンは、`redeemPresentedWagDraft02()`（redemption.ts）に書いてある。
 *
 * @spec WAG draft-02 §5
 * @spec WAG draft-02 §6.1
 * @spec RFC 7523 §2.1
 * @spec RFC 7523 §3.1
 * @throws {TokenEndpointError} 400 の `invalid_grant`、`invalid_request`、`invalid_scope`、`invalid_target`: アサーションやリクエストが検証を通らないとき
 */
export async function redeemWagDraft02(
  deps: RedeemWagDraft02Dependencies,
  params: TokenRequestBody,
  authorization: string,
): Promise<EndpointResponse | undefined> {
  if (params.grant_type !== WAG_DRAFT_02_GRANT_TYPE) return undefined;

  // クライアントの資格情報を送ったリクエストは、クライアントの認証のブロックへ進める（RFC 7523 §3.1 の MUST）。
  // `client_id` だけのリクエストは、資格情報を送っていないので、ここで応答する。
  if (presentsClientCredentials(params, authorization)) return undefined;

  return redeemPresentedWagDraft02(deps, params);
}

/**
 * トークンリクエストが、クライアントの資格情報を送っているかどうかを返す。
 *
 * 資格情報は、`Authorization: Basic` ヘッダー、`client_secret`、`client_assertion` のどれかである。
 * `client_id` だけでは、資格情報を送ったことにならない（RFC 6749 §3.2.1 の、クライアントを示すだけの識別子）。
 *
 * @spec RFC 7523 §3.1
 */
function presentsClientCredentials(params: TokenRequestBody, authorization: string): boolean {
  return /^basic(\s|$)/i.test(authorization) || Boolean(params.client_secret) || Boolean(params.client_assertion);
}
