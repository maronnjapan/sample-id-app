import {
  buildAccessTokenPayload,
  createJwtAccessTokenIssuer,
  createOpaqueAccessTokenIssuer,
  type AccessTokenIssuer,
  type SigningKey,
} from '@maronn-openid-connect/core';
import {
  WAG_DRAFT_02_GRANT_TYPE,
  WagDraft02Error,
  decodeWagDraft02Assertion,
  matchWagDraft02Registration,
  omitWagDraft02Nickname,
  parseWagDraft02Params,
  resolveWagDraft02ExpiresIn,
  resolveWagDraft02Resource,
  resolveWagDraft02Scope,
  validateWagDraft02Claims,
  validateWagDraft02Registrations,
  verifyWagDraft02Signature,
  wagDraft02AgentSubject,
  type DecodedWagDraft02Assertion,
  type ParsedWagDraft02Params,
} from '@maronn-openid-connect/experimental/wag-draft-02';
import type { VerifyPresentedClientCredentialDependencies } from '../../../client-auth.js';
import type { ProviderDependencies } from '../../../dependencies.js';
import type { EndpointResponse } from '../../../endpoints/response.js';
import { step } from '../../../endpoints/step.js';
import { type TokenRequestBody, TokenEndpointError } from '../../../endpoints/token/response.js';
import { authenticateTokenClient } from '../../../endpoints/token/steps/authenticate-client.js';
import { respondToken } from '../../../endpoints/token/steps/respond.js';
import { features } from '../../enabled.js';
import { resolveWagDraft02IssuerKeys, wagDraft02Config } from '../config.js';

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
 * 提示された Workload Authorization Grant（WAG）を、その Agent のアクセストークンに引き換える。
 *
 * `grant_type` が `jwt-bearer` グラントの URN（RFC 7523 §2.1）で、アサーションの `typ` が `oauth-wag+jwt` のときに応答し、ほかのグラントタイプには `undefined` を返す。
 * `undefined` のときは、パイプラインは次のブロックに移る。
 * `typ` がほかの値のアサーション（と、`assertion` のないリクエスト、JWS として読めないアサーション）は、有効な機能の中に `jwt-bearer` を受けるほかの機能（`id-jag`）があれば `undefined` を返してそこへ渡し、なければ拒否する（draft-02 §6.1 の MUST）。
 *
 * パイプラインは、このステップをクライアントの認証より前に実行する。
 * WAG のトークンリクエストにはクライアント認証が要らず、Agent ごとのクライアントの登録を求めてはならないからである（draft-02 §5 の MUST NOT）。
 * `client_id` には意味を持たせない。
 * リクエストがクライアントの資格情報を送ったときだけ、クライアントの認証のステップ（`authenticateTokenClient()`）で検証する（RFC 7523 §3.1 の MUST）。
 *
 * 検証は次の順で、それぞれ `@maronn-openid-connect/experimental/wag-draft-02` の独立した関数である。一つずつ差し替えたり、間に独自の確認を挟んだりできる。
 * 1. 登録の一覧（`wagDraft02Config.registrations`）を検査し、アサーションに一致する登録を一つ探す（draft-02 §6.1、§6.3）。
 * 2. 一致した登録の鍵でだけ、署名を検証する（draft-02 §6.1）。
 * 3. クレームを検証する。`aud` は、この OP の issuer identifier か、トークンエンドポイントの URL である（draft-02 §5.1）。
 * 4. 登録の方針（`permissions`）に、`nickname` を取り除いたクレームを渡し、リクエストの `resource` と `scope` を、方針が許可した範囲と照らす（draft-02 §6.2）。`resource` は必須である。
 *
 * 検証を通れば、設定の `accessTokenFormat` の形式でアクセストークンを発行してストアに保存し、200 で返す。
 * - `sub` と `client_id` は、どちらも `<登録の id>:<アサーションの sub>` である（draft-02 §4）。
 * - `aud` は、求められたリソースだけである（draft-02 §5 の SHOULD）。UserInfo エンドポイントは入れない。
 * - 有効期間は、設定の `accessTokenExpiresIn` と、アサーションを受け付けられる残りの時間の、短いほうである（draft-02 §5 の SHOULD NOT）。
 * - `token_type` は `Bearer` である。`dpop` の機能があっても、鍵に束縛しない。
 * - リフレッシュトークンは発行しない（draft-02 §5 の MUST NOT）。ID トークンも発行しない。
 * - `nickname` は、トークンにもレコードにも入れない（draft-02 §10）。
 * - 受け付けた `jti` は覚えない。同じアサーションは、有効期間のあいだ何度でも提示できる（draft-02 §9）。
 *
 * 失敗したときの `error_description` は、誰が対処すべきか（認可サーバーの管理者か、プラットフォームか）で始まる（draft-02 §7）。
 * `wagDraft02Config.errorUris` に対処すべき側のリンクがあれば、`error_uri` に入れる。
 * 登録の一覧が検査に落ちるときと、鍵を取得できないときは、その例外をそのまま投げる（トークンエンドポイントが 500 の `server_error` で応答する）。
 *
 * 実験的な機能である `@maronn-openid-connect/experimental` を使う。
 * その API は安定しておらず、リリースの間で互換性のない変更がありうるので、本番のコードで使うときはバージョンを固定する。
 * 従っているのは IETF の個人ドラフトの第 2 版であり、仕様そのものも変わりうる。
 *
 * @spec WAG draft-02 §5
 * @spec WAG draft-02 §6.1
 * @spec WAG draft-02 §6.2
 * @spec WAG draft-02 §7
 * @spec RFC 7523 §2.1
 * @spec RFC 7523 §3.1
 * @throws {TokenEndpointError} 400 の `invalid_grant`、`invalid_request`、`invalid_scope`、`invalid_target`: アサーションやリクエストが検証を通らないとき
 * @throws {TokenError} 401 の `invalid_client`: リクエストが送ったクライアントの資格情報が正しくないとき
 */
