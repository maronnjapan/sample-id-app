/**
 * Workload Authorization Grant（WAG）の受け付け — 認可サーバー側
 * draft-carleton-workload-authz-grant-02 §4〜§7 / RFC 7523 §2.1・§3
 *
 * Experimental: このモジュールの API は安定していない。破壊的変更があり得る。
 * 従っているのは IETF の個人ドラフトの第 2 版で、版が変わればクレームや必須性が変わり得る。
 * どの版に従っているかが名前から分かるように、公開する名前のすべてに `WagDraft02` を入れている。
 *
 * トークンエンドポイントの `urn:ietf:params:oauth:grant-type:jwt-bearer` グラントで、
 * 登録した Workload Identity Provider が署名したアサーション（`typ: oauth-wag+jwt`）を検証する。
 * 検証は関数ごとに分かれていて、生成コードのステップが一つずつ順に呼ぶ:
 *
 * 1. {@link parseWagDraft02Params}: リクエストのパラメータを読む
 * 2. {@link decodeWagDraft02Assertion}: アサーションを復号し、`typ` を確かめる
 * 3. {@link validateWagDraft02Registrations} / {@link matchWagDraft02Registration}: 登録を照合する
 * 4. {@link verifyWagDraft02Signature}: 一致した登録の鍵で署名を検証する
 * 5. {@link validateWagDraft02Claims}: クレームを検証する
 * 6. {@link resolveWagDraft02Resource} / {@link resolveWagDraft02Scope}: 方針と照らして発行する範囲を決める
 * 7. {@link resolveWagDraft02ExpiresIn} / {@link wagDraft02AgentSubject}: 有効期間と Agent を表す値を決める
 *
 * 鍵の取得（JWK Set の URL からの取得）、トークンの発行と保存はしない。
 * 3 と 4 の間で鍵を用意するのも、core の関数でトークンを発行するのも、呼び出し側（生成コード）である。
 * アサーションの中身（`jku` ヘッダーなど）から鍵の場所を決める経路はない（RFC 8725 §3.10）。
 */
import {
  importJwkForJwsVerification,
  type Jwk,
  type JwkSet,
} from '@maronn-openid-connect/core';
import { WagDraft02Error } from './errors.js';

/** RFC 7523 §2.1: JWT を認可グラントとして使うグラントタイプ。WAG はこのグラントタイプで提示する（draft-02 §5）。 */
export const WAG_DRAFT_02_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

/** draft-02 §5.1: WAG の JOSE ヘッダーの `typ`。 */
export const WAG_DRAFT_02_JWT_TYP = 'oauth-wag+jwt';

/** draft-02 §8 / §11.2: メタデータの `authorization_grant_profiles_supported` に載せる値。 */
export const WAG_DRAFT_02_GRANT_PROFILE = 'urn:ietf:params:oauth:grant-profile:wag';

/** draft-02 §5 / §11.2: WAG を表すトークンタイプ。この認可サーバーの役割では使わない（Workload Identity Provider が使う）。 */
export const WAG_DRAFT_02_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:wag';

/**
 * 時刻のずれの許容（秒）。
 * RFC 8725 §3.8 に沿って数分以内に留める。core の ID トークンの検証と同じ 60 秒。
 */
export const WAG_DRAFT_02_CLOCK_SKEW_SEC = 60;

/**
 * Workload Identity Provider の登録（draft-02 §2、§6）のうち、照合に使う部分。
 *
 * 生成コードの設定は、これに鍵（`jwks` か `jwksUri`）と方針（`permissions`）を足して持つ。
 */
export interface WagDraft02Registration {
  /**
   * 登録の名前。英数字と `.`、`_`、`-` だけを使い、登録の間で重複させない。
   * Agent を表す値（{@link wagDraft02AgentSubject}）の前半になる。
   */
  id: string;
  /** Workload Identity Provider の issuer identifier。アサーションの `iss` と文字列としてそのまま比べる。 */
  issuer: string;
  /**
   * 複数の Workload Identity Provider が一つの issuer identifier を共有するときに、
   * この登録の Workload Identity Provider を見分けるクレームの名前と値（draft-02 §6.3）。
   */
  tenant?: { claim: string; value: string };
}

