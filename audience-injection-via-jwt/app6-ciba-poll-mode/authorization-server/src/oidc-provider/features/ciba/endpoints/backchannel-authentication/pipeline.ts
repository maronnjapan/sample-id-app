import { Hono } from 'hono';
import {
  dependenciesOf,
  sendResponse,
  type EndpointResponse,
  type ProviderDependencies,
} from '../../../../endpoints/handler.js';
import { backchannelAuthenticationRequestOf } from '../../request.js';
import { authenticateCibaClient } from './steps/authenticate-client.js';
import { createBackchannelAuthenticationRequest } from './steps/create-request.js';
import { parseBackchannelAuthenticationRequest } from './steps/parse-request.js';
import { respondBackchannelAuthenticationError } from './steps/respond-error.js';
import { respondBackchannelAuthentication } from './steps/respond.js';
import { validateCibaClientScope } from './steps/validate-client-scope.js';

/**
 * OpenID Connect Client-Initiated Backchannel Authentication
 * (CIBA Core 1.0), poll mode.
 *
 * This endpoint was generated because the OP was created with `--enable ciba`.
 *
 * The consumption device (a call-center console, a kiosk, a smart speaker
 * backend) POSTs here — back channel, client-authenticated — with a login_hint
 * naming the user, and receives an auth_req_id it polls the token endpoint
 * with. The user approves or denies on their own browser at /ciba. Each block
 * below calls one step (one box of
 * `maronn-oidc graph --detail steps --endpoint backchannel-authentication`).
 *
 * NOTE (CIBA §15): the login_hint is a user identifier and therefore PII.
 * Never log it, and never echo it in an error_description. Rate limiting the
 * endpoint as a whole is deliberately left to the deployment layer (reverse
 * proxy / platform): an in-process counter cannot work on runtimes without
 * shared memory between instances. The in-band defenses are mandatory client
 * authentication, the fixed unknown_user_id wording, and the per-subject
 * pending-request cap (cibaConfig in config.ts).
 *
 * With the mtls extension, the (feature: mtls) block before client
 * authentication compares the client certificate of the request with the
 * certificates of a client registered with self_signed_tls_client_auth, or
 * with the subject of a client registered with tls_client_auth, and
 * [authenticate-client] takes its result as the authentication of the client
 * (RFC 8705 §2.1 / §2.2).
 */
export const backchannelAuthenticationApp = new Hono<{ Variables: Record<string, any> }>();

backchannelAuthenticationApp.post('/', async (c) => sendResponse(c, await requestBackchannelAuthentication(dependenciesOf(c), c.req.raw)));

/**
 * バックチャネル認証エンドポイントのステップを順に呼び、`auth_req_id` を返すレスポンスかエラーレスポンスの記述を返す。
 */
async function requestBackchannelAuthentication(deps: ProviderDependencies, request: Request): Promise<EndpointResponse> {
  try {
    // [parse-request] バックチャネル認証リクエストを解析する — CIBA Core 1.0 §7.1
    const { params, authorization } = parseBackchannelAuthenticationRequest(await backchannelAuthenticationRequestOf(request));

    const mutualTls = undefined;

    // [authenticate-client] クライアントを認証する — CIBA Core 1.0 §7.1
    const client = await authenticateCibaClient(deps, params, authorization, mutualTls);

    // [validate-client-scope] 要求されたスコープを登録内容と照合する — RFC 7591 §2 / RFC 6749 §3.3
    validateCibaClientScope(params, client);

    // [create-request] login_hint のユーザーで保留リクエストを作る — CIBA Core 1.0 §7.1 - §7.3
    const cibaResponse = await createBackchannelAuthenticationRequest(deps, params, client);

    // [respond] auth_req_id で応答する（no-store） — CIBA Core 1.0 §7.3
    return respondBackchannelAuthentication(cibaResponse);
  } catch (error) {
    return respondBackchannelAuthenticationError(error);
  }
}