export async function redeemWagDraft02(
  deps: Pick<ProviderDependencies, 'accessTokenStore' | 'config' | 'signingKeys' | 'tokenClientResolver'> &
    VerifyPresentedClientCredentialDependencies,
  params: TokenRequestBody,
  authorization: string,
): Promise<EndpointResponse | undefined> {
  if (params.grant_type !== WAG_DRAFT_02_GRANT_TYPE) return undefined;

  try {
    // リクエストを読み、アサーションを復号して、`typ` が `oauth-wag+jwt` であることを確かめる（draft-02 §6.1 の MUST）。
    // WAG でない `jwt-bearer` のリクエストは、`jwt-bearer` を受けるほかの機能（`id-jag`）があれば、そこへ渡す。
    const presented = readWagDraft02Request(params);
    if (presented === undefined) return undefined;
    const { wagRequest, assertion } = presented;

    // クライアントの資格情報を送ったリクエストは、ほかのグラントと同じ手順で検証する（RFC 7523 §3.1 の MUST）。
    // 資格情報がなければ、クライアントを認証しない（draft-02 §5）。`client_id` だけのリクエストも、ここを通らない。
    if (presentsClientCredentials(params, authorization)) {
      await authenticateTokenClient(deps, params, authorization);
    }

    const config = deps.config;

    // 登録の一覧が、一つのアサーションが二つ以上の登録に一致しない形であることを確かめる（draft-02 §6.1 の MUST）。
    // 落ちるのは設定の誤りなので、500 の `server_error` になる。
    validateWagDraft02Registrations(wagDraft02Config.registrations, {
      allowInsecureIssuers: wagDraft02Config.allowInsecureIssuers,
    });

    // アサーションに一致する登録を探す。なければ `invalid_grant` で拒否する（draft-02 §6.1 の MUST）。
    // 登録の一覧は既定で空なので、登録を足すまでは、どのアサーションもここで拒否する。
    const registration = matchWagDraft02Registration(wagDraft02Config.registrations, assertion.claims);

    // 一致した登録の issuer identifier に設定した鍵でだけ、署名を検証する（draft-02 §6.1 の MUST）。
    await verifyWagDraft02Signature({ assertion, jwks: await resolveWagDraft02IssuerKeys(registration) });

    // 必須のクレーム、`aud`、時刻を確かめる（draft-02 §5.1）。
    // `aud` は issuer identifier を受け付け（MUST）、トークンエンドポイントの URL も受け付ける（MAY）。
    // issuer identifier だけにするときは、二つ目の値を取り除く。
    const claims = validateWagDraft02Claims({
      claims: assertion.claims,
      audiences: [config.issuer, `${config.issuer}/token`],
    });

    // 登録の方針が、この Agent に許可する範囲を決める（draft-02 §6.2）。
    // 方針には `nickname` を渡さない。認可の判断に使ってはならない値だからである（draft-02 §10 の MUST NOT）。
    const permissions = await registration.permissions(omitWagDraft02Nickname(claims));

    // `resource`（RFC 8707）を求め、方針が許可したリソースであることを確かめる（draft-02 §5、§7）。
    const resource = resolveWagDraft02Resource({ requested: wagRequest.resource, permitted: permissions.resources });

    // 発行するスコープを決める。求められたスコープのすべてを方針が許可していなければ、`invalid_scope` で拒否する（draft-02 §7）。
    const scope =
      resolveWagDraft02Scope({ requested: wagRequest.scope, asserted: claims.scope, permitted: permissions.scopes }) ?? [];

    // Agent を表す値は、登録と `sub` の組である（draft-02 §4 の MUST）。
    // この認可サーバーにクライアントの登録はないので、`client_id` にも同じ値を使う。
    const agent = wagDraft02AgentSubject(registration, claims.sub);

    // アクセストークンが、アサーションを受け付けられる時刻より後まで有効にならないようにする（draft-02 §5 の SHOULD NOT）。
    const expiresIn = resolveWagDraft02ExpiresIn({
      accessTokenExpiresIn: config.accessTokenExpiresIn,
      assertionExpiresAt: claims.exp,
    });

    // 設定の `accessTokenFormat` に従って、アクセストークンの発行方式を選ぶ（既定は JWT）。
    const accessTokenIssuer: AccessTokenIssuer =
      config.accessTokenFormat === 'opaque' ? createOpaqueAccessTokenIssuer() : createJwtAccessTokenIssuer();
    // 新しいトークンには、登録された鍵のうち最初の鍵で署名する（`SigningKeyProvider` の決まり）。
    const signingKey: SigningKey = deps.signingKeys[0];

    // `aud` は、求められたリソースだけにする（draft-02 §5 の SHOULD）。
    const audience = [resource];
    const issuedAt = Math.floor(Date.now() / 1000);
    const accessTokenPayload = buildAccessTokenPayload({
      issuer: config.issuer,
      subject: agent,
      clientId: agent,
      scope,
      audience,
      expiresIn,
      issuedAt,
    });
    const accessToken = await accessTokenIssuer.issue({
      payload: accessTokenPayload,
      privateKey: signingKey.privateKey,
      keyId: signingKey.keyId,
    });

    // アクセストークンのレコードを保存し、イントロスペクションと失効のエンドポイントが読めるようにする。
    // レコードも、登録と `sub` の組で Agent を表す（draft-02 §4 の MUST）。
    await deps.accessTokenStore.set(accessToken, {
      sub: agent,
      clientId: agent,
      scope,
      expiresAt: issuedAt + expiresIn,
      iat: issuedAt,
      nbf: issuedAt,
      audience,
      issuer: config.issuer,
      jti: accessTokenPayload.jti,
    });

    // 200 でトークンレスポンスを返す。
    // リフレッシュトークンは入れない（draft-02 §5 の MUST NOT）。ID トークンも入れない。
    return respondToken({
      status: 200,
      body: {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: expiresIn,
        ...(scope.length > 0 ? { scope: scope.join(' ') } : {}),
      },
    });
  } catch (error) {
    // `WagDraft02Error` を、RFC 6749 §5.2 の形の 400 のエラーにして投げる。
    // `error_description` は、誰が対処すべきかで始まる（draft-02 §7 の SHOULD）。
    // 対処すべき側のリンクが設定にあれば、`error_uri` に入れる（draft-02 §7 の SHOULD）。
    if (error instanceof WagDraft02Error) {
      const errorUri = wagDraft02Config.errorUris[error.actor];
      throw new TokenEndpointError({
        status: error.statusCode,
        body: {
          error: error.code,
          error_description: error.errorDescription,
          ...(errorUri === undefined ? {} : { error_uri: errorUri }),
        },
      });
    }
    throw error;
  }
}

