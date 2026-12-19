/**
 * Workload Authorization Grant（WAG）の引き換え（draft-carleton-workload-authz-grant-02 §5 / §6 / §7）。
 *
 * トークンエンドポイントの二つのブロックが、ここの `redeemPresentedWagDraft02()` を呼ぶ。
 * - `dispatch-wag-draft-02`（クライアントの認証の前）: クライアントの資格情報を送らないリクエスト
 * - `dispatch-authenticated-wag-draft-02`（クライアントの認証の後）: 資格情報を送り、クライアントの認証を通ったリクエスト
 *
 * どちらのブロックから呼んでも、検証することと、発行するアクセストークンは同じである。
 * WAG のリクエストの `client_id` と、認証したクライアントには、意味を持たせないからである（draft-02 §5）。
 */
import {
  buildAccessTokenPayload,
  createJwtAccessTokenIssuer,
  createOpaqueAccessTokenIssuer,
  type AccessTokenIssuer,
  type SigningKey,
} from '../../core/index.js';
import {
  WAG_DRAFT_02_GRANT_TYPE,
  WagDraft02Error,
  decodeWagDraft02Assertion,
  matchWagDraft02Registration,
  omitWagDraft02Nickname,
  parseWagDraft02Params,
  resolveWagDraft02ExpiresIn,
  validateWagDraft02Claims,
  validateWagDraft02Registrations,
  verifyWagDraft02Signature,
  wagDraft02AgentSubject,
  type DecodedWagDraft02Assertion,
  type ParsedWagDraft02Params,
} from '@maronn-openid-connect/experimental/wag-draft-02';
import type { ProviderDependencies } from '../../dependencies.js';
import type { EndpointResponse } from '../../endpoints/response.js';
import { type TokenRequestBody, TokenEndpointError } from '../../endpoints/token/response.js';
import { respondToken } from '../../endpoints/token/steps/respond.js';
import { features } from '../enabled.js';
import { resolveWagDraft02IssuerKeys, wagDraft02Config } from './config.js';
// [このサンプルで足したところ] jti の再提示の拒否、中央 IdP の判定、判定の記録。
import { contextOfPresentedWag, recordDecision, type DecisionContext } from '../../../decision-log.js';
import { decideCentralIdpGrant } from '../../../policy.js';
import { rejectReplayedWagDraft02 } from '../../../replay.js';
import { wagDraft02 } from './feature.js';

/** WAG の引き換えが使う依存。 */
export type RedeemWagDraft02Dependencies = Pick<ProviderDependencies, 'accessTokenStore' | 'config' | 'signingKeys'>;

