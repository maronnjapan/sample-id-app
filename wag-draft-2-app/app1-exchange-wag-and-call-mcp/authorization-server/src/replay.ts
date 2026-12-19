/**
 * 署名とクレームを確かめた WAG の jti を覚え、同じ jti の再提示を拒否する。
 *
 * 仕様では決まっていない（draft-02 §9 の未決の論点。RFC 7523 §3 では MAY）ので、このサンプルで決めたことである。
 * 生成コードの redemption.ts は jti を覚えないので、そこから、署名とクレームを確かめた直後にこの関数を呼ぶ。
 */
import {
  WAG_DRAFT_02_CLOCK_SKEW_SEC,
  WagDraft02Error,
  type WagDraft02Claims,
  type WagDraft02Registration,
} from '@maronn-openid-connect/experimental/wag-draft-02';
import { authorizationServer } from './trace.js';

/** 使った jti と、それを覚えておく期限（UNIX 時刻の秒）。キーは「登録の id」と jti の組。 */
const usedJtis = new Map<string, number>();

/**
 * 署名とクレームを確かめた WAG の jti を、使用済みとして覚える。
 * 同じ登録で使用済みの jti なら、`invalid_grant` で拒否する（対処すべき側はプラットフォーム）。
 *
 * jti は、一致した登録の範囲でだけ解釈する（draft-02 §6.1 の MUST）。
 * 覚えておくのは、その WAG を受け付けられる間（exp に時刻のずれの許容を足した時刻まで）だけである。
 * それより後は、期限切れとして拒否される。
 * 確かめることと覚えることを、間に await を挟まずに続けて行うので、同時に届いた同じ WAG の片方だけが通る。
 * 覚えるのは、リソースと scope を判定する前である。そのため、invalid_target や invalid_scope で拒否した WAG も、使用済みになる。
 * 盗まれた WAG で、どのリソースや scope なら通るかを何度も試されないようにするためである。
 */
export function rejectReplayedWagDraft02(options: { registration: WagDraft02Registration; claims: WagDraft02Claims }): void {
  // ここに来るのは、生成物が、登録を探し、その鍵で署名を、続いてクレームを確かめたあとである（動きの記録のためのメモ）。
  authorizationServer.note(
    `WAG は登録 ${options.registration.id} に一致し、その登録の鍵で署名を確かめた。typ、aud、期限などのクレームも合っている`,
  );
  const now = Math.floor(Date.now() / 1000);
  for (const [key, until] of usedJtis) {
    if (until < now) usedJtis.delete(key);
  }

  const key = `${options.registration.id} ${options.claims.jti}`;
  if (usedJtis.has(key)) {
    authorizationServer.note(`jti ${options.claims.jti} は、登録 ${options.registration.id} で使用済み。同じ WAG の再提示なので拒否する`);
    throw new WagDraft02Error('invalid_grant', 'platform', 'the assertion jti has already been used');
  }
  // exp に時刻のずれの許容を足した時刻（を含む秒）まで、WAG は受け付けられる。
  // 期限の確かめと、ここで時計を読むまでの間に秒が進んでもよいよう、1 秒長く覚えておく。
  usedJtis.set(key, options.claims.exp + WAG_DRAFT_02_CLOCK_SKEW_SEC + 1);
  authorizationServer.note(`jti ${options.claims.jti} を使用済みとして覚えた`);
}