/** 検証済みのトークンリクエストのパラメータ。 */
export interface ParsedWagDraft02Params {
  assertion: string;
  /** 空白区切りの `scope`。省略されたら undefined */
  scope?: string;
  /** `resource`（RFC 8707）。省略されたら undefined */
  resource?: string;
}

/** 復号したアサーション。署名はまだ検証していない。 */
export interface DecodedWagDraft02Assertion {
  header: Record<string, unknown>;
  claims: Record<string, unknown>;
  /** 署名の対象（`<ヘッダー>.<ペイロード>`） */
  signingInput: string;
  /** 署名（base64url） */
  signature: string;
}

/** 検証を通ったアサーションのクレーム（draft-02 §5.1）。ほかのクレームもそのまま持つ。 */
export interface WagDraft02Claims {
  iss: string;
  /** Agent Identifier（draft-02 §4）。大文字と小文字を区別する文字列 */
  sub: string;
  aud: string | string[];
  exp: number;
  iat: number;
  jti: string;
  scope?: string;
  [claim: string]: unknown;
}

/** 登録の方針が、一つの Agent に許可する範囲（draft-02 §6.2）。 */
export interface WagDraft02Permissions {
  scopes: readonly string[];
  resources: readonly string[];
}

/**
 * アサーションの JOSE ヘッダーにあってはならない、鍵そのものや鍵の場所を運ぶパラメータ。
 * 署名は、登録に設定した鍵でだけ検証する（draft-02 §6.1、RFC 8725 §3.10）。
 */
const FORBIDDEN_KEY_HEADERS = ['jwk', 'jku', 'x5c', 'x5u'] as const;

/**
 * WAG のトークンリクエストのパラメータを読み、必要な値を返す。
 *
 * `assertion` がないときは、`invalid_request` の {@link WagDraft02Error} を投げる。
 * 値は前後の空白を取り除いて使い、空文字列や空白だけの値は、送られなかったものとして扱う。
 * `client_id` は読まない。draft-02 §5 は `client_id` に意味を持たせていない。
 *
 * @throws {WagDraft02Error} `invalid_request`: `assertion` がないとき
 * @spec RFC 7523 §2.1
 * @spec WAG draft-02 §5
 */
export function parseWagDraft02Params(params: Record<string, string | undefined>): ParsedWagDraft02Params {
  const assertion = optional(params['assertion']);
  if (assertion === undefined) {
    throw new WagDraft02Error('invalid_request', 'platform', 'assertion is required');
  }
  const scope = optional(params['scope']);
  const resource = optional(params['resource']);
  return {
    assertion,
    ...(scope === undefined ? {} : { scope }),
    ...(resource === undefined ? {} : { resource }),
  };
}

/**
 * アサーションを復号し、`typ` が `oauth-wag+jwt` であることを確かめて返す。
 *
 * コンパクト形式の JWS として読めないとき、または JOSE ヘッダーの `typ` が `oauth-wag+jwt` でないときは、`invalid_grant` の {@link WagDraft02Error} を投げる。
 * `typ` は RFC 7515 §4.1.9 の比べ方で比べる（大文字と小文字を区別せず、`application/` の接頭辞を省いた形と同じに扱う）。
 * 署名は検証しない。返す値は、{@link verifyWagDraft02Signature} を通すまで信頼してはならない。
 *
 * @throws {WagDraft02Error} `invalid_grant`: JWS として読めないとき、または `typ` が `oauth-wag+jwt` でないとき
 * @spec WAG draft-02 §5.1
 * @spec WAG draft-02 §6.1
 * @spec RFC 7515 §4.1.9
 */
