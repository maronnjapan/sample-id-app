import {
  extractClientCredentials,
  resolveAuthenticatedTokenClient,
  validateClientAuthMethod,
} from '@maronn-openid-connect/core';
import { verifyPresentedClientCredential, type VerifyPresentedClientCredentialDependencies } from '../../../../../client-auth.js';
import { step } from '../../../../../endpoints/step.js';
import type { ProviderDependencies } from '../../../../../dependencies.js';

export const meta = step({
  id: 'authenticate-client',
  endpoint: 'revocation',
  feature: 'revocation',
  kind: 'validate',
  label: 'クライアントを認証する',
  spec: 'RFC 7009 §2.1 / OAuth 2.1 §2.3',
  function: 'authenticateRevocationClient',
  consumes: ['params', 'authorization'],
  produces: ['authenticatedClientId'],
  removable: false,
});

/**
 * クライアントを認証し、その `client_id` を返す。
 *
 * 認証の手順はトークンエンドポイントと同じである（OAuth 2.1 §2.3、OIDC Core 1.0 §9）。
 * `private_key_jwt` のクライアントアサーションの `aud` には、このエンドポイントの URL か issuer を求める。
 * `token_endpoint_auth_method` を `none` で登録したパブリッククライアントは、`client_id` だけで通る（RFC 7009 §2.1）。
 * 認証に失敗すると、中で呼ぶ core の関数が `TokenError`（`invalid_client` など）を投げる。
 *
 * @spec RFC 7009 §2.1
 * @spec OAuth 2.1 §2.3
 * @spec OIDC Core 1.0 §9
 */
export async function authenticateRevocationClient(
  deps: Pick<ProviderDependencies, 'tokenClientResolver'> & VerifyPresentedClientCredentialDependencies,
  params: Record<string, string>,
  authorization: string,
): Promise<string> {
  const tokenClientResolver = deps.tokenClientResolver;
  const presentedCredentials = extractClientCredentials({
    params,
    authorizationHeader: authorization,
  });
  const revokingClient = await resolveAuthenticatedTokenClient(
    presentedCredentials.clientId,
    tokenClientResolver,
  );
  validateClientAuthMethod(revokingClient, presentedCredentials);
  await verifyPresentedClientCredential(deps, revokingClient, presentedCredentials, '/revoke');
  return presentedCredentials.clientId;
}
