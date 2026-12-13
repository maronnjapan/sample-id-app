import type { JwkSet } from '@maronn-openid-connect/core';
import type {
  WagDraft02Claims,
  WagDraft02Permissions,
  WagDraft02Registration,
} from '@maronn-openid-connect/experimental/wag-draft-02';
import { shared } from '../../shared.js';

/**
 * EXPERIMENTAL — one Workload Identity Provider registration
 * (draft-carleton-workload-authz-grant-02 §2, §6).
 *
 * - id: your name for the registration (letters, digits, ".", "_", "-";
 *   unique). The access tokens name an Agent as `<id>:<sub>`, so do not
 *   rename it while tokens or records of its Agents are in use.
 * - issuer: the issuer identifier of the Workload Identity Provider, compared
 *   with the iss claim as a string (an https URL with no query or fragment).
 * - jwks / jwksUri: its keys (§6.1), a JWK Set entered here or the URL of one
 *   (fetched over https and cached below). Never derived from the assertion.
 * - tenant: only where several Workload Identity Providers share one issuer
 *   identifier (§6.3): the claim that tells them apart and the value it
 *   carries for this one. Registrations of one issuer must all name the same
 *   claim with different values.
 * - permissions: the policy of this registration (§6.2). It receives the
 *   verified claims of the assertion WITHOUT nickname and returns the scopes
 *   and the resources this Agent may be granted. A claim means what THIS
 *   Workload Identity Provider says it means: do not share one mapping
 *   between registrations.
 */
export interface WagDraft02RegistrationConfig extends WagDraft02Registration {
  jwks?: JwkSet;
  jwksUri?: string;
  permissions: (claims: WagDraft02Claims) => WagDraft02Permissions | Promise<WagDraft02Permissions>;
}

/**
 * EXPERIMENTAL — Workload Authorization Grant settings
 * (draft-carleton-workload-authz-grant-02).
 *
 * - registrations: the Workload Identity Providers this OP trusts. Empty by
 *   default (fail safe): every assertion is rejected with invalid_grant until
 *   you add one. Adding one lets every Agent that provider names obtain the
 *   access its `permissions` return — there is no per-Agent step here.
 * - allowInsecureIssuers: accept http for `issuer` and `jwksUri`. For local
 *   development only; the draft requires https (§5.1, §6.1).
 * - errorUris: links put in error_uri (§7), by who must act on the failure:
 *   an administrator of this OP, or the platform. Left out by default; the
 *   link is handed to an unauthenticated presenter (§10).
 */
export const wagDraft02Config = shared('wagDraft02Config', () => ({
  registrations: [] as WagDraft02RegistrationConfig[],
  allowInsecureIssuers: false,
  errorUris: {} as { administrator?: string; platform?: string },
}));

/**
 * EXPERIMENTAL — cache of the JWK Sets fetched from a `jwksUri`.
 *
 * A fetched JWK Set is reused for 300 seconds, so a key rotation at the
 * Workload Identity Provider can take up to that long to be picked up. The
 * URL comes only from wagDraft02Config above — never from the request or the
 * assertion — which keeps the token endpoint SSRF-free (RFC 8725 §3.10).
 */
const wagDraft02JwksCache = new Map<string, { jwks: JwkSet; expiresAt: number }>();
const WAG_DRAFT_02_JWKS_CACHE_TTL_MS = 300_000;

/**
 * 一致した登録の issuer identifier について、署名を検証する鍵（JWK Set）を返す。
 *
 * 登録に `jwks` があればそれを、なければ `jwksUri` から取得した JWK Set を返す。
 * 取得した JWK Set は、URL ごとに 300 秒のあいだキャッシュして使い回す。
 * 鍵の場所は登録からだけ決め、アサーションの中身からは決めない（draft-02 §6.1 の MUST）。
 *
 * 次のときは `Error` を投げ、トークンエンドポイントは 500 の `server_error` で応答する。
 * アサーションをまだ評価していない、この OP の側の問題だからである。
 * - 登録に `jwks` も `jwksUri` もないとき
 * - `jwksUri` が `https` でないとき（`wagDraft02Config.allowInsecureIssuers` が true なら `http` も許す）
 * - 取得に失敗したとき、成功以外のステータスコードが返ったとき、JWK Set でないものが返ったとき
 *
 * @throws {Error} 上のどれかに当たるとき
 * @spec WAG draft-02 §6.1
 */
export async function resolveWagDraft02IssuerKeys(registration: WagDraft02RegistrationConfig): Promise<JwkSet> {
  if (registration.jwks !== undefined) return registration.jwks;
  const jwksUri = registration.jwksUri;
  if (jwksUri === undefined) {
    throw new Error(`WAG registration "${registration.id}" has neither jwks nor jwksUri`);
  }
  const protocol = new URL(jwksUri).protocol;
  if (protocol !== 'https:' && !(wagDraft02Config.allowInsecureIssuers && protocol === 'http:')) {
    throw new Error(`WAG registration "${registration.id}": jwksUri must be an https URL`);
  }

  const cached = wagDraft02JwksCache.get(jwksUri);
  if (cached !== undefined && cached.expiresAt > Date.now()) return cached.jwks;

  const response = await fetch(jwksUri, { headers: { accept: 'application/json' } });
  if (!response.ok) {
    throw new Error(`Fetching the JWK Set of WAG registration "${registration.id}" failed with status ${response.status}`);
  }
  const jwks = (await response.json()) as JwkSet;
  if (!Array.isArray(jwks?.keys)) {
    throw new Error(`The JWK Set of WAG registration "${registration.id}" has no keys`);
  }
  wagDraft02JwksCache.set(jwksUri, { jwks, expiresAt: Date.now() + WAG_DRAFT_02_JWKS_CACHE_TTL_MS });
  return jwks;
}