export function decodeWagDraft02Assertion(assertion: string): DecodedWagDraft02Assertion {
  const parts = assertion.split('.');
  if (parts.length !== 3) {
    throw invalidAssertion('the assertion is not a JWS in compact serialization');
  }
  const [headerB64, claimsB64, signature] = parts as [string, string, string];

  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = parseBase64UrlJson(headerB64);
    claims = parseBase64UrlJson(claimsB64);
  } catch {
    throw invalidAssertion('the assertion is not a JWS in compact serialization');
  }

  if (!isWagDraft02Typ(header['typ'])) {
    throw invalidAssertion(`the assertion typ must be ${WAG_DRAFT_02_JWT_TYP}`);
  }

  return { header, claims, signingInput: `${headerB64}.${claimsB64}`, signature };
}

/**
 * 登録の一覧が、一つのアサーションが二つ以上の登録に一致しない形であることを確かめる。
 *
 * 次のどれかに当たると `Error` を投げる。設定の誤りなので、OAuth のエラーではない（呼び出し側は 500 で応答する）。
 * - `id` が英数字と `.`、`_`、`-` だけでない、または重複している
 * - `issuer` が、`https` のスキームで、クエリもフラグメントもない URL でない（draft-02 §5.1）。
 *   `allowInsecureIssuers` が true のときは `http` も許す（開発用）
 * - `tenant` の `claim` か `value` が空である
 * - 同じ `issuer` の登録が二つ以上あるのに、そのすべてが同じ名前のクレームを、互いに違う値で名指ししていない（draft-02 §6.1 の MUST）
 *
 * @throws {Error} 登録の一覧が上のどれかに当たるとき
 * @spec WAG draft-02 §6.1
 * @spec WAG draft-02 §6.3
 */
export function validateWagDraft02Registrations(
  registrations: readonly WagDraft02Registration[],
  options: { allowInsecureIssuers?: boolean } = {},
): void {
  const ids = new Set<string>();
  const byIssuer = new Map<string, WagDraft02Registration[]>();
  for (const registration of registrations) {
    if (!/^[A-Za-z0-9._-]+$/.test(registration.id)) {
      throw new Error(`WAG registration id "${registration.id}" must consist of letters, digits, ".", "_" and "-"`);
    }
    if (ids.has(registration.id)) {
      throw new Error(`WAG registration id "${registration.id}" is used more than once`);
    }
    ids.add(registration.id);

    if (!isIssuerIdentifier(registration.issuer, options.allowInsecureIssuers === true)) {
      throw new Error(
        `WAG registration "${registration.id}": issuer must be an https URL with no query or fragment component`,
      );
    }
    if (registration.tenant && (registration.tenant.claim === '' || registration.tenant.value === '')) {
      throw new Error(`WAG registration "${registration.id}": tenant needs a claim name and a value`);
    }
    byIssuer.set(registration.issuer, [...(byIssuer.get(registration.issuer) ?? []), registration]);
  }

  for (const [issuer, group] of byIssuer) {
    if (group.length === 1) continue;
    const claim = group[0]?.tenant?.claim;
    const values = new Set(group.map((registration) => registration.tenant?.value));
    const sameClaim = claim !== undefined && group.every((registration) => registration.tenant?.claim === claim);
    if (!sameClaim || values.size !== group.length) {
      throw new Error(
        `WAG registrations that share the issuer ${issuer} must all name the same tenant claim with different values`,
      );
    }
  }
}

/**
 * アサーションに一致する Workload Identity Provider の登録を返す。
 *
 * 一致するのは、アサーションの `iss` が登録の `issuer` と文字列としてそのまま等しく（RFC 7523 §3 の Simple String Comparison）、登録がクレームを名指ししている（`tenant`）ときは、アサーションがそのクレームを登録した値で持っているときである。
 * 名指ししたクレームがないアサーションと、別の値を持つアサーションは、その登録に一致しない（draft-02 §6.3）。
 *
 * 一致する登録がなければ、`invalid_grant` の {@link WagDraft02Error} を投げる。対処すべき側は認可サーバーの管理者である（draft-02 §7）。
 * {@link validateWagDraft02Registrations} を通った一覧では、二つ以上の登録に一致することはない。一致したときは、設定の誤りとして `Error` を投げる。
 *
 * @throws {WagDraft02Error} `invalid_grant`: `iss` がないとき（対処すべき側はプラットフォーム）、一致する登録がないとき（対処すべき側は管理者）
 * @throws {Error} 二つ以上の登録に一致したとき
 * @spec WAG draft-02 §6.1
 * @spec WAG draft-02 §6.3
 */