/**
 * `jwt-bearer` グラントのリクエストが提示した Workload Authorization Grant（WAG）を、その Agent のアクセストークンに引き換える。
 *
 * 呼ぶ側（トークンエンドポイントの WAG のブロック）が、`grant_type` が `jwt-bearer` グラントの URN（RFC 7523 §2.1）であることを確かめてから呼ぶ。
 * アサーションの `typ` が `oauth-wag+jwt` のときに応答する。
 * `typ` がほかの値のアサーション（と、`assertion` のないリクエスト、JWS として読めないアサーション）は、有効な機能の中に `jwt-bearer` を受けるほかの機能（`id-jag`）があれば `undefined` を返してそこへ渡し、なければ拒否する（draft-02 §6.1 の MUST）。
 *
 * クライアントは認証しない。`client_id` も読まない（draft-02 §5）。
 * リクエストが送ったクライアントの資格情報は、呼ぶ前に、クライアントの認証のブロックが検証している（RFC 7523 §3.1 の MUST）。
 *
 * 検証は次の順で、それぞれ `@maronn-openid-connect/experimental/wag-draft-02` の独立した関数である。一つずつ差し替えたり、間に独自の確認を挟んだりできる。
 * 1. 登録の一覧（`wagDraft02Config.registrations`）を検査し、アサーションに一致する登録を一つ探す（draft-02 §6.1、§6.3）。
 * 2. 一致した登録の鍵でだけ、署名を検証する（draft-02 §6.1）。
 * 3. クレームを検証する。`aud` は、この OP の issuer identifier か、トークンエンドポイントの URL である（draft-02 §5.1）。
 * 4. [このサンプルで変えたところ] 登録の方針（`permissions`）の代わりに、中央 IdP の変換表と個別設定で、リクエストの `resource` と `scope` から、発行するリソースとスコープを決める（src/policy.ts）。`resource` は必須である。
 * 5. [このサンプルで足したところ] 判定を、成功しても拒否しても記録する（src/decision-log.ts）。
 *
 * 検証を通れば、設定の `accessTokenFormat` の形式でアクセストークンを発行してストアに保存し、200 で返す。
 * - `sub` と `client_id` は、どちらも `<登録の id>:<アサーションの sub>` である（draft-02 §4）。
 * - `aud` は、求められたリソースだけである（draft-02 §5 の SHOULD）。UserInfo エンドポイントは入れない。
 * - 有効期間は、設定の `accessTokenExpiresIn` と、アサーションを受け付けられる残りの時間の、短いほうである（draft-02 §5 の SHOULD NOT）。
 * - `token_type` は `Bearer` である。`dpop` や `mtls` の機能があっても、鍵にもクライアント証明書にも束縛しない。
 * - リフレッシュトークンは発行しない（draft-02 §5 の MUST NOT）。ID トークンも発行しない。
 * - `nickname` は、トークンにもレコードにも入れない（draft-02 §10）。
 * - [このサンプルで変えたところ] 署名とクレームを確かめた WAG の `jti` を覚え、同じアサーションの再提示を `invalid_grant` で拒否する（draft-02 §9。src/replay.ts）。リソースと scope の判定で拒否した WAG も、使用済みになる。
 *
 * 設定の `requireSenderConstrainedAccessTokens` が `true` の OP では、WAG を引き換えない。
 * その OP は送信者制約のあるアクセストークンだけを発行し（FAPI 2.0 Security Profile §5.3.2.1）、WAG のアクセストークンは送信者制約のない `Bearer` だからである。
 * アサーションを検証する前に、400 の `invalid_request` で拒否する。対処すべき側は、設定を決めた認可サーバーの管理者である。
 * `typ` がほかの値のアサーションをほかの機能へ渡すことは、設定が `true` でも変わらない。
 *
 * 失敗したときの `error_description` は、誰が対処すべきか（認可サーバーの管理者か、プラットフォームか）で始まる（draft-02 §7）。
 * `wagDraft02Config.errorUris` に対処すべき側のリンクがあれば、`error_uri` に入れる。
 * 登録の一覧が検査に落ちるときと、鍵を取得できないときは、その例外をそのまま投げる（トークンエンドポイントが 500 の `server_error` で応答する）。
 *
 * 実験的な機能である `@maronn-openid-connect/experimental` を使う。
 * その API は安定しておらず、リリースの間で互換性のない変更がありうるので、本番のコードで使うときはバージョンを固定する。
 * 従っているのは IETF の個人ドラフトの第 2 版であり、仕様そのものも変わりうる。
 *
 * @returns トークンレスポンス。ほかの機能へ渡すときは `undefined`
 * @spec WAG draft-02 §5
 * @spec WAG draft-02 §6.1
 * @spec WAG draft-02 §6.2
 * @spec WAG draft-02 §7
 * @spec RFC 7523 §2.1
 * @spec FAPI 2.0 Security Profile §5.3.2.1
 * @throws {TokenEndpointError} 400 の `invalid_grant`、`invalid_request`、`invalid_scope`、`invalid_target`: アサーションやリクエストが検証を通らないとき
 * @throws {TokenEndpointError} 400 の `invalid_request`: 設定の `requireSenderConstrainedAccessTokens` が `true` のとき
 */
