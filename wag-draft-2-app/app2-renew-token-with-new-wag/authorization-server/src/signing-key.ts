/**
 * 署名用の鍵の組を用意する。
 *
 * ファイルを指定すると、鍵をそのファイル（PKCS #8 の PEM）から読み、なければ作って書き込む。次に起動したときも同じ鍵を使う。
 * 認可サーバーは WIP の JWK Set を 5 分キャッシュし、知らない kid でも取り直さない。
 * WIP が起動のたびに鍵を作り直すと、起動したままの認可サーバーが、古い鍵で検証して失敗するからである。
 * リソースサーバー（jose の createRemoteJWKSet）は、知らない kid なら取り直すが、前回の取得から 30 秒は取り直さない。
 * 認可サーバーの鍵も、その間の失敗を避けるためにファイルに置く。
 * 鍵のファイルは certs/ に置き、Git には入れない（*.pem）。本番向けの鍵の管理は扱わない。
 *
 * kid は公開鍵の JWK Thumbprint（RFC 7638）にする。鍵が同じなら同じ値に、鍵を作り直せば別の値になる。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { calculateJwkThumbprint, exportJWK, exportPKCS8, generateKeyPair, importPKCS8, type JWK } from 'jose';

export interface SigningKeyPair {
  privateKey: CryptoKey;
  /** 公開鍵の JWK。kid、alg、use を付けてある */
  publicJwk: JWK & { kid: string };
  kid: string;
  /** 鍵をどう用意したか（起動時に書き留める。例: ファイル ../../certs/app1-wip-key.pem から読んだ） */
  origin: string;
}

export async function loadSigningKey(options: {
  alg: 'ES256' | 'RS256';
  /** 鍵を置くファイル。省略すると、メモリーにだけ鍵を作る */
  file?: string;
}): Promise<SigningKeyPair> {
  const { alg, file } = options;
  let privateKey: CryptoKey;
  let origin: string;
  if (file !== undefined && existsSync(file)) {
    privateKey = await importPKCS8(readFileSync(file, 'utf8'), alg, { extractable: true });
    origin = `ファイル ${file} から読んだ`;
  } else {
    ({ privateKey } = await generateKeyPair(alg, { extractable: true }));
    if (file !== undefined) writeFileSync(file, await exportPKCS8(privateKey), { mode: 0o600 });
    origin = file === undefined ? '作った（メモリーにだけある）' : `作ってファイル ${file} に保存した`;
  }

  // 秘密鍵の JWK から、公開鍵のメンバーだけを取り出す。
  const jwk = await exportJWK(privateKey);
  const publicMembers: JWK =
    jwk.kty === 'EC' ? { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } : { kty: jwk.kty, n: jwk.n, e: jwk.e };
  const kid = await calculateJwkThumbprint(publicMembers);
  return { privateKey, publicJwk: { ...publicMembers, kid, alg, use: 'sig' }, kid, origin };
}