export function matchWagDraft02Registration<Registration extends WagDraft02Registration>(
  registrations: readonly Registration[],
  claims: Record<string, unknown>,
): Registration {
  const iss = claims['iss'];
  if (typeof iss !== 'string' || iss === '') {
    throw invalidAssertion('the assertion has no iss claim');
  }
  const matched = registrations.filter(
    (registration) =>
      registration.issuer === iss &&
      (registration.tenant === undefined || claims[registration.tenant.claim] === registration.tenant.value),
  );
  if (matched.length > 1) {
    throw new Error(`The assertion matches more than one WAG registration for the issuer ${iss}`);
  }
  const [registration] = matched;
  if (registration === undefined) {
    throw new WagDraft02Error(
      'invalid_grant',
      'administrator',
      'no Workload Identity Provider registration matches the assertion',
    );
  }
  return registration;
}

/**
 * アサーションの署名を、一致した登録の鍵で検証する。
 *
 * 次のどれかに当たると、`invalid_grant` の {@link WagDraft02Error} を投げる。
 * - JOSE ヘッダーの `alg` がない、または `none` である
 * - JOSE ヘッダーに、鍵そのものや鍵の場所（`jwk`、`jku`、`x5c`、`x5u`）がある
 * - `jwks` のどの鍵でも署名を検証できない
 *
 * 検証に使う鍵は、呼び出し側が、一致した登録の issuer identifier について設定した、または取得した JWK Set（`jwks`）だけである（draft-02 §6.1 の MUST）。
 * ヘッダーの `kid` は、その中から候補を選ぶためにだけ使う。`kid` がなければ、すべての鍵を候補にする。
 * 鍵は、ヘッダーの `alg` で使ってよい鍵だけを使う（core の `importJwkForJwsVerification()`、RFC 8725 §3.1）。
 *
 * @throws {WagDraft02Error} `invalid_grant`: 上のどれかに当たるとき
 * @spec WAG draft-02 §6.1
 * @spec RFC 8725 §3.1
 */
export async function verifyWagDraft02Signature(options: {
  assertion: DecodedWagDraft02Assertion;
  jwks: JwkSet;
}): Promise<void> {
  const { header, signingInput, signature } = options.assertion;

  const alg = header['alg'];
  if (typeof alg !== 'string' || alg === '' || alg.toLowerCase() === 'none') {
    throw invalidAssertion('the assertion alg is missing or "none"');
  }
  for (const field of FORBIDDEN_KEY_HEADERS) {
    if (field in header) {
      throw invalidAssertion(`the assertion JOSE header must not carry ${field}`);
    }
  }

  const kid = header['kid'];
  const candidates =
    typeof kid === 'string' ? options.jwks.keys.filter((key) => key.kid === kid) : options.jwks.keys;
  for (const jwk of candidates) {
    if (await verifyWithJwk(signingInput, signature, jwk, alg)) return;
  }
  throw invalidAssertion(
    'the assertion signature cannot be verified with the keys registered for its issuer',
  );
}

/**
 * アサーションのクレームを検証して返す。
 *
 * 次のどれかに当たると、`invalid_grant` の {@link WagDraft02Error} を投げる。
 * - `iss`、`sub`、`jti` が、空でない文字列でない
 * - `aud` が、`audiences`（この認可サーバーの issuer identifier と、受け付けるならトークンエンドポイントの URL）のどれかと一致する一つの値でない。
 *   文字列か、要素が一つの配列を受け付け、要素が二つ以上の配列は拒否する（draft-02 §5.1 の「single value」）
 * - `exp`、`iat` が数値でない、`exp` を過ぎている、`iat` が未来である、`nbf` があるのにその時刻になっていない。
 *   時刻のずれは {@link WAG_DRAFT_02_CLOCK_SKEW_SEC} 秒まで許す
 * - `scope` があるのに文字列でない
 *
 * `nickname` は読まない。表示のためだけの値で、検証にも認可にも使わない（draft-02 §5.1、§10）。
 * `jti` は、あることだけを確かめる。受け付けた `jti` を覚えて再提示を拒否することは、呼び出し側に任せる（draft-02 §9）。
 *
 * @throws {WagDraft02Error} `invalid_grant`: 上のどれかに当たるとき
 * @spec WAG draft-02 §5.1
 * @spec RFC 7523 §3
 */