export async function redeemPresentedWagDraft02(
  deps: RedeemWagDraft02Dependencies,
  params: TokenRequestBody,
): Promise<EndpointResponse | undefined> {
  // [このサンプルで足したところ] 判定の記録。分かったことを順に書き足し、最後に、発行したか拒否したかを残す。
  const decision: DecisionContext = { verified: false };
  try {
    // リクエストを読み、アサーションを復号して、`typ` が `oauth-wag+jwt` であることを確かめる（draft-02 §6.1 の MUST）。
    // WAG でない `jwt-bearer` のリクエストは、`jwt-bearer` を受けるほかの機能（`id-jag`）があれば、そこへ渡す。
    const presented = readWagDraft02Request(params);
    if (presented === undefined) return undefined;
    const { wagRequest, assertion } = presented;
    // [このサンプルで足したところ] リクエストとアサーションから分かることを、判定の記録に書く。署名はまだ確かめていない。
    Object.assign(decision, contextOfPresentedWag(wagRequest, assertion.claims));

    const config = deps.config;

    // 送信者制約のあるアクセストークンだけを発行する設定の OP では、WAG を引き換えない（FAPI 2.0 Security Profile §5.3.2.1）。
    // WAG で発行するアクセストークンは、DPoP の鍵にもクライアント証明書にも束縛しない `Bearer` だからである。
    // 設定を決めるのは認可サーバーの管理者なので、対処すべき側は管理者である（draft-02 §7 の SHOULD）。
    if (config.requireSenderConstrainedAccessTokens) {
      throw new WagDraft02Error(
        'invalid_request',
        'administrator',
        'this authorization server issues only sender-constrained access tokens, and the access token of a Workload Authorization Grant is a Bearer token',
      );
    }

    // 登録の一覧が、一つのアサーションが二つ以上の登録に一致しない形であることを確かめる（draft-02 §6.1 の MUST）。
    // 落ちるのは設定の誤りなので、500 の `server_error` になる。
    validateWagDraft02Registrations(wagDraft02Config.registrations, {
      allowInsecureIssuers: wagDraft02Config.allowInsecureIssuers,
    });

    // アサーションに一致する登録を探す。なければ `invalid_grant` で拒否する（draft-02 §6.1 の MUST）。
    // 登録の一覧は既定で空なので、登録を足すまでは、どのアサーションもここで拒否する。
    const registration = matchWagDraft02Registration(wagDraft02Config.registrations, assertion.claims);
    decision.registration = registration.id;

    // 一致した登録の issuer identifier に設定した鍵でだけ、署名を検証する（draft-02 §6.1 の MUST）。
    await verifyWagDraft02Signature({ assertion, jwks: await resolveWagDraft02IssuerKeys(registration) });

    // 必須のクレーム、`aud`、時刻を確かめる（draft-02 §5.1）。
    // `aud` は issuer identifier を受け付け（MUST）、トークンエンドポイントの URL も受け付ける（MAY）。
    // issuer identifier だけにするときは、二つ目の値を取り除く。
    const claims = validateWagDraft02Claims({
      claims: assertion.claims,
      audiences: [config.issuer, `${config.issuer}/token`],
    });
    decision.verified = true;

    // [このサンプルで足したところ] 受け付けた jti を覚え、同じ jti の再提示を invalid_grant で拒否する。
    // 仕様では決まっていない（draft-02 §9。RFC 7523 §3 では MAY）ので、このサンプルで決めた（src/replay.ts）。
    rejectReplayedWagDraft02({ registration, claims });

    // [このサンプルで変えたところ] 登録の方針（permissions）の代わりに、中央 IdP の変換表と個別設定で、リソースとスコープを決める（src/policy.ts）。
    // 求められたスコープのうち、許可した分だけを発行する。一部だけでもよい（draft-02 §5.1 の MAY）。
    // `nickname` は渡さない。認可の判断に使ってはならない値だからである（draft-02 §10 の MUST NOT）。
    const { resource, scope, basis } = decideCentralIdpGrant({
      registration,
      claims: omitWagDraft02Nickname(claims),
      resource: wagRequest.resource,
      scope: wagRequest.scope,
    });
    decision.basis = basis;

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

    // [このサンプルで足したところ] 発行した判定を記録する。
    recordDecision({ ...decision, result: 'granted', scope: scope.join(' ') });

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
      // [このサンプルで足したところ] 拒否した判定を記録する。変換表で拒否したときは、その根拠も残す。
      recordDecision({
        ...decision,
        ...('basis' in error ? { basis: error.basis as DecisionContext['basis'] } : {}),
        result: 'refused',
        error: error.code,
        errorDescription: error.errorDescription,
      });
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
      (feature) => feature.id !== wagDraft02.id && (feature.token?.grants ?? []).includes(WAG_DRAFT_02_GRANT_TYPE),
    );
    if (error instanceof WagDraft02Error && answeredByAnotherFeature) return undefined;
    throw error;
  }
}
