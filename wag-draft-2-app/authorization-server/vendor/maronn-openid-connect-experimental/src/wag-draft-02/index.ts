/**
 * Workload Authorization Grant (WAG) — 認可サーバーの役割
 * draft-carleton-workload-authz-grant-02
 *
 * **Experimental**: この機能の API は安定していない。マイナーリリースでも
 * 破壊的に変更されることがある。従っているのは IETF の個人ドラフトの第 2 版で、
 * 版が変われば、クレーム、必須性、識別子が変わり得る。どの版に従っているかが
 * 名前から分かるように、機能の名前（`wag-draft-02`）、この入口
 * （`@maronn-openid-connect/experimental/wag-draft-02`）、公開する関数・型・定数の
 * すべてに `wag-draft-02`（`WagDraft02` / `WAG_DRAFT_02`）を入れている。
 * 後の版に従う実装は、別の名前で足す。
 *
 * `@maronn-openid-connect/core` とは別 package であり、CLI で `--enable wag-draft-02` を
 * 明示したときのみ生成コードから利用される。
 *
 * プラットフォームの Workload Identity Provider が署名し、Agent を一つ名指しした JWT
 * （`typ: oauth-wag+jwt`）を、`urn:ietf:params:oauth:grant-type:jwt-bearer` グラント
 * （RFC 7523）で受け付ける。認可サーバーは Workload Identity Provider を一度登録する
 * だけで、Agent ごとのクライアントの登録は要らない。
 *
 * この入口が持つのは認可サーバーの役割だけである。Workload Authorization Grant の
 * 発行（Workload Identity Provider の役割）と、リソースサーバーの役割は持たない。
 * ID-JAG のモジュール（`./id-jag`）とは、同じグラントタイプを使うがコードは共有しない。
 */
export {
  WagDraft02Error,
  type WagDraft02ErrorActor,
  type WagDraft02ErrorCode,
} from './errors.js';
export {
  WAG_DRAFT_02_CLOCK_SKEW_SEC,
  WAG_DRAFT_02_GRANT_PROFILE,
  WAG_DRAFT_02_GRANT_TYPE,
  WAG_DRAFT_02_JWT_TYP,
  WAG_DRAFT_02_TOKEN_TYPE,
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
  type WagDraft02Claims,
  type WagDraft02Permissions,
  type WagDraft02Registration,
} from './redeem-wag-draft-02.js';