export function validateWagDraft02Claims(options: {
  claims: Record<string, unknown>;
  audiences: readonly string[];
  now?: Date;
}): WagDraft02Claims {
  const { claims } = options;
  const leeway = WAG_DRAFT_02_CLOCK_SKEW_SEC;

  const iss = claims['iss'];
  if (typeof iss !== 'string' || iss === '') {
    throw invalidAssertion('the assertion has no iss claim');
  }
  const sub = claims['sub'];
  if (typeof sub !== 'string' || sub === '') {
    throw invalidAssertion('the assertion has no sub claim');
  }

  const aud = claims['aud'];
  const audience = Array.isArray(aud) && aud.length === 1 ? (aud[0] as unknown) : aud;
  if (typeof audience !== 'string' || !options.audiences.includes(audience)) {
    throw invalidAssertion(
      'the assertion aud must be the issuer identifier of this authorization server, as a single value',
    );
  }

  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  const exp = claims['exp'];
  if (typeof exp !== 'number') {
    throw invalidAssertion('the assertion has no exp claim');
  }
  if (exp + leeway < nowSeconds) {
    throw invalidAssertion('the assertion has expired');
  }
  const iat = claims['iat'];
  if (typeof iat !== 'number') {
    throw invalidAssertion('the assertion has no iat claim');
  }
  if (iat > nowSeconds + leeway) {
    throw invalidAssertion('the assertion iat is in the future');
  }
  const nbf = claims['nbf'];
  if (nbf !== undefined && (typeof nbf !== 'number' || nbf > nowSeconds + leeway)) {
    throw invalidAssertion('the assertion is not yet valid');
  }

  const jti = claims['jti'];
  if (typeof jti !== 'string' || jti === '') {
    throw invalidAssertion('the assertion has no jti claim');
  }
  const scope = claims['scope'];
  if (scope !== undefined && typeof scope !== 'string') {
    throw invalidAssertion('the assertion scope claim must be a string');
  }

  return { ...claims, iss, sub, aud: aud as string | string[], exp, iat, jti, ...(scope === undefined ? {} : { scope }) };
}

/**
 * アサーションのクレームから `nickname` を取り除いて返す。
 *
 * 登録の方針（`permissions`）には、この関数の返す値を渡す。
 * `nickname` は、プラットフォームで自由に書ける表示用の値で、一意でなく、変わり得て、ほかの Agent や人を装える。
 * 認可の判断にも、識別子としても使ってはならない（draft-02 §10 の MUST NOT）ので、方針の入力に入れない。
 *
 * @spec WAG draft-02 §6.2
 * @spec WAG draft-02 §10
 */
export function omitWagDraft02Nickname(claims: WagDraft02Claims): WagDraft02Claims {
  const { nickname: _nickname, ...rest } = claims;
  return rest as WagDraft02Claims;
}

/**
 * 発行するアクセストークンのリソースを決めて返す。
 *
 * `resource` パラメータ（RFC 8707）がないときと、方針が許可したリソース（`permitted`）にないときは、`invalid_target` の {@link WagDraft02Error} を投げる。
 * `resource` がないリクエストを拒否するのは、draft-02 §5 が認めている扱い（MAY）である。アクセストークンの `aud` を一つのリソースに絞るために選んでいる。
 * リソースは文字列としてそのまま比べる。
 *
 * @returns 発行するアクセストークンの `aud` にするリソース
 * @throws {WagDraft02Error} `invalid_target`: `resource` がないとき（対処すべき側はプラットフォーム）、許可していないリソースのとき（対処すべき側は管理者）
 * @spec WAG draft-02 §5
 * @spec WAG draft-02 §7
 * @spec RFC 8707 §2
 */