/**
 * WAG のトークンリクエストを読み、アサーションを復号して返す。
 *
 * アサーションの `typ` が `oauth-wag+jwt` であることも確かめる（draft-02 §6.1 の MUST）。
 * 署名はまだ確かめていない。ここで読むヘッダーの `typ` は、どの機能が処理するかを決めるためにだけ使う。
 *
 * WAG として読めないリクエスト（`assertion` がない、JWS として読めない、`typ` がほかの値）は、有効な機能の中に `jwt-bearer` を受けるほかの機能（`id-jag`）があれば、`undefined` を返してそこへ渡す。
 * なければ、読めなかった理由の `WagDraft02Error` をそのまま投げる。
 *
 * @returns 読んだリクエストと、復号したアサーション。ほかの機能へ渡すときは `undefined`
 * @throws {WagDraft02Error} `invalid_request`、`invalid_grant`: WAG として読めず、`jwt-bearer` を受けるほかの機能もないとき
 * @spec WAG draft-02 §6.1
 * @spec RFC 7523 §2.1
 */
function readWagDraft02Request(
  params: TokenRequestBody,
): { wagRequest: ParsedWagDraft02Params; assertion: DecodedWagDraft02Assertion } | undefined {
  try {
    const wagRequest = parseWagDraft02Params(params);
    return { wagRequest, assertion: decodeWagDraft02Assertion(wagRequest.assertion) };
  } catch (error) {
    const answeredByAnotherFeature = features.some(
      (feature) => feature.id !== meta.feature && (feature.token?.grants ?? []).includes(WAG_DRAFT_02_GRANT_TYPE),
    );
    if (error instanceof WagDraft02Error && answeredByAnotherFeature) return undefined;
    throw error;
  }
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
