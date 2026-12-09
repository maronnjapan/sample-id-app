/**
 * Workload Authorization Grant（draft-carleton-workload-authz-grant-02）— エラー型
 *
 * Experimental: このモジュールの API は安定していない。破壊的変更があり得る。
 *
 * WAG のトークンリクエストはバックチャネルだけで、失敗は常に 400 + JSON で返す。
 * 401（`invalid_client`）になるのは、リクエストが送ったクライアントの資格情報が
 * 正しくないときだけで、それは生成コードが core のクライアント認証で扱う。
 *
 * draft-02 §7 は、失敗したときに「誰が対処すべきか」を `error_description` で
 * 示すことを求めている（SHOULD）。このエラーは、エラーコードと一緒に
 * 対処すべき側（{@link WagDraft02ErrorActor}）を持つ。
 */
import { sanitizeErrorDescription } from '@maronn-openid-connect/core';

/**
 * WAG のエラーコード（draft-02 §7、RFC 6749 §5.2、RFC 8707 §2）。
 *
 * - `invalid_request`: リクエストの形が正しくない（`assertion` がない）
 * - `invalid_grant`: Workload Identity Provider を信頼していない、またはアサーションが正しくない
 * - `invalid_scope`: 求められたスコープを許可していない
 * - `invalid_target`: 求められたリソースを許可していない、または `resource` がない
 */
export type WagDraft02ErrorCode =
  | 'invalid_request'
  | 'invalid_grant'
  | 'invalid_scope'
  | 'invalid_target';

/**
 * 失敗に対処すべき側（draft-02 §7）。
 *
 * - `administrator`: 認可サーバーの管理者（Workload Identity Provider を信頼していない、権限がない）
 * - `platform`: プラットフォーム（アサーションやリクエストが正しくない）
 */
export type WagDraft02ErrorActor = 'administrator' | 'platform';

/** `error_description` の先頭に書く、対処すべき側の文（draft-02 §7）。 */
const ACTOR_PREFIX: Record<WagDraft02ErrorActor, string> = {
  administrator: 'An administrator of the authorization server must act',
  platform: 'The platform must act',
};

export class WagDraft02Error extends Error {
  readonly code: WagDraft02ErrorCode;
  readonly actor: WagDraft02ErrorActor;
  /** 対処すべき側の文で始まる `error_description`。 */
  readonly errorDescription: string;

  constructor(code: WagDraft02ErrorCode, actor: WagDraft02ErrorActor, reason: string) {
    // RFC 6749 §5.2: error_description は安全な文字集合に限定する。
    const sanitized = sanitizeErrorDescription(`${ACTOR_PREFIX[actor]}: ${reason}`);
    super(sanitized);
    this.name = 'WagDraft02Error';
    this.code = code;
    this.actor = actor;
    this.errorDescription = sanitized;
  }

  /** 本エラーは常に 400（401 は生成コードのクライアント認証が返す）。 */
  get statusCode(): 400 {
    return 400;
  }
}