export function resolveWagDraft02Resource(options: {
  requested: string | undefined;
  permitted: readonly string[];
}): string {
  if (options.requested === undefined) {
    throw new WagDraft02Error('invalid_target', 'platform', 'the resource parameter is required');
  }
  if (!options.permitted.includes(options.requested)) {
    throw new WagDraft02Error(
      'invalid_target',
      'administrator',
      'the agent holds no permission for the requested resource',
    );
  }
  return options.requested;
}

/**
 * 発行するアクセストークンのスコープを決めて返す。
 *
 * アサーションの `scope` クレーム（`asserted`）が、Workload Identity Provider がこのリクエストに主張するスコープである（draft-02 §5.1）。
 * トークンリクエストの `scope` パラメータ（`requested`）は、その一部に絞るときに使える。
 * 求められたスコープ（`requested` があればその値、なければ `asserted`）のすべてが、方針が許可したスコープ（`permitted`）に含まれれば、その値（重複を除いたもの）を返す。
 * 一部だけを付けて発行することはしない。
 * どちらにも `scope` がなければ、`undefined`（スコープのないアクセストークン）を返す。
 *
 * @returns 発行するスコープ。なければ `undefined`
 * @throws {WagDraft02Error} `invalid_scope`: `requested` に `asserted` にない値があるとき（対処すべき側はプラットフォーム）、方針が許可していない値があるとき（対処すべき側は管理者）
 * @spec WAG draft-02 §5.1
 * @spec WAG draft-02 §6.2
 * @spec WAG draft-02 §7
 */
export function resolveWagDraft02Scope(options: {
  requested: string | undefined;
  asserted: string | undefined;
  permitted: readonly string[];
}): string[] | undefined {
  const asserted = splitScope(options.asserted);
  const requested = splitScope(options.requested);
  const notAsserted = requested.filter((value) => !asserted.includes(value));
  if (notAsserted.length > 0) {
    throw new WagDraft02Error(
      'invalid_scope',
      'platform',
      `the assertion does not assert the requested scope: ${notAsserted.join(' ')}`,
    );
  }

  const wanted = [...new Set(requested.length > 0 ? requested : asserted)];
  const notPermitted = wanted.filter((value) => !options.permitted.includes(value));
  if (notPermitted.length > 0) {
    throw new WagDraft02Error(
      'invalid_scope',
      'administrator',
      `the agent holds no permission for the requested scope: ${notPermitted.join(' ')}`,
    );
  }
  return wanted.length > 0 ? wanted : undefined;
}

/**
 * 発行するアクセストークンの有効期間（秒）を返す。
 *
 * 設定の有効期間（`accessTokenExpiresIn`）と、アサーションを受け付けられる残りの時間（`exp` に {@link WAG_DRAFT_02_CLOCK_SKEW_SEC} 秒を足した時刻まで）のうち、短いほうである。
 * アクセストークンは、アサーションを受け付けられる時刻より後まで有効にならない（draft-02 §5 の SHOULD NOT）。
 * 返す値は 1 秒以上である。
 *
 * @spec WAG draft-02 §5
 * @spec RFC 7521 §4.1
 */
export function resolveWagDraft02ExpiresIn(options: {
  accessTokenExpiresIn: number;
  assertionExpiresAt: number;
  now?: Date;
}): number {
  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  const remaining = options.assertionExpiresAt + WAG_DRAFT_02_CLOCK_SKEW_SEC - nowSeconds;
  return Math.max(1, Math.min(options.accessTokenExpiresIn, remaining));
}

/**
 * アクセストークンとそのレコードで Agent を表す値（`<登録の id>:<アサーションの sub>`）を返す。
 *
 * Agent のレコードは、`sub` だけでなく、Workload Identity Provider と `sub` の組に結び付けなければならない（draft-02 §4 の MUST）。
 * `sub` は、一致した登録の範囲でだけ解釈する（draft-02 §6.1 の MUST）。
 * 登録の `id` は `:` を含められない（{@link validateWagDraft02Registrations}）ので、最初の `:` で必ず二つに分けられる。
 *
 * @spec WAG draft-02 §4
 * @spec WAG draft-02 §6.1
 */
export function wagDraft02AgentSubject(registration: WagDraft02Registration, sub: string): string {
  return `${registration.id}:${sub}`;
}

/**
 * 値の前後の空白を取り除いて返す。
 *
 * `undefined`、空文字列、空白だけの値は、送られなかったものとして `undefined` を返す。
 */
function optional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

/**
 * 空白で区切ったスコープの文字列を、値の配列にして返す。
 *
 * `undefined` と空文字列は、空の配列になる。
 *
 * @spec RFC 6749 §3.3
 */
function splitScope(scope: string | undefined): string[] {
  return scope === undefined ? [] : scope.split(' ').filter((value) => value !== '');
}

/**
 * アサーションが正しくないことを表す `invalid_grant` のエラーを返す。
 *
 * 対処すべき側はプラットフォームである（draft-02 §7）。
 *
 * @spec WAG draft-02 §7
 */
function invalidAssertion(reason: string): WagDraft02Error {
  return new WagDraft02Error('invalid_grant', 'platform', reason);
}

/**
 * `typ` が `oauth-wag+jwt` かどうかを返す。
 *
 * RFC 7515 §4.1.9 に従い、大文字と小文字を区別せず、`application/` の接頭辞を省いた形と同じに扱う。
 *
 * @spec RFC 7515 §4.1.9
 */
function isWagDraft02Typ(typ: unknown): boolean {
  if (typeof typ !== 'string') return false;
  const normalized = typ.toLowerCase();
  return normalized === WAG_DRAFT_02_JWT_TYP || normalized === `application/${WAG_DRAFT_02_JWT_TYP}`;
}

/**
 * 値が、Workload Identity Provider の issuer identifier の形かどうかを返す。
 *
 * `https` のスキームで、クエリもフラグメントもない URL である（draft-02 §5.1、RFC 8414 §2）。
 * `allowInsecure` が true のときは、`http` も許す。
 *
 * @spec WAG draft-02 §5.1
 * @spec RFC 8414 §2
 */
function isIssuerIdentifier(value: string, allowInsecure: boolean): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const schemeAllowed = url.protocol === 'https:' || (allowInsecure && url.protocol === 'http:');
  return schemeAllowed && !value.includes('?') && !value.includes('#');
}

/**
 * base64url の文字列を復号し、JSON のオブジェクトとして返す。
 *
 * @throws {Error} base64url として復号できないとき、JSON として読めないとき、オブジェクトでないとき
 */
function parseBase64UrlJson(segment: string): Record<string, unknown> {
  const value: unknown = JSON.parse(new TextDecoder().decode(base64UrlToBytes(segment)));
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('not a JSON object');
  }
  return value as Record<string, unknown>;
}

/**
 * base64url の文字列をバイト列にして返す。
 *
 * @throws {Error} base64url の文字でない文字があるとき
 */
function base64UrlToBytes(segment: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(segment)) {
    throw new Error('invalid base64url');
  }
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * 一つの JWK で署名を検証し、検証できたかどうかを返す。
 *
 * 鍵が `alg` で使えないとき（core の `importJwkForJwsVerification()` が拒否する）と、署名が base64url でないときは、例外を投げずに false を返す。
 * 呼び出し側は次の候補の鍵を試す。
 * ES 系のハッシュ関数は `alg` の末尾の数字から決まる（RFC 7518 §3.4）。
 *
 * @spec RFC 7518 §3.3 / §3.4
 */
async function verifyWithJwk(signingInput: string, signature: string, jwk: Jwk, alg: string): Promise<boolean> {
  try {
    const publicKey = await importJwkForJwsVerification(jwk, alg);
    const algorithm = alg.startsWith('ES')
      ? { name: 'ECDSA', hash: `SHA-${alg.slice(2)}` }
      : { name: 'RSASSA-PKCS1-v1_5' };
    return await crypto.subtle.verify(
      algorithm,
      publicKey,
      base64UrlToBytes(signature),
      new TextEncoder().encode(signingInput),
    );
  } catch {
    return false;
  }
}
